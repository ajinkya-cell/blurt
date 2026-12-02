// Quick check for a deploy: which keys are set and whether the database answers. Never returns secret values.
import { DB_ENABLED, GOOGLE_ENABLED, pool } from "@/lib/auth.mjs";
import { BRAIN_MODELS, GEMINI_KEY, GROQ_KEY, TRANSCRIBE_MODEL } from "@/lib/gemini.mjs";

export const dynamic = "force-dynamic";

async function database() {
  if (!DB_ENABLED) return "off (no DATABASE_URL)";
  try {
    const { rows } = await pool.query(`select to_regclass('public.user') is not null as auth, to_regclass('public.user_space') is not null as space, to_regclass('public.user_gemini') is not null as keys`);
    const missing = Object.entries(rows[0]).filter(([, ok]) => !ok).map(([t]) => t);
    return missing.length ? `connected, but tables missing: ${missing.join(", ")}` : "ok";
  } catch (e) {
    return `can't connect: ${e.code || e.message}`;
  }
}

export async function GET(req) {
  return Response.json({
    database: await database(),
    authSecret: !!process.env.BETTER_AUTH_SECRET,
    authURL: process.env.BETTER_AUTH_URL || "(not set)",
    requestOrigin: new URL(req.url).origin,
    gemini: !!GEMINI_KEY, groq: !!GROQ_KEY, google: GOOGLE_ENABLED,
    transcribe: TRANSCRIBE_MODEL, brain: BRAIN_MODELS.join(" → "),
  });
}
