// Accounts (Better Auth) + per-user storage on Postgres (Neon).
// Plain Node ESM so both Next.js routes and server.mjs (the /live socket) can use it.
// With no DATABASE_URL the app runs in local mode: no sign-in, the list lives in the browser.
import { betterAuth } from "better-auth";
import pg from "pg";
import dns from "node:dns";
import net from "node:net";

export const DB_ENABLED = !!process.env.DATABASE_URL;

// Some internet providers' DNS can't see *.neon.tech hosts (ENOTFOUND). When the normal
// lookup fails, ask Cloudflare/Google DNS instead. The hostname is still used for TLS, so
// the connection stays verified.
const publicDns = new dns.Resolver();
publicDns.setServers(["1.1.1.1", "8.8.8.8"]);
function lookup(host, opts, cb) {
  dns.lookup(host, opts, (err, address, family) => {
    if (!err) return cb(err, address, family);
    publicDns.resolve4(host, (err2, ips) => {
      if (err2 || !ips.length) return cb(err);
      if (opts?.all) cb(null, ips.map((a) => ({ address: a, family: 4 })));
      else cb(null, ips[0], 4);
    });
  });
}
const stream = () => {
  const socket = new net.Socket();
  const connect = socket.connect.bind(socket);
  socket.connect = (port, host) => connect({ port, host, lookup });
  return socket;
};

export const pool = DB_ENABLED
  ? new pg.Pool({ connectionString: process.env.DATABASE_URL, stream, max: 5, idleTimeoutMillis: 30_000 })
  : null;

const google = process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
  ? { google: { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET } }
  : undefined;
export const GOOGLE_ENABLED = !!google;

// The site's public address. BETTER_AUTH_URL wins; otherwise use what the host platform tells us
// (Vercel, Render, Railway), so a deploy works even if that variable was forgotten.
const platformURL =
  (process.env.VERCEL_PROJECT_PRODUCTION_URL && `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`) ||
  process.env.RENDER_EXTERNAL_URL ||
  (process.env.RAILWAY_PUBLIC_DOMAIN && `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`) ||
  undefined;
const baseURL = process.env.BETTER_AUTH_URL || platformURL;

// Sign-in requests must come from a known address ("Invalid origin" otherwise). Trusted:
// the base URL, anything in TRUSTED_ORIGINS (comma-separated), the platform's URLs, and the
// address the request itself was sent to (same-site requests only, so it still blocks other sites).
const extraOrigins = [
  ...(process.env.TRUSTED_ORIGINS || "").split(",").map((s) => s.trim().replace(/\/$/, "")),
  platformURL,
  process.env.VERCEL_URL && `https://${process.env.VERCEL_URL}`,
  process.env.VERCEL_BRANCH_URL && `https://${process.env.VERCEL_BRANCH_URL}`,
].filter(Boolean);
function trustedOrigins(request) {
  const host = request?.headers?.get("x-forwarded-host") || request?.headers?.get("host");
  return host ? [...extraOrigins, `https://${host}`, `http://${host}`] : extraOrigins;
}

export const auth = DB_ENABLED
  ? betterAuth({
      appName: "Blurt",
      database: pool,
      secret: process.env.BETTER_AUTH_SECRET,
      baseURL,
      trustedOrigins,
      emailAndPassword: { enabled: true, minPasswordLength: 8, autoSignIn: true },
      socialProviders: google,
      session: { expiresIn: 60 * 60 * 24 * 30, updateAge: 60 * 60 * 24 },
    })
  : null;

/** Session for a request (Headers object), or null. */
export async function getSession(headers) {
  if (!auth) return null;
  try {
    return await auth.api.getSession({ headers });
  } catch (e) {
    console.warn("[auth] session lookup failed:", e.message);
    return null;
  }
}

/** Create Better Auth's tables and ours if they're missing. Safe to run on every start. */
export async function migrate() {
  if (!auth) return;
  const { getMigrations } = await import("better-auth/db/migration");
  const { toBeCreated, toBeAdded, runMigrations } = await getMigrations(auth.options);
  if (toBeCreated.length || toBeAdded.length) {
    await runMigrations();
    console.log("[db] auth tables ready:", [...toBeCreated, ...toBeAdded].map((t) => t.table).join(", "));
  }
  await pool.query(`
    create table if not exists user_space (
      user_id    text primary key references "user"(id) on delete cascade,
      todos      jsonb not null default '[]'::jsonb,
      settings   jsonb not null default '{}'::jsonb,
      updated_at timestamptz not null default now()
    )`);
}

export async function loadSpace(userId) {
  const { rows } = await pool.query("select todos, settings, updated_at from user_space where user_id = $1", [userId]);
  return rows[0] || null;
}

export async function saveSpace(userId, { todos, settings }) {
  await pool.query(
    `insert into user_space (user_id, todos, settings, updated_at) values ($1, coalesce($2::jsonb, '[]'::jsonb), coalesce($3::jsonb, '{}'::jsonb), now())
     on conflict (user_id) do update set
       todos = coalesce($2::jsonb, user_space.todos),
       settings = coalesce($3::jsonb, user_space.settings),
       updated_at = now()`,
    [userId, todos === undefined ? null : JSON.stringify(todos), settings === undefined ? null : JSON.stringify(settings)],
  );
}
