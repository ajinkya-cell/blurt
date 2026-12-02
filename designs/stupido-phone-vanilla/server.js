// Stupido Lite — Node server (Node 22+, one dependency: ws).
// LIVE (default): browser mic PCM --ws--> this server --ws--> Gemini 3.5 Transcribe Live
//                 (text streams while you talk; final text ~0.5s after you stop) -> Flash-Lite -> to-do list.
// FILE (fallback): recorded clip -> Gemini 3.5 Transcribe -> [Groq Whisper] -> Flash-Lite -> to-do list.

import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";

const ROOT = fileURLToPath(new URL("./public", import.meta.url));
const PORT = Number(process.env.PORT || 5173);
const GEMINI_KEY = process.env.GEMINI_API_KEY || "";
const GROQ_KEY = process.env.GROQ_API_KEY || "";
const TRANSCRIBE_MODEL = process.env.TRANSCRIBE_MODEL || "gemini-3.5-transcribe";
// Free-tier models often return 503 "high demand", so try them in order.
// Flash-Lite answers in <1s; bigger models are fallbacks.
const BRAIN_MODELS = (process.env.BRAIN_MODELS || "gemini-3.5-flash-lite,gemini-3.8-flash,gemini-4-hydrogen")
  .split(",").map((s) => s.trim()).filter(Boolean);
const BRAIN_TIMEOUT_MS = Number(process.env.BRAIN_TIMEOUT_MS || 10000);
const TRANSCRIBE_TIMEOUT_MS = Number(process.env.TRANSCRIBE_TIMEOUT_MS || 30000);
// Set VERIFY_WITH_AUDIO=1 to make the brain re-listen to the audio (+~1.5s, slightly more accurate).
const VERIFY_WITH_AUDIO = process.env.VERIFY_WITH_AUDIO === "1";
// A model that just failed is skipped for a while instead of being waited on again.
const COOLDOWN_MS = 5 * 60 * 1000;
const cooldown = new Map(); // model -> until timestamp
const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";
const MAX_BODY = 25 * 1024 * 1024;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

