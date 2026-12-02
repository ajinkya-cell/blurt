import { DB_ENABLED, GOOGLE_ENABLED } from "@/lib/auth.mjs";
import { BRAIN_MODELS, GEMINI_KEY, GROQ_KEY, TRANSCRIBE_MODEL } from "@/lib/gemini.mjs";

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ gemini: !!GEMINI_KEY, groq: !!GROQ_KEY, transcribe: TRANSCRIBE_MODEL, brain: BRAIN_MODELS.join(" → "), accounts: DB_ENABLED, google: GOOGLE_ENABLED });
}
