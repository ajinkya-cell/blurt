// Blurt — speech-to-text + to-do brain (shared by the Next.js API route and the live WebSocket).
// FILE: recorded clip -> Gemini 3.5 Transcribe -> [Groq Whisper] -> Flash-Lite -> to-do list.
// LIVE: see lib/live.mjs.
// Plain Node ESM (no TypeScript/JSX) so server.mjs can import it without the Next.js compiler.

export const GEMINI_KEY = process.env.GEMINI_API_KEY || "";
export const GROQ_KEY = process.env.GROQ_API_KEY || "";
export const TRANSCRIBE_MODEL = process.env.TRANSCRIBE_MODEL || "gemini-3.5-transcribe";
// Free-tier models often return 503 "high demand", so try them in order.
// Flash-Lite answers in <1s; bigger models are fallbacks.
export const BRAIN_MODELS = (process.env.BRAIN_MODELS || "gemini-3.5-flash-lite,gemini-3.8-flash,gemini-4-hydrogen")
  .split(",").map((s) => s.trim()).filter(Boolean);
const BRAIN_TIMEOUT_MS = Number(process.env.BRAIN_TIMEOUT_MS || 10000);
const TRANSCRIBE_TIMEOUT_MS = Number(process.env.TRANSCRIBE_TIMEOUT_MS || 30000);
// Set VERIFY_WITH_AUDIO=1 to make the brain re-listen to the audio (+~1.5s, slightly more accurate).
const VERIFY_WITH_AUDIO = process.env.VERIFY_WITH_AUDIO === "1";
// A model that just failed is skipped for a while instead of being waited on again.
const COOLDOWN_MS = 5 * 60 * 1000;
const cooldown = new Map(); // model -> until timestamp
const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";

// ---------- helpers ----------
// Strip codec params: "audio/webm;codecs=opus" -> "audio/webm"
const baseMime = (m) => String(m || "audio/webm").split(";")[0].trim();

export function cleanVocab(v) {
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
export async function transcribeGemini({ audio, mimeType, vocab, language, key = GEMINI_KEY }) {
  const transcription_config = { mode: "smart" };
  if (language && language !== "auto") transcription_config.language_codes = [language];
  if (vocab.length) transcription_config.custom_vocabulary = vocab.slice(0, 100);

  const r = await fetch(`${GEMINI_BASE}/interactions`, {
    method: "POST",
    headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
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
export async function transcribeGroq({ audio, mimeType, vocab, language }) {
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

  return `You are the brain of "Blurt", a voice-first to-do app. The user rants about what's on their plate.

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

export async function runBrain({ audio, mimeType, draft, typed, todos, vocab, language, today, key = GEMINI_KEY }) {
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
  // Cooldowns are per key: one person's busy key shouldn't slow everyone else down.
  const cd = (m) => `${key.slice(-8)}|${m}`;
  const ready = BRAIN_MODELS.filter((m) => (cooldown.get(cd(m)) || 0) < now);
  for (const model of ready.length ? ready : BRAIN_MODELS) {
    try {
      const r = await fetch(`${GEMINI_BASE}/models/${model}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(BRAIN_TIMEOUT_MS),
      });
      const json = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`${r.status}: ${json?.error?.message || "request failed"}`);
      const text = json?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
      return { ...JSON.parse(text), model };
    } catch (e) {
      const msg = e.name === "TimeoutError" ? "timed out" : e.message;
      cooldown.set(cd(model), Date.now() + COOLDOWN_MS);
      errors.push(`${model} ${msg}`);
      console.warn("[brain]", model, msg);
    }
  }
  throw new Error(`All Gemini models are busy right now — try again in a minute. (${errors.join(" | ")})`);
}

// Keep ids stable and stamp new tasks.
export function mergeTodos(oldTodos, newTodos) {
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