// ---------- helpers ----------
function send(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw Object.assign(new Error("Recording too large"), { status: 413 });
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

// Strip codec params: "audio/webm;codecs=opus" -> "audio/webm"
const baseMime = (m) => String(m || "audio/webm").split(";")[0].trim();

function cleanVocab(v) {
  return (Array.isArray(v) ? v : String(v || "").split(/[\n,]/))
    .map((s) => String(s).trim())
    .filter(Boolean)
    .slice(0, 200);
}

// The Interactions API response shape is new; look in every documented place.
function extractInteractionText(json) {
  if (typeof json?.output_text === "string") return json.output_text;
  const parts = [];
  for (const step of json?.steps || []) {
    if (step.type && step.type !== "model_output") continue;
    for (const c of step.content || []) if (typeof c.text === "string") parts.push(c.text);
  }
  if (parts.length) return parts.join("");
  for (const o of json?.outputs || []) if (o.type === "text" && o.text) parts.push(o.text);
  return parts.join("") || null;
}

// ---------- Stage 1a: Gemini 3.5 Transcribe ----------
async function transcribeGemini({ audio, mimeType, vocab, language }) {
  const transcription_config = { mode: "smart" };
  if (language && language !== "auto") transcription_config.language_codes = [language];
  if (vocab.length) transcription_config.custom_vocabulary = vocab.slice(0, 100);

  const r = await fetch(`${GEMINI_BASE}/interactions`, {
    method: "POST",
    headers: { "x-goog-api-key": GEMINI_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: TRANSCRIBE_MODEL,
      input: [{ type: "audio", data: audio, mime_type: baseMime(mimeType) }],
      generation_config: { transcription_config },
    }),
    signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Transcribe ${r.status}: ${json?.error?.message || "request failed"}`);
  const text = extractInteractionText(json);
  if (!text) throw new Error("Transcribe returned no text");
  return text.trim();
}

// ---------- Stage 1b: Groq Whisper fallback ----------
async function transcribeGroq({ audio, mimeType, vocab, language }) {
  const mime = baseMime(mimeType);
  const ext = mime.split("/")[1] || "webm";
  const form = new FormData();
  form.append("file", new Blob([Buffer.from(audio, "base64")], { type: mime }), `clip.${ext}`);
  form.append("model", "whisper-large-v3");
  form.append("response_format", "json");
  form.append("temperature", "0");
  if (language && language !== "auto") form.append("language", language.split("-")[0]);
  if (vocab.length) form.append("prompt", `Names and terms: ${vocab.join(", ")}.`);

  const r = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${GROQ_KEY}` },
    body: form,
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Groq ${r.status}: ${json?.error?.message || "request failed"}`);
  return String(json.text || "").trim();
}

// ---------- Stage 2: Gemini Flash brain ----------
const TODO_SCHEMA = {
  type: "OBJECT",
  properties: {
    transcript: { type: "STRING" },
    todos: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING" },
          text: { type: "STRING" },
          category: { type: "STRING" },
          status: { type: "STRING", enum: ["todo", "doing", "done"] },
          due: { type: "STRING" }, // "YYYY-MM-DD" or ""
          subtasks: {
            type: "ARRAY",
            items: {
              type: "OBJECT",
              properties: { text: { type: "STRING" }, done: { type: "BOOLEAN" } },
              required: ["text", "done"],
            },
          },
        },
        required: ["id", "text", "category", "status", "due", "subtasks"],
      },
    },
    summary: { type: "STRING" },
  },
  required: ["transcript", "todos", "summary"],
};

function brainPrompt({ draft, typed, withAudio, todos, vocab, language, today }) {
  let source;
  if (typed != null) source = `The user TYPED this (no audio):\n"""${typed}"""\nUse it as the transcript, only fixing obvious typos and grammar.`;
  else if (withAudio && draft) source = `Listen carefully to the attached audio. A dedicated speech-to-text model produced this DRAFT (it may contain mistakes, especially names):\n"""${draft}"""\nVerify every word against the audio and correct any errors.`;
  else if (withAudio) source = `Listen carefully to the attached audio and transcribe it yourself.`;
  else source = `A high-accuracy speech-to-text model (already biased to the dictionary below) transcribed the user's voice:\n"""${draft}"""\nKeep it as is; only fix a word if it is clearly a mis-hearing (e.g. a name that sounds like a dictionary entry) or a grammar slip.`;

  return `You are the brain of "Stupido Lite", a voice-first to-do app. The user rants about what's on their plate.

STEP 1 — TRANSCRIPT (be extremely accurate)
${source}
Rules:
- Spell names, places and jargon EXACTLY as in this personal dictionary when they are what was said: ${vocab.length ? vocab.join(", ") : "(empty)"}.
- Remove fillers (um, uh, like, you know), false starts and repetitions.
- Resolve self-corrections: "Monday, no wait, Tuesday" -> "Tuesday".
- Speech may have long pauses or broken sentences; join fragments into coherent, grammatically correct sentences without changing meaning or adding facts.
- Keep the user's language${language && language !== "auto" ? ` (${language})` : ""}; if they mix languages (e.g. Hinglish), keep it natural.
- If something is genuinely unintelligible, write [unclear] rather than guessing.

STEP 2 — UPDATE THE TO-DO LIST
Current list (JSON):
${JSON.stringify(todos)}
Apply what the user said:
- Add new tasks as short, imperative, specific items, and ALWAYS keep any deadline, day, time or person mentioned ("Call Ravi about the invoice on Tuesday").
- Mark tasks done/doing if they say they finished/started them ("doing" = in progress). Match existing tasks by meaning.
- Remove tasks only if the user explicitly says to drop/cancel them.
- Edit a task if the user changes its details.
- Keep every untouched task exactly as is (same id, text, category, status, due, subtasks).
- New tasks get id "new". Give each task a short category (1-2 words, Title Case, e.g. Work, Home, Learning, Health, Errands); reuse existing categories when they fit.
- DUE DATES: today is ${today}. If the user gives a day/date/deadline ("tomorrow", "on Friday", "by the 5th"), set "due" to that date as YYYY-MM-DD (the next upcoming occurrence) and leave the day OUT of the task text (the app shows it as a tag): "Apply to DHL Infra Bulls by Friday" -> text "Apply to DHL Infra Bulls", due "<that Friday>". Otherwise due "".
- SUBTASKS: lists of items under one goal (shopping items, packing list, steps) become ONE task with "subtasks" (e.g. "Get groceries" with subtasks "Milk", "Eggs"). Subtasks are only the items themselves, never the goal's own name. If an OPEN (todo/doing) list task with the same goal exists, append new items to it. Never add new items to a task that is "done" — create a new task instead. Checking off an item sets its "done" to true. Normal tasks have "subtasks": [].
- Capitalize proper nouns, companies, brands and products properly ("DHL Infra Bulls", "Vaseline Cocoa Butter", "Feviquick").
- Don't invent tasks the user didn't mention. If they are just chatting, leave the list unchanged.

Return JSON: { "transcript": final corrected transcript, "todos": the FULL updated list, "summary": one short friendly line about what changed }.`;
}

async function runBrain({ audio, mimeType, draft, typed, todos, vocab, language, today }) {
  // Only send audio if we have no draft (STT failed) or extra verification is switched on.
  const withAudio = !!audio && (!draft || VERIFY_WITH_AUDIO);
  today = String(today || new Date().toDateString()).slice(0, 60);
  const parts = [{ text: brainPrompt({ draft, typed, withAudio, todos, vocab, language, today }) }];
  if (withAudio) parts.push({ inline_data: { mime_type: baseMime(mimeType), data: audio } });
  const body = JSON.stringify({
    contents: [{ role: "user", parts }],
    generationConfig: { temperature: 0.1, responseMimeType: "application/json", responseSchema: TODO_SCHEMA },
  });

  const errors = [];
  const now = Date.now();
  const ready = BRAIN_MODELS.filter((m) => (cooldown.get(m) || 0) < now);
  for (const model of ready.length ? ready : BRAIN_MODELS) {
    try {
      const r = await fetch(`${GEMINI_BASE}/models/${model}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": GEMINI_KEY, "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(BRAIN_TIMEOUT_MS),
      });
      const json = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${r.status}: ${json?.error?.message || "request failed"}`);
      const text = json?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
      return { ...JSON.parse(text), model };
    } catch (e) {
      const msg = e.name === "TimeoutError" ? "timed out" : e.message;
      cooldown.set(model, Date.now() + COOLDOWN_MS);
      errors.push(`${model} ${msg}`);
      console.warn("[brain]", model, msg);
    }
  }
  throw new Error(`All Gemini models are busy right now — try again in a minute. (${errors.join(" | ")})`);
}

// Keep ids stable and stamp new tasks.
function mergeTodos(oldTodos, newTodos) {
  const known = new Map(oldTodos.map((t) => [t.id, t]));
  return (newTodos || [])
    .filter((t) => t && String(t.text || "").trim())
    .map((t) => {
      const prev = known.get(t.id);
      return {
        id: prev ? prev.id : crypto.randomUUID(),
        text: String(t.text).trim(),
        category: String(t.category || "General").trim(),
        status: ["todo", "doing", "done"].includes(t.status) ? t.status : "todo",
        due: /^\d{4}-\d{2}-\d{2}$/.test(t.due || "") ? t.due : "",
        subtasks: (Array.isArray(t.subtasks) ? t.subtasks : [])
          .filter((s) => s && String(s.text || "").trim())
          .map((s) => ({ text: String(s.text).trim(), done: !!s.done })),
        createdAt: prev?.createdAt || Date.now(),
      };
    });
}

// ---------- routes ----------
async function handleProcess(req, res) {
  if (!GEMINI_KEY) return send(res, 500, { error: "GEMINI_API_KEY missing — add it to .env (free at aistudio.google.com/apikey)" });
  const body = await readJson(req);
  const todos = Array.isArray(body.todos) ? body.todos : [];
  const vocab = cleanVocab(body.vocabulary);
  const language = body.language || "auto";
  const typed = typeof body.text === "string" && body.text.trim() ? body.text.trim() : null;
  const audio = typed ? null : body.audio;
  if (!typed && !audio) return send(res, 400, { error: "Send audio or text" });

  // Stream newline-delimited JSON so the client can show the transcript the moment it exists.
  res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-cache" });
  const emit = (obj) => res.write(JSON.stringify(obj) + "\n");
  const t0 = Date.now();
  const ms = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;

  const trace = [];
  let draft = null;
  if (audio) {
    try {
      draft = await transcribeGemini({ audio, mimeType: body.mimeType, vocab, language });
      trace.push(`draft: ${TRANSCRIBE_MODEL} @ ${ms()}`);
      emit({ type: "draft", draft });
    } catch (e) {
      trace.push(`${TRANSCRIBE_MODEL} failed: ${e.message}`);
      console.warn("[transcribe]", e.message);
      if (GROQ_KEY) {
        try {
          draft = await transcribeGroq({ audio, mimeType: body.mimeType, vocab, language });
          trace.push(`draft: groq whisper-large-v3 @ ${ms()}`);
          emit({ type: "draft", draft });
        } catch (e2) {
          trace.push(`groq failed: ${e2.message}`);
          console.warn("[groq]", e2.message);
        }
      }
    }
  }

  let out;
  try {
    out = await runBrain({ audio, mimeType: body.mimeType, draft, typed, todos, vocab, language, today: body.today });
  } catch (e) {
    // Don't lose what the user said: hand back the draft so they can resend it as text.
    emit({ type: "error", error: e.message, draft });
    return res.end();
  }
  trace.push(`list: ${out.model} @ ${ms()}`);
  console.log("[process]", trace.join(" | "));
  emit({
    type: "done",
    draft,
    transcript: out.transcript,
    summary: out.summary,
    todos: mergeTodos(todos, out.todos),
    trace,
  });
  res.end();
}

async function serveStatic(req, res) {
  const url = new URL(req.url, "http://x");
  const rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).slice(1);
  const file = normalize(join(ROOT, rel));
  if (!file.startsWith(ROOT)) return send(res, 403, { error: "forbidden" });
  try {
    const data = await readFile(file);
    res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
    res.end(data);
  } catch {
    res.writeHead(404).end("Not found");
  }
}

