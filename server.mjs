// Blurt — Next.js custom server.
// Next.js serves the pages and /api routes. This wrapper exists only to add the /live WebSocket
// (route handlers can't upgrade connections), which streams mic audio to Gemini Transcribe Live.
import { createServer } from "node:http";
import next from "next";
import { attachLive } from "./lib/live.mjs";
import { DB_ENABLED, migrate } from "./lib/auth.mjs";
import { FREE_DAILY_LIMIT, migrateKeys } from "./lib/keys.mjs";

const dev = !process.argv.includes("--prod");
if (!dev) process.env.NODE_ENV = "production";
const port = Number(process.env.PORT || 5173);

if (DB_ENABLED) {
  try {
    await migrate();
    await migrateKeys();
    console.log(`[db] accounts on (Postgres connected). Shared key: ${FREE_DAILY_LIMIT} free rants per person per day`);
  } catch (e) {
    console.error("[db] could not reach the database:", e.message);
  }
} else {
  console.log("[db] DATABASE_URL not set: local mode, no accounts");
}

const app = next({ dev, port });
const handle = app.getRequestHandler();
await app.prepare();

const server = createServer((req, res) => handle(req, res));
attachLive(server, app.getUpgradeHandler());
server.listen(port, () => {
  console.log(`Blurt → http://localhost:${port} (${dev ? "dev" : "production"})`);
  if (!process.env.GEMINI_API_KEY) {
    console.warn(DB_ENABLED
      ? "⚠  GEMINI_API_KEY not set: there's no shared key, so everyone must add their own in Settings."
      : "⚠  GEMINI_API_KEY not set. Copy .env.example to .env and add your free key.");
  }
});
