# How Blurt turns your voice into a to-do list

This is the full story of Blurt's speech-to-text: what happens from the moment you tap the mic to the moment your list updates, why it's built this way, how to make it faster, and how to swap Gemini for any other speech engine.

> **In one line:** your browser records your voice → the server sends it to a speech model that writes down the words → a second AI (the "brain") reads those words plus your current list and returns the updated list.

---

## Contents

1. [The two-step idea](#1-the-two-step-idea)
2. [The two roads: live and file](#2-the-two-roads-live-and-file)
3. [Road A: live streaming, step by step](#3-road-a-live-streaming-step-by-step)
4. [Road B: file upload, step by step](#4-road-b-file-upload-step-by-step)
5. [The safety net: what happens when something fails](#5-the-safety-net-what-happens-when-something-fails)
6. [The brain: words → list](#6-the-brain-words--list)
7. [Accuracy tricks](#7-accuracy-tricks)
8. [Languages](#8-languages)
9. [Making it provider-independent (not locked to Gemini)](#9-making-it-provider-independent-not-locked-to-gemini)
10. [Making it faster](#10-making-it-faster)
11. [Settings you can change](#11-settings-you-can-change)
12. [File map](#12-file-map)

---

## 1. The two-step idea

Blurt never asks one model to do everything. It splits the job in two:

| Step | Job | Model today | Why a separate step |
|---|---|---|---|
| **1. Ears** (speech-to-text) | Write down exactly what you said | `gemini-3.5-transcribe` (file) / `gemini-3.5-transcribe-live` (live) | A dedicated speech model is more accurate, supports a **custom vocabulary** (your names list) and removes "um"s in "smart" mode. |
| **2. Brain** (understanding) | Clean the sentence and update the list | `gemini-3.5-flash-lite`, falling back to bigger models | A text model is great at "Monday, no wait, Tuesday" → Tuesday, matching "the gym thing" to an existing task, dates and subtasks. |

Splitting them has three benefits:

- **Better accuracy.** Each model does what it's best at.
- **Speed.** The brain only reads short text, not audio, so it answers fast.
- **Easy swapping.** You can replace the ears without touching the brain, and the other way round (see [section 9](#9-making-it-provider-independent-not-locked-to-gemini)).

---

## 2. The two roads: live and file

When you tap the mic, Blurt starts **two recordings at the same time** from the same microphone:

```mermaid
flowchart LR
    MIC[🎙️ Microphone] --> A[Road A: live stream<br/>16 kHz raw audio, every 100 ms]
    MIC --> B[Road B: normal recording<br/>compressed clip kept in memory]
    A -->|works| LIVE[Words appear while you talk<br/>list ~1.5 s after you stop]
    A -->|fails or not available| B
    B --> FILE[Whole clip uploaded after you stop]
```

| | Road A: **Live** | Road B: **File** |
|---|---|---|
| When it's used | Default, whenever the server supports WebSockets | Backup, when live isn't available or breaks |
| What you see | Your words appear on screen *while you talk* | Nothing until you stop |
| When the list arrives | ~1.5 s after you stop (brain only) | After upload + transcription + brain |
| Connection | WebSocket `/live` (a phone call that stays open) | Normal HTTP request to `/api/process` |
| Needs | The custom server (`server.mjs`) | Works anywhere, including Vercel |

**Important for blurt.ajinkya.org:** Vercel can't keep WebSocket connections open, so the live road never connects there and every rant takes **Road B**. You don't lose anything, because the backup recording was running the whole time, but you lose the "words appear as you talk" effect and some speed. Hosting on Render, Railway or Fly.io (anything that runs `npm start` as a long-lived server) turns Road A on. See [section 10](#10-making-it-faster).

---

## 3. Road A: live streaming, step by step

```mermaid
sequenceDiagram
    participant B as Browser (useVoice.js)
    participant S as Blurt server (live.mjs)
    participant G as Gemini Transcribe Live
    participant L as Gemini Flash-Lite (brain)

    B->>S: open WebSocket /live (login cookie checked)
    B->>S: {type:"start", vocabulary, language}
    S->>S: check this person still has a key / free rants (not charged yet)
    S->>G: open WebSocket + setup (model, language, custom vocabulary, SMART mode)
    loop every 100 ms while you talk
        B->>S: raw audio chunk (binary)
        S->>G: audio chunk (base64)
        G-->>S: interim text / final text
        S-->>B: {type:"interim"} / {type:"final"}  → shown on screen
    end
    B->>S: {type:"stop", todos, today}
    S->>G: audioStreamEnd
    G-->>S: turnComplete (or 3 s safety timer)
    S-->>B: {type:"draft"}  → "Got it — updating your list…"
    S->>S: charge 1 free rant (if using the shared key)
    S->>L: draft + current list + dictionary
    L-->>S: {transcript, todos, summary}
    S-->>B: {type:"done", todos, ...}
```

### 3.1 In the browser ([`components/useVoice.js`](components/useVoice.js))

1. **Ask for the mic** with echo cancellation, noise suppression and auto-gain switched on, in mono.
2. **Start the backup recorder** (`MediaRecorder`, Opus at 64 kbps; Safari falls back to MP4). It saves a chunk every second.
3. **Create an audio pipeline at 16 kHz.** The `AudioContext` itself runs at 16,000 samples per second, the rate speech models expect, so the browser does the resampling for free.
4. **Convert to raw 16-bit audio** in an *AudioWorklet* ([`public/pcm-worklet.js`](public/pcm-worklet.js)). This tiny program runs on the browser's audio thread, turns each sample into a 16-bit number and posts a packet every **100 ms** (1,600 samples = 3,200 bytes).
5. **Send each packet** over the WebSocket. If the socket is still connecting, packets wait in a queue so the first words aren't lost.
6. **Draw the waveform** from the same audio (an analyser node feeding the bars).
7. **Show live text.** `interim` = the model's current guess, which keeps changing; `final` = the settled, cleaned text so far.
8. **Stop:** flush the last partial packet, wait 150 ms so it arrives, then send `{type:"stop"}` with your current list and today's date.

Recordings shorter than 0.6 s are ignored ("That was quick — hold on a bit longer"). Recordings stop automatically at 9.5 minutes, because Gemini Live sessions are capped at 10.

### 3.2 On the server ([`lib/live.mjs`](lib/live.mjs))

The server is a **relay**: the browser never talks to Google directly, so your Gemini key never reaches the browser.

1. **Login check.** The WebSocket upgrade is refused (401) without a valid session cookie.
2. **Key check, without charging.** On `start`, `keyFor(user, {charge:false})` picks the person's own key or the shared one and confirms they still have free rants left. If not, they get the error straight away and the clip isn't uploaded either.
3. **Open the upstream connection** to Gemini Live with:
   - `mode: "SMART"`: removes fillers and formats text
   - `languageCodes`: empty = auto-detect
   - `customVocabulary`: your names list, first 100 entries
4. **Buffer early audio.** Audio that arrives before Google says `setupComplete` is held in `pending`, then sent all at once.
5. **Forward transcripts.** In SMART mode, Google's `inputTranscription` is the *whole cleaned text so far*, so the server **replaces** its copy rather than appending.
6. **Finish.** On `stop` it sends `audioStreamEnd` and waits for `turnComplete`. A **3-second safety timer** uses whatever text it has if Google never confirms.
7. **Charge 1 rant** (only when using the shared key) at the moment it actually becomes a list.
8. **Run the brain** and send back `done`.

### 3.3 The `/live` message protocol

This protocol is Blurt's own and **doesn't depend on Gemini**, which is what makes swapping providers easy later.

| Direction | Message | Meaning |
|---|---|---|
| Browser → server | `{type:"start", vocabulary, language}` | Begin a session |
| Browser → server | *binary* | 100 ms of 16 kHz mono 16-bit PCM |
| Browser → server | `{type:"stop", todos, today}` | Done talking; here's my list |
| Server → browser | `{type:"ready"}` | Speech engine connected |
| Server → browser | `{type:"interim", text}` | Live guess (may change) |
| Server → browser | `{type:"final", text}` | Settled text so far (replaces previous) |
| Server → browser | `{type:"draft", draft}` | Final transcript; brain is working |
| Server → browser | `{type:"done", transcript, summary, todos, trace}` | New list |
| Server → browser | `{type:"error", error, fallback?, draft?}` | `fallback:true` = "use the backup recording" |

---

## 4. Road B: file upload, step by step

Used when live isn't available (e.g. on Vercel) or breaks mid-way.

```mermaid
sequenceDiagram
    participant B as Browser
    participant P as /api/process
    participant T as Gemini Transcribe
    participant W as Groq Whisper (optional)
    participant L as Gemini brain

    B->>P: POST {audio (base64), mimeType, vocabulary, language, todos, today}
    P->>P: login check, size check (≤25 MB), charge 1 free rant
    P->>T: audio + vocabulary + language (smart mode)
    alt Transcribe works
        T-->>P: text
    else Transcribe fails and GROQ_API_KEY is set
        P->>W: same audio
        W-->>P: text
    end
    P-->>B: {type:"draft"}  (streamed immediately)
    P->>L: draft + list  (or the audio itself if both STT models failed)
    L-->>P: new list
    P-->>B: {type:"done"}
```

Details:

- **Format:** the backup recorder's clip (WebM/Opus, or MP4 on Safari), base64-encoded in JSON. The codec part of the type (`;codecs=opus`) is removed before sending to Google.
- **Endpoint:** Gemini Transcribe uses the newer `POST /v1beta/interactions` API (not `generateContent`) with `transcription_config: { mode: "smart", language_codes, custom_vocabulary }`. Timeout: 30 s.
- **Streaming reply:** `/api/process` answers in **NDJSON** (one JSON object per line). The transcript (`draft`) appears on screen *before* the list is ready, and `lib/client.js → postProcess()` reads the lines as they arrive.
- **Typed input** uses the same endpoint: `{text}` instead of `{audio}` skips step 1, and the brain only fixes typos.

---

## 5. The safety net: what happens when something fails

Blurt is built so that **what you said is never lost**:

```
Live stream (Gemini Live)
   │ fails / not supported
   ▼
Backup clip → Gemini Transcribe
   │ fails
   ▼
Backup clip → Groq Whisper large-v3   (only if GROQ_API_KEY is set)
   │ fails
   ▼
Brain listens to the audio itself     (Gemini Flash models accept audio)
   │ all brain models busy
   ▼
Your words are put in the "type" box → press Enter to retry
```

The brain itself also has a ladder:

- **Model order:** it tries `BRAIN_MODELS` in order (Flash-Lite → 3.8 Flash → 4 Hydrogen), each with a 10 s timeout.
- **Cooldown:** a model that just failed is skipped for **5 minutes**, so you don't wait on it again.
- **Per-key cooldowns:** cooldowns are tracked *per key*, so one person's overloaded key doesn't slow anyone else down.
- **Busy errors:** free-tier Gemini often returns `503 high demand`, which is why this ladder exists.

Other guards:

- **Out of free rants** (live mode): the error arrives at `start`, so the clip isn't uploaded for nothing.
- **Live socket closed by the server** (Vercel): marks live as broken, and the backup is used at stop.
- **20 s overall timeout** on the live finish, then fall back to the file road.
- **Clip under 2 KB**: "I didn't catch that".

---

## 6. The brain: words → list

[`lib/gemini.mjs → runBrain()`](lib/gemini.mjs) sends one request containing:

- the **transcript draft** (or typed text, or the audio itself as a last resort)
- your **current list** as JSON (only `id, text, category, status, due, subtasks`)
- your **personal dictionary**
- your **language** setting
- **today's date** from *your* device, so "tomorrow" means your tomorrow, not the server's

It forces a **JSON answer with a fixed shape** (`responseSchema`), at `temperature: 0.1` so results are steady:

```json
{ "transcript": "...", "todos": [ ...the FULL updated list... ], "summary": "Added 2 tasks" }
```

The prompt tells it to:

- **Clean the sentence:** remove fillers, resolve self-corrections ("Monday, no wait, Tuesday"), join broken sentences, and write `[unclear]` instead of guessing.
- **Change the list:** add, mark done or in progress, edit, and only remove when you explicitly say so. Every untouched task stays exactly as it was.
- **Pull out dates:** move deadlines out of the text into `due` (`"by Friday"` → the next Friday as `YYYY-MM-DD`).
- **Group lists:** turn shopping or packing lists into **one task with subtasks**.
- **Fix capitalisation** of names and brands.

Afterwards `mergeTodos()` keeps ids stable and gives new tasks a real id. The app then merges the result into your synced list task by task (see `lib/sync.mjs`), so a task that arrives from your phone mid-rant isn't erased.

**Re-listening (optional):** with `VERIFY_WITH_AUDIO=1`, the brain also receives the audio and double-checks the draft against it. This is slightly more accurate on names but adds about 1.5 s, so it's off by default.

---

## 7. Accuracy tricks

| Trick | Where |
|---|---|
| **Personal dictionary** ("Names & words I should always get right" in Settings) → sent as `custom_vocabulary` (max 100) to Gemini Transcribe/Live, as a `prompt` to Whisper, and as spelling rules to the brain | `cleanVocab()`, `transcribeGemini()`, `live.mjs`, `brainPrompt()` |
| **SMART mode** removes fillers and formats punctuation at the speech-to-text step | `mode: "smart"` |
| **Mic clean-up in the browser**: echo cancellation, noise suppression, auto-gain | `getUserMedia` options |
| **One continuous recording**, never cut at pauses, so broken speech keeps its context | `useVoice.js` |
| **Your list as context**, so "I finished the gym thing" finds the right task | `brainPrompt()` |
| **Two passes**: a speech model writes, a language model cleans | whole design |

---

## 8. Languages

### What works today

- **Auto-detect (default):** Gemini Transcribe supports 85+ languages and handles **mixing** (Hinglish, Spanglish…) in one sentence. Auto-detect is the best choice for people who switch languages.
- **Pinned language:** Settings → Language offers `en-IN, en-US, en-GB, hi-IN, mr-IN, es-ES, fr-FR, de-DE, ja-JP`. Pinning helps with accents and short clips where auto-detect can guess wrong.
- **The brain keeps your language:** the prompt says "keep the user's language; if they mix languages, keep it natural", so a Hindi rant gives Hindi tasks.

### How the language setting travels

| Engine | What it receives |
|---|---|
| Gemini Transcribe (file) | `language_codes: ["hi-IN"]`, or nothing for auto |
| Gemini Live | `languageCodes: ["hi-IN"]`, or `[]` for auto |
| Groq Whisper | `language: "hi"`: only the first part, since Whisper uses 2-letter codes |
| Brain | `(hi-IN)` mentioned in the prompt |

### Adding a language

1. Add one line to `LANGUAGES` in [`components/SettingsDialog.jsx`](components/SettingsDialog.jsx), e.g. `["ta-IN", "Tamil"]`. Use a standard BCP-47 code (`language-REGION`).
2. That's it for Gemini. If you add another engine, translate the code in its adapter (see below), because each provider spells languages differently.

### Ideas to go further

- **Remember the detected language** per person and send it as a hint next time. This gives faster, more stable results for single-language speakers while keeping auto-detect for mixers.
- **Show tasks in a chosen language** (e.g. speak Hinglish, get English tasks): add an "output language" setting and pass it to the brain prompt.
- **Right-to-left languages** (Arabic, Urdu, Hebrew) need `dir="auto"` on task text in the UI.

---

## 9. Making it provider-independent (not locked to Gemini)

Today the speech engine is Gemini, but the design already has the right seams:

- **The browser only knows Blurt's own protocol.** Raw 16 kHz PCM over `/live`, or a clip to `/api/process`. It has no idea which company does the transcribing.
- **All provider code lives on the server**, in two files: `lib/gemini.mjs` and `lib/live.mjs`.
- **There is already a second provider** (Groq Whisper) as a fallback.

To make any engine pluggable, put each provider behind the same three small interfaces:

```js
// lib/stt/types.js — what every speech engine must provide

/** Whole clip -> text (Road B). */
// transcribe({ audio: Buffer, mimeType, vocab: string[], language: "auto"|"hi-IN"|..., key })
//   -> Promise<string>

/** Live stream (Road A). */
// openStream({ vocab, language, key, onInterim(text), onFinal(text), onError(err), onClose() })
//   -> { send(pcm16k: Buffer), end(): void, close(): void }

/** Brain: text -> list (stays separate from the ears). */
// runBrain({ draft, typed, todos, vocab, language, today, key })
//   -> Promise<{ transcript, todos, summary }>
```

Then:

```
lib/stt/
  index.js        ← picks engines from env: TRANSCRIBERS="gemini,groq"  LIVE_ENGINE="gemini"
  gemini.js       ← today's code, moved here
  groq.js         ← today's Whisper fallback
  deepgram.js     ← example new provider
  local.js        ← example: your own Whisper/Parakeet server, no cloud at all
```

`/api/process` loops through `TRANSCRIBERS` in order (the same ladder as now), and `live.mjs` calls `openStream()` of `LIVE_ENGINE` instead of talking to Google directly. **The browser doesn't change at all.**

### What each adapter has to translate

| Concept | Blurt's form | Typical differences between providers |
|---|---|---|
| Language | BCP-47 `hi-IN`, or `auto` | Some want `hi`, some `hi-IN`, some a list, some can't auto-detect |
| Dictionary | list of words | "custom vocabulary", "keyterms / keywords with boost", or a free-text "prompt" |
| Audio in (live) | 16 kHz mono 16-bit PCM | Most accept this directly; some want 8/24/48 kHz or base64 instead of binary |
| Audio in (file) | WebM/Opus or MP4 | Most accept these; a few need WAV/FLAC (convert on the server) |
| Live results | `interim` (changing) + `final` (settled, *replace*) | Some send only new pieces (*append*), so the adapter must keep the running text |
| Errors | throw → next engine in the ladder | Map rate limits/overload to "try next" |

### Candidate engines

The rankings in [RESEARCH.md](RESEARCH.md) date from Dec 2026, so check current pricing and limits before choosing.

| Kind | Examples | Good for |
|---|---|---|
| Cloud, free tier | Gemini Transcribe (current), Groq Whisper | Zero cost |
| Cloud, paid, strong streaming | Deepgram, AssemblyAI, Speechmatics, OpenAI realtime transcription | Lowest live latency, enterprise reliability |
| Self-hosted open models | NVIDIA Parakeet / Canary / Nemotron, Qwen3-ASR, Whisper (faster-whisper / whisper.cpp) | Privacy (audio never leaves your server), no per-minute cost; needs a GPU or a strong CPU |
| On-device | Whisper in the browser via WebGPU/WASM | Works offline; heavy download, slower on phones |

The **brain** is a separate seam: any model that can return JSON in a fixed shape can replace Gemini Flash-Lite (Claude, GPT, Llama…), because the prompt and schema are plain text.

---

## 10. Making it faster

Where the time goes in a rant, roughly:

```
you stop talking
 ├─ Road A: finish live text (~0.2–0.5 s) ─┐
 ├─ Road B: upload clip + transcribe whole clip (grows with clip length)
 └─ brain (Flash-Lite, usually < 1 s) ─────┴─→ list on screen
```

Blurt's own code takes milliseconds. Rewriting it in a faster language wouldn't help; **network trips and AI models are the cost**. Ordered by impact:

### Big wins

1. **Turn on live mode in production.** Host the custom server (`npm start`) on Render, Railway or Fly.io instead of Vercel, or run the `/live` relay there and keep the pages on Vercel. Transcription then happens *while you talk*, and after you stop only the brain is left (~1.5 s total, per the design target in `useVoice.js`).
2. **Put the server near Google and the database.** Pick a server region close to your Neon region. Gemini runs worldwide, but each extra continent adds hundreds of milliseconds to every round trip.
3. **Start the brain before you finish.** In live mode, the server already has most of the text during pauses. It could run the brain speculatively on each settled `final` chunk, then only re-run it on the last bit (or not at all if nothing new was said).

### Medium wins

4. **Warm up the connection.** Open the `/live` socket and Google's session when the page loads or the mic button is pressed down, not after recording starts, so `setupComplete` is already done when you speak.
5. **Trim the end wait.** Today it waits 150 ms after stop, then up to 3 s for Google's `turnComplete`. Measure the real numbers in the `[live]` server log and tighten them.
6. **Make the file road lighter.**
   - Record speech at **24–32 kbps Opus** instead of 64 kbps; voice doesn't need more.
   - Send it as **binary** (`multipart/form-data`) instead of base64 JSON, which adds 33%.
   - **Cut silence** at the start and end in the browser (a simple volume threshold) before uploading.
7. **Hedge busy models.** When the first brain model is slow, start the second one after ~1.5 s, and use whichever answers first, instead of waiting for a full 10 s timeout.
8. **Smaller brain requests.** Send only open tasks plus recently finished ones (not your whole history), and keep the prompt short. Fewer tokens means a faster answer.

### Feels-faster wins (perceived speed)

9. **Already done:** live text while talking, and the transcript shown with "Got it — updating your list…" before the list is ready.
10. **Optimistic tasks:** show the transcript's obvious new tasks immediately in a "pending" style, and confirm them when the brain answers.

### How to measure

- **Server logs:** `[live] 4.2s session | list: gemini-3.5-flash-lite 640ms` and `[process] draft: … @ 1.8s | list: … @ 2.6s`.
- **Browser:** the browser console shows `[blurt] pipeline: [...]`, the same trace for each rant.
- Change one thing at a time and compare these numbers.

---

## 11. Settings you can change

All set in `.env` (locally) or in the hosting provider's environment variables.

| Variable | Default | What it does |
|---|---|---|
| `GEMINI_API_KEY` | none | The shared key everyone's free rants use |
| `FREE_DAILY_LIMIT` | `30` | Free rants per person per day on the shared key |
| `TRANSCRIBE_MODEL` | `gemini-3.5-transcribe` | Speech model for the file road |
| `LIVE_MODEL` | `gemini-3.5-transcribe-live` | Speech model for the live road |
| `BRAIN_MODELS` | `gemini-3.5-flash-lite,gemini-3.8-flash,gemini-4-hydrogen` | Brain models, tried in order |
| `BRAIN_TIMEOUT_MS` | `10000` | How long to wait for each brain model |
| `TRANSCRIBE_TIMEOUT_MS` | `30000` | How long to wait for file transcription |
| `VERIFY_WITH_AUDIO` | off | `1` = the brain re-listens to the audio (+~1.5 s, a bit more accurate) |
| `GROQ_API_KEY` | none | Turns on the Whisper fallback |

People can also paste **their own Gemini key** in Settings. It's stored encrypted and used for their rants with no daily limit (`lib/keys.mjs`).

---

## 12. File map

| File | Role |
|---|---|
| [`components/useVoice.js`](components/useVoice.js) | Mic, waveform, both recordings, live socket, fallback decision |
| [`public/pcm-worklet.js`](public/pcm-worklet.js) | Turns mic audio into 16-bit PCM packets every 100 ms |
| [`lib/client.js`](lib/client.js) | `postProcess()`: uploads a clip or text and reads the streamed reply |
| [`server.mjs`](server.mjs) | Custom server that adds the `/live` WebSocket on top of Next.js |
| [`lib/live.mjs`](lib/live.mjs) | Live relay: browser ↔ Gemini Live, then the brain |
| [`app/api/process/route.js`](app/api/process/route.js) | File/typed road: transcribe → fallback → brain, streamed back |
| [`lib/gemini.mjs`](lib/gemini.mjs) | All model calls: Transcribe, Groq Whisper, the brain prompt and schema, model ladder |
| [`lib/keys.mjs`](lib/keys.mjs) | Whose key pays: own key or the shared one with a daily limit |
| [`components/SettingsDialog.jsx`](components/SettingsDialog.jsx) | Language list, dictionary, own-key box |
| [`RESEARCH.md`](RESEARCH.md) | Why these models: comparisons and free-tier limits |