const server = http
  .createServer(async (req, res) => {
    try {
      if (req.method === "POST" && req.url === "/api/process") return await handleProcess(req, res);
      if (req.method === "GET" && req.url === "/api/health")
        return send(res, 200, { gemini: !!GEMINI_KEY, groq: !!GROQ_KEY, transcribe: TRANSCRIBE_MODEL, brain: BRAIN_MODELS.join(" → ") });
      if (req.method === "GET") return await serveStatic(req, res);
      send(res, 405, { error: "method not allowed" });
    } catch (e) {
      console.error(e);
      if (res.headersSent) res.end(JSON.stringify({ type: "error", error: e.message || "Something broke" }) + "\n");
      else send(res, e.status || 500, { error: e.message || "Something broke" });
    }
  })
  .listen(PORT, () => {
    console.log(`Stupido Lite → http://localhost:${PORT}`);
    if (!GEMINI_KEY) console.warn("⚠  GEMINI_API_KEY not set. Copy .env.example to .env and add your free key.");
  });

// ---------- LIVE mode: WebSocket relay to Gemini Transcribe Live ----------
// Browser -> {type:"start", vocabulary, language}, then binary 16 kHz Int16 PCM frames, then {type:"stop", todos}.
// Server  -> {type:"ready"} | {type:"interim", text} | {type:"final", text} | {type:"draft"} | {type:"done", ...} | {type:"error", fallback?}
const LIVE_MODEL = process.env.LIVE_MODEL || "gemini-3.5-transcribe-live";
const LIVE_URL = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const wss = new WebSocketServer({ server, path: "/live", maxPayload: 1 << 20 });

