// Blurt — LIVE mode: WebSocket relay from the browser mic to Gemini Transcribe Live.
import { WebSocket, WebSocketServer } from "ws";
import { cleanVocab, mergeTodos, runBrain } from "./gemini.mjs";
import { DB_ENABLED, getSession } from "./auth.mjs";
import { keyFor } from "./keys.mjs";

// ---------- LIVE mode: WebSocket relay to Gemini Transcribe Live ----------
// Browser -> {type:"start", vocabulary, language}, then binary 16 kHz Int16 PCM frames, then {type:"stop", todos}.
// Server  -> {type:"ready"} | {type:"interim", text} | {type:"final", text} | {type:"draft"} | {type:"done", ...} | {type:"error", fallback?}
const LIVE_MODEL = process.env.LIVE_MODEL || "gemini-3.5-transcribe-live";
const LIVE_URL = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
// One WebSocketServer that owns /live upgrades; anything else (e.g. Next.js hot reload) is passed on.
export function attachLive(server, fallbackUpgrade) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
  wss.on("connection", onConnection);
  server.on("upgrade", (req, socket, head) => {
    if (new URL(req.url, "http://x").pathname === "/live") {
      // With accounts on, the socket needs a signed-in session cookie.
      const who = DB_ENABLED ? getSession(toHeaders(req.headers)) : Promise.resolve({ user: null });
      who.then((session) => {
        if (!session) {
          socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
          return socket.destroy();
        }
        wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, session.user?.id));
      });
    } else if (fallbackUpgrade) {
      fallbackUpgrade(req, socket, head);
    } else {
      socket.destroy();
    }
  });
  return wss;
}

function toHeaders(nodeHeaders) {
  const h = new Headers();
  for (const [k, v] of Object.entries(nodeHeaders)) if (v != null) h.set(k, Array.isArray(v) ? v.join(", ") : v);
  return h;
}

function onConnection(client, userId) {
  const out = (obj) => client.readyState === WebSocket.OPEN && client.send(JSON.stringify(obj));
  let upstream = null;
  let starting = false; // key check in flight; audio waits in `pending`
  let ready = false;
  const pending = []; // audio that arrives before Google's setupComplete
  let finalText = "", interimText = "";
  let ended = false, finished = false, todos = [], vocab = [], language = "auto", today = "";
  let endTimer = null;
  let key = null; // this person's Gemini key, or the shared one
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
      // The rant counts against the free daily limit here, once it actually becomes a list.
      key = await keyFor(userId, { charge: true });
      const res = await runBrain({ draft, typed: null, audio: null, todos, vocab, language, today, key });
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
    upstream = new WebSocket(`${LIVE_URL}?key=${encodeURIComponent(key)}`);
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
      if (ended || !(upstream || starting)) return;
      const msg = JSON.stringify({
        realtimeInput: { audio: { data: Buffer.from(data).toString("base64"), mimeType: "audio/pcm;rate=16000" } },
      });
      if (ready && upstream) upstream.send(msg);
      else pending.push(msg);
      return;
    }
    let m;
    try { m = JSON.parse(data.toString()); } catch { return; }
    if (m.type === "start" && !upstream && !starting) {
      vocab = cleanVocab(m.vocabulary);
      language = m.language || "auto";
      starting = true;
      // Check (without counting) that they still have a key to use before streaming any audio.
      keyFor(userId, { charge: false }).then(
        (k) => { key = k; if (!finished) startUpstream(); },
        (e) => { out({ type: "error", error: e.message }); finished = true; client.close(); },
      );
    } else if (m.type === "stop" && !ended) {
      ended = true;
      todos = Array.isArray(m.todos) ? m.todos : [];
      today = m.today || "";
      if (ready && upstream) upstream.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
      endTimer = setTimeout(finish, 3000); // if Google never signals completion, use what we have
    }
  });

  client.on("close", () => {
    if (!finished) { finished = true; clearTimeout(endTimer); upstream?.close(); }
  });
}
