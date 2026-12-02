// File / typed path: audio clip or typed text -> transcript -> updated to-do list.
// Streams newline-delimited JSON: {type:"draft"} as soon as speech is transcribed, then {type:"done"} or {type:"error"}.
import {
  GROQ_KEY, TRANSCRIBE_MODEL,
  cleanVocab, mergeTodos, runBrain, transcribeGemini, transcribeGroq,
} from "@/lib/gemini.mjs";
import { DB_ENABLED, getSession } from "@/lib/auth.mjs";
import { keyFor } from "@/lib/keys.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = 25 * 1024 * 1024;

export async function POST(req) {
  // With accounts on, only signed-in people can use Gemini, each on their own key or the shared daily limit.
  const session = DB_ENABLED ? await getSession(req.headers) : null;
  if (DB_ENABLED && !session) return Response.json({ error: "Sign in first" }, { status: 401 });
  if (Number(req.headers.get("content-length") || 0) > MAX_BODY) return Response.json({ error: "Recording too large" }, { status: 413 });

  let body;
  try { body = await req.json(); } catch { return Response.json({ error: "Bad JSON" }, { status: 400 }); }

  const todos = Array.isArray(body.todos) ? body.todos : [];
  const vocab = cleanVocab(body.vocabulary);
  const language = body.language || "auto";
  const typed = typeof body.text === "string" && body.text.trim() ? body.text.trim() : null;
  const audio = typed ? null : body.audio;
  if (!typed && !audio) return Response.json({ error: "Send audio or text" }, { status: 400 });

  let key;
  try { key = await keyFor(session?.user.id, { charge: true }); } catch (e) {
    return Response.json({ error: e.message }, { status: e.status || 500 });
  }

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (obj) => controller.enqueue(enc.encode(JSON.stringify(obj) + "\n"));
      const t0 = Date.now();
      const ms = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
      const trace = [];
      let draft = null;
      try {
        if (audio) {
          try {
            draft = await transcribeGemini({ audio, mimeType: body.mimeType, vocab, language, key });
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
        // On failure the client gets the draft back so nothing the user said is lost.
        const out = await runBrain({ audio, mimeType: body.mimeType, draft, typed, todos, vocab, language, today: body.today, key });
        trace.push(`list: ${out.model} @ ${ms()}`);
        console.log("[process]", trace.join(" | "));
        emit({ type: "done", draft, transcript: out.transcript, summary: out.summary, todos: mergeTodos(todos, out.todos), trace });
      } catch (e) {
        emit({ type: "error", error: e.message || "Something broke", draft });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-cache" } });
}
