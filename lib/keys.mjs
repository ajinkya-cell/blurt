// Whose Gemini key pays for a request.
// Each person can save their own (free) Gemini key: stored encrypted, used only for their requests,
// no limit. Without one they use the app's shared key, capped at FREE_DAILY_LIMIT rants a day.
import crypto from "node:crypto";
import { DB_ENABLED, pool } from "./auth.mjs";
import { GEMINI_KEY } from "./gemini.mjs";

export const FREE_DAILY_LIMIT = Math.max(0, Number(process.env.FREE_DAILY_LIMIT ?? 30) || 0);
export const QUOTA_PREFIX = "Daily free limit reached";

// AES-256-GCM. The encryption key comes from KEY_ENCRYPTION_SECRET (or BETTER_AUTH_SECRET).
// Changing that secret makes saved keys unreadable; people would just paste theirs again.
const secret = process.env.KEY_ENCRYPTION_SECRET || process.env.BETTER_AUTH_SECRET || "";
// The salt keeps the app's old name on purpose: changing it would make every saved key unreadable.
const aesKey = crypto.createHash("sha256").update(`stupido-gemini-key:${secret}`).digest();

function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", aesKey, iv);
  const data = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString("base64")).join(".");
}

function decrypt(blob) {
  try {
    const [iv, tag, data] = blob.split(".").map((s) => Buffer.from(s, "base64"));
    const d = crypto.createDecipheriv("aes-256-gcm", aesKey, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export async function migrateKeys() {
  await pool.query(`
    create table if not exists user_gemini (
      user_id    text primary key references "user"(id) on delete cascade,
      key_enc    text not null,
      last4      text not null,
      updated_at timestamptz not null default now()
    )`);
  await pool.query(`
    create table if not exists gemini_usage (
      user_id text not null references "user"(id) on delete cascade,
      day     date not null,
      count   int  not null default 0,
      primary key (user_id, day)
    )`);
}

async function ownKey(userId) {
  const { rows } = await pool.query("select key_enc from user_gemini where user_id = $1", [userId]);
  return rows[0] ? decrypt(rows[0].key_enc) : null;
}

async function usedToday(userId) {
  const { rows } = await pool.query("select count from gemini_usage where user_id = $1 and day = current_date", [userId]);
  return rows[0]?.count || 0;
}

/** What Settings shows: whose key is in use and how much of today's free limit is gone. */
export async function keyInfo(userId) {
  const [{ rows }, used] = await Promise.all([
    pool.query("select last4 from user_gemini where user_id = $1", [userId]),
    usedToday(userId),
  ]);
  return { own: !!rows[0], last4: rows[0]?.last4 || null, used, limit: FREE_DAILY_LIMIT, shared: !!GEMINI_KEY };
}

/** Check a key works by listing models with it. Returns an error message, or null if it's fine. */
export async function checkKey(key) {
  // Older keys look like "AIza…"; newer AI Studio keys look like "AQ.Ab8…" (with a dot).
  if (!/^[\w.-]{20,300}$/.test(key)) return "That doesn't look like a Gemini API key.";
  try {
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", {
      headers: { "x-goog-api-key": key },
      signal: AbortSignal.timeout(10_000),
    });
    if (r.ok) return null;
    return r.status === 400 || r.status === 401 || r.status === 403 ? "Google didn't accept that key." : `Google said ${r.status}. Try again.`;
  } catch {
    return "Couldn't reach Google to check the key. Try again.";
  }
}

export async function saveKey(userId, key) {
  await pool.query(
    `insert into user_gemini (user_id, key_enc, last4, updated_at) values ($1, $2, $3, now())
     on conflict (user_id) do update set key_enc = $2, last4 = $3, updated_at = now()`,
    [userId, encrypt(key), key.slice(-4)],
  );
}

export async function removeKey(userId) {
  await pool.query("delete from user_gemini where user_id = $1", [userId]);
}

const quotaError = () =>
  Object.assign(new Error(`${QUOTA_PREFIX}: you've used all ${FREE_DAILY_LIMIT} free rants for today. Add your own free Gemini key in Settings for no limit.`), { status: 429 });

/**
 * The Gemini key to use for this person's next request.
 * charge: true counts one rant against the shared daily limit (only when they have no key of their own).
 * Throws an Error with .status 429 when the free limit is used up, or 500 when there's no key at all.
 */
export async function keyFor(userId, { charge }) {
  if (!DB_ENABLED || !userId) {
    if (!GEMINI_KEY) throw Object.assign(new Error("GEMINI_API_KEY missing — add it to .env (free at aistudio.google.com/apikey)"), { status: 500 });
    return GEMINI_KEY;
  }
  const own = await ownKey(userId);
  if (own) return own;
  if (!GEMINI_KEY) throw Object.assign(new Error("Add your free Gemini key in Settings to start."), { status: 402 });
  if (!charge) {
    if ((await usedToday(userId)) >= FREE_DAILY_LIMIT) throw quotaError();
    return GEMINI_KEY;
  }
  if (FREE_DAILY_LIMIT === 0) throw quotaError();
  // Count the rant only if it still fits under the limit (one statement, so two tabs can't race past it).
  const { rows } = await pool.query(
    `insert into gemini_usage (user_id, day, count) values ($1, current_date, 1)
     on conflict (user_id, day) do update set count = gemini_usage.count + 1
     where gemini_usage.count < $2
     returning count`,
    [userId, FREE_DAILY_LIMIT],
  );
  if (!rows.length) throw quotaError();
  return GEMINI_KEY;
}
