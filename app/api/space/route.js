// The signed-in user's own space: their to-do list and settings.
import { DB_ENABLED, getSession, loadSpace, saveSpace } from "@/lib/auth.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_TODOS = 2000;
const SETTINGS_KEYS = ["vocab", "language", "theme", "appearance"];

async function user(req) {
  if (!DB_ENABLED) return { error: Response.json({ error: "Accounts are off" }, { status: 404 }) };
  const s = await getSession(req.headers);
  if (!s) return { error: Response.json({ error: "Sign in first" }, { status: 401 }) };
  return { id: s.user.id };
}

export async function GET(req) {
  const u = await user(req);
  if (u.error) return u.error;
  const space = await loadSpace(u.id);
  return Response.json({ todos: space?.todos ?? null, deleted: space?.deleted ?? {}, settings: space?.settings ?? {}, updatedAt: space?.updated_at ?? null });
}

export async function PUT(req) {
  const u = await user(req);
  if (u.error) return u.error;
  let body;
  try { body = await req.json(); } catch { return Response.json({ error: "Bad JSON" }, { status: 400 }); }

  let todos;
  if (body.todos !== undefined) {
    if (!Array.isArray(body.todos) || body.todos.length > MAX_TODOS) return Response.json({ error: "Bad list" }, { status: 400 });
    todos = body.todos;
  }
  // Tombstones: { taskId: deletedAtMs }. Older app versions don't send them, which is fine.
  let deleted = {};
  if (body.deleted && typeof body.deleted === "object" && !Array.isArray(body.deleted)) {
    deleted = Object.fromEntries(Object.entries(body.deleted).filter(([, at]) => typeof at === "number").slice(0, 5000));
  }
  let settings;
  if (body.settings && typeof body.settings === "object") {
    settings = Object.fromEntries(SETTINGS_KEYS.filter((k) => typeof body.settings[k] === "string").map((k) => [k, body.settings[k].slice(0, 5000)]));
  }
  const saved = await saveSpace(u.id, { todos, deleted, settings });
  return Response.json({ ok: true, ...saved });
}
