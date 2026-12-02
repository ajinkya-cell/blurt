# Blurt

A stupid-simple, voice-first to-do list. Tap the mic, ramble about everything on your plate
(ums, pauses and "no wait" are all fine), and it turns that into a clean, categorized to-do list.
The goal is **very accurate** speech-to-text at **$0**.

See [RESEARCH.md](RESEARCH.md) for why these models were chosen.

## How accuracy works
```
mic ──(live, while you talk)──► Gemini 3.5 Transcribe Live   (smart mode + your names list)
  └─ live fails? ─► the recorded clip ─► Gemini 3.5 Transcribe ─► [Groq Whisper, optional]
       └─► Gemini Flash-Lite reads the transcript (falls back to bigger models if busy)
             → fixes misheard names, resolves self-corrections, fixes grammar
             → updates your to-do list (add / start / finish / edit / drop, due dates, sub-items)
```

## Run it
1. Get a free key at https://aistudio.google.com/apikey
2. Copy `.env.example` to `.env` and paste the key in as `GEMINI_API_KEY=...`
3. Install once (needs Node 22.9 or newer): `npm install`
4. Start the dev server, then open http://localhost:5173
   ```powershell
   npm run dev
   ```
5. For a production run, build first, then start:
   ```powershell
   npm run build
   ```
   ```powershell
   npm start
   ```

## Accounts (Neon Postgres)
Put a Neon connection string in `.env` as `DATABASE_URL`, plus a random `BETTER_AUTH_SECRET`
(see `.env.example`). On start the server creates its tables by itself. Then:
- New visitors see a short onboarding (`/welcome`), then make a free account (`/login`).
- Each person's list and settings are saved to their own row in the database and sync across devices.
- The AI endpoints and the live socket only work for signed-in people, so the shared Gemini key isn't open to the world.
- **Gemini keys:** everyone gets `FREE_DAILY_LIMIT` rants a day (default 30) on your shared `GEMINI_API_KEY`.
  Anyone can paste their own free key (Settings → Gemini key) for no limit. It's checked with Google,
  stored encrypted (AES-256-GCM, from `KEY_ENCRYPTION_SECRET` or `BETTER_AUTH_SECRET`) and only used for their rants.
  Leave `GEMINI_API_KEY` empty and everyone must bring their own.
- If your internet provider's DNS can't find the Neon host, the app falls back to Cloudflare/Google DNS by itself.
- Without `DATABASE_URL` the app runs in local mode: no sign-in, the list stays in the browser.

## Deploying
Set the same variables as your `.env` on the host (never commit `.env`), with
`BETTER_AUTH_URL` changed to the live address, e.g. `https://your-app.onrender.com`.
Run it with `npm run build` then `npm start`. Use a normal Node host (Render, Railway, Fly.io)
so the live voice socket works; on Vercel the app still works but voice falls back to
upload-then-transcribe, which is slower.
"Invalid origin" on sign-in means the site's address isn't trusted: set `BETTER_AUTH_URL`
(or add it to `TRUSTED_ORIGINS`) and redeploy.

## Themes
Five palettes, each with light and dark: Original, Tomato & Sage, Navy & Coral, Teal & Sunflower,
Violet & Apricot. Tap the colour dot (or press **T**) to cycle, or pick one in Settings.
Colours live at the top of `app/globals.css`; the list is in `lib/themes.js`.

## Code map (Next.js App Router)
- `app/page.jsx`: the app (redirects to `/welcome` when signed out). `app/login`, `app/welcome`: sign-in and onboarding.
- `components/BlurtApp.jsx`: the whole main screen (list, filters, search, progress, dock, toasts, sync).
- `components/TodoCard.jsx`, `SettingsDialog.jsx`, `Toasts.jsx`, `AuthForm.jsx`, `Onboarding.jsx`, `BrandArt.jsx`.
- `components/useVoice.js`: mic recording, waveform and the live connection.
- `app/api/process`: recorded clip or typed text to an updated list. `app/api/space`: load/save the signed-in user's list.
- `app/api/key` + `lib/keys.mjs`: each person's own Gemini key (encrypted) and the shared key's daily limit.
- `app/api/auth/[...all]`: Better Auth (email + password, optional Google).
- `lib/gemini.mjs`: Gemini Transcribe, Groq fallback, the to-do "brain" prompt and model fallback chain.
- `lib/auth.mjs`: Better Auth setup, database pool, table creation and the per-user storage queries.
- `lib/live.mjs` + `server.mjs`: Next.js route handlers can't hold WebSockets, so a small custom
  server runs Next.js and adds the `/live` socket. Host it on a normal Node server
  (Render, Railway, Fly.io), not Vercel.

## Tips
- **Settings → Names & words**: add the people, places and jargon you say often. This is the biggest accuracy boost.
- Pin a language (e.g. English (India)) if auto-detect ever misfires.
- Shortcuts: **Space** talk, **N** type, **/** search, **T** next theme, **Ctrl+Z** undo.
- Press **Space** to start or stop recording. Click a task's circle to move it todo → doing → done. Click the text to edit it.
- Signed in, your list is saved to your account. In local mode it's saved in your browser.

## Free-tier notes
- On Gemini's free tier, Google may use your audio to improve its products. Use a paid key if that matters.
- Free-tier rate limits are per project. Check https://aistudio.google.com/rate-limit

## Live mode (default)
While you talk, the mic audio streams to Gemini 3.5 Transcribe **Live** through this server's `/live`
WebSocket. Text appears as you speak, and the to-do list updates about 1.5 seconds after you stop.
A normal recording is made at the same time. If live mode fails for any reason, that recording is
transcribed the regular way instead (about 5 seconds). Live sessions are capped at 10 minutes, so
recording stops on its own at 9.5 minutes.