wss.on("connection", (client) => {
  const out = (obj) => client.readyState === WebSocket.OPEN && client.send(JSON.stringify(obj));
  let upstream = null;
  let ready = false;
  const pending = []; // audio that arrives before Google's setupComplete
  let finalText = "", interimText = "";
  let ended = false, finished = false, todos = [], vocab = [], language = "auto", today = "";
  let endTimer = null;
  const t0 = Date.now();

  const finish = async () => {
    if (finished) return;
    finished = true;
    clearTimeout(endTimer);
    upstream?.close();
    const draft = (finalText || interimText).trim();
    if (!draft) {
      out({ type: "error", error: "I didn't catch anything — try again a bit closer to the mic." });
      return client.close();
    }
    out({ type: "draft", draft });
    const tb = Date.now();
    try {
      const res = await runBrain({ draft, typed: null, audio: null, todos, vocab, language, today });
      console.log(`[live] ${((Date.now() - t0) / 1000).toFixed(1)}s session | list: ${res.model} ${Date.now() - tb}ms`);
      out({
        type: "done", draft, transcript: res.transcript, summary: res.summary,
        todos: mergeTodos(todos, res.todos), trace: [`draft: ${LIVE_MODEL}`, `list: ${res.model}`],
      });
    } catch (e) {
      out({ type: "error", error: e.message, draft });
    }
    client.close();
  };

  const startUpstream = () => {
    upstream = new WebSocket(`${LIVE_URL}?key=${GEMINI_KEY}`);
    upstream.on("open", () => {
      const inputAudioTranscription = { languageCodes: language !== "auto" ? [language] : [], mode: "SMART" };
      if (vocab.length) inputAudioTranscription.customVocabulary = vocab.slice(0, 100);
      upstream.send(JSON.stringify({
        setup: { model: `models/${LIVE_MODEL}`, generationConfig: { responseModalities: ["TEXT"] }, inputAudioTranscription },
      }));
    });
    upstream.on("message", (raw) => {
      let ev;
      try { ev = JSON.parse(raw.toString()); } catch { return; }
      if (ev.setupComplete) {
        ready = true;
        pending.splice(0).forEach((x) => upstream.send(x));
        if (ended) upstream.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
        out({ type: "ready" });
        return;
      }
      const sc = ev.serverContent || {};
      if (sc.interimInputTranscription?.text != null) {
        interimText = sc.interimInputTranscription.text;
        out({ type: "interim", text: interimText });
      }
      // SMART mode: inputTranscription is the cumulative cleaned text so far -> replace, don't append.
      if (sc.inputTranscription) {
        finalText = sc.inputTranscription.text || "";
        out({ type: "final", text: finalText });
      }
      if (ended && (sc.generationComplete || sc.turnComplete)) finish();
    });
    upstream.on("close", (code, reason) => {
      if (finished) return;
      if (ended) return void finish();
      console.warn("[live upstream closed]", code, String(reason));
      out({ type: "error", error: `Live transcription closed (${code})`, fallback: true });
    });
    upstream.on("error", (e) => console.warn("[live upstream]", e.message));
  };

  client.on("message", (data, isBinary) => {
    if (isBinary) {
      if (ended || !upstream) return;
      const msg = JSON.stringify({
        realtimeInput: { audio: { data: Buffer.from(data).toString("base64"), mimeType: "audio/pcm;rate=16000" } },
      });
      if (ready) upstream.send(msg);
      else pending.push(msg);
      return;
    }
    let m;
    try { m = JSON.parse(data.toString()); } catch { return; }
    if (m.type === "start" && !upstream) {
      if (!GEMINI_KEY) {
        out({ type: "error", error: "GEMINI_API_KEY missing — add it to .env" });
        return client.close();
      }
      vocab = cleanVocab(m.vocabulary);
      language = m.language || "auto";
      startUpstream();
    } else if (m.type === "stop" && !ended) {
      ended = true;
      todos = Array.isArray(m.todos) ? m.todos : [];
      today = m.today || "";
      if (ready) upstream.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
      endTimer = setTimeout(finish, 3000); // if Google never signals completion, use what we have
    }
  });

  client.on("close", () => {
    if (!finished) { finished = true; clearTimeout(endTimer); upstream?.close(); }
  });
});
