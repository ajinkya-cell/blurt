// The signed-in person's own Gemini key: GET status + today's free usage, PUT to save (checked with Google first), DELETE to remove.
// The key itself is never sent back, only its last 4 characters.
import { DB_ENABLED, getSession } from "@/lib/auth.mjs";
import { checkKey, keyInfo, removeKey, saveKey } from "@/lib/keys.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function who(req) {
  if (!DB_ENABLED) return { error: Response.json({ error: "Accounts are off" }, { status: 404 }) };
  const session = await getSession(req.headers);
  if (!session) return { error: Response.json({ error: "Sign in first" }, { status: 401 }) };
  return { id: session.user.id };
}

export async function GET(req) {
  const { id, error } = await who(req);
  if (error) return error;
  return Response.json(await keyInfo(id));
}

export async function PUT(req) {
  const { id, error } = await who(req);
  if (error) return error;
  const body = await req.json().catch(() => ({}));
  const key = typeof body.key === "string" ? body.key.trim() : "";
  const problem = await checkKey(key);
  if (problem) return Response.json({ error: problem }, { status: 400 });
  await saveKey(id, key);
  return Response.json(await keyInfo(id));
}

export async function DELETE(req) {
  const { id, error } = await who(req);
  if (error) return error;
  await removeKey(id);
  return Response.json(await keyInfo(id));
}
