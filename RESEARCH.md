# Blurt — Speech-to-Text Research (Dec 2026)

Goal: the most accurate speech-to-text possible, at **zero cost**. It has to handle pauses,
self-corrections ("no wait, Thursday"), filler words, and **names**, and produce grammatically clean text.

## TL;DR — what we use

| Stage | Model | Cost | Why |
|---|---|---|---|
| 1. Draft transcript | **`gemini-3.5-transcribe`** (Google, Gemini API) | Free tier | Dedicated STT model: 85+ languages with code-switching, **custom vocabulary up to 1,000 terms** (names!), "smart" mode that removes fillers and formats text. ~$0.005/min if you ever go paid. |
| 1b. Fallback STT (optional) | Groq `whisper-large-v3` | Free tier (~28,800 audio-sec/day) | Used only if Gemini Transcribe fails. You already know it from Rusper. |
| 2. Audio-grounded correction + to-do extraction | **`gemini-3.8-flash`** | Free tier | Hears the **same audio** *and* reads the draft, so it can fix misheard names and words, resolve self-corrections, fix grammar, and update the to-do list in one call. |

Accuracy comes from combining these: a dedicated STT model biased toward your names list, then a
multimodal LLM that re-listens to verify the result. Neither model on its own is as reliable.

## Options considered

### Google (free)
- **Gemini 3.5 Transcribe** (`gemini-3.5-transcribe`, plus `gemini-3.5-transcribe-live` for streaming).
  Free on the Gemini API free tier. Features: language auto-detect (85+), custom vocabulary (best ≤100 terms),
  smart mode (filler removal, formatting, voice editing via `source_text`), diarization (≤8 speakers),
  word timestamps. Limits: 1 h of audio per request (30 min with diarization/timestamps); Live sessions max 10 min.
  Catches: custom vocabulary can't be combined with diarization or timestamps, and smart mode can't either.
  It's called via the new `POST /v1beta/interactions` endpoint, not `generateContent`.
- **Gemini 3.8 Flash / 3.5 Flash-Lite / 4 Hydrogen**: general multimodal models that accept audio
  (wav, mp3, ogg, flac, **webm**, …) and are free on the free tier. Audio costs 32 tokens/sec.
- **Google Cloud Speech-to-Text (Chirp)**: has a small monthly free quota but needs a billing account. Skipped.
- **Browser Web Speech API**: free but low accuracy, no vocabulary control, Chrome-only. Skipped.

**Free-tier caveats:**
- On the free tier, Google **uses your content to improve its products**. Paid tier does not.
- Rate limits are per project and shown only in AI Studio (aistudio.google.com/rate-limit). A forum
  thread reports some Transcribe projects enforced at 100 requests/day, so check yours.
- Gemini Flash paid prices double on 2027-01-01. The free tier is unchanged.

### Open-weight models (free, run locally) — Hugging Face Open ASR Leaderboard, late 2026
| Model | Avg WER (English) |
|---|---|
| NVIDIA Nemotron 3.5 Transcribe | ~5.33% (reported #1 open model, Oct 2026) |
| Qwen3-ASR-1.7B | ~5.40% |
| Cohere Transcribe 2B | ~5.4–5.8% |
| NVIDIA Canary-Qwen 2.5B | ~5.63% |
| Parakeet TDT v2 | ~6.02% |
| Whisper large-v3 | ~7.16% (now well behind) |

These are a good **phase-2 option** (fully offline and private), but they need a GPU or a Python
sidecar. For the MVP, Gemini is free and more accurate on names with context.

### Other free tiers
- **Groq Whisper large-v3 / turbo**: about 20 RPM, 28,800 audio-sec/day, and a minimum of 10 s billed per request. Fast, but less accurate than the above.
- Deepgram and AssemblyAI give sign-up credits, not free forever.

## Accuracy tricks built into the MVP
1. **Personal dictionary** (names, places, jargon) sent as `custom_vocabulary` to Transcribe and as context to Flash.
2. **Two-pass, audio-grounded correction**: Flash hears the audio and checks the draft, so it doesn't just guess from text.
3. **Self-correction handling**: "call Ravi on Monday, no, Tuesday" becomes "Call Ravi on Tuesday".
4. **Existing to-do list as context**, so "I finished the gym thing" marks the right task done.
5. Recording is never cut at pauses. One continuous clip is sent, so broken-up speech keeps its context.
6. Language can be pinned (e.g. `en-IN`, `hi-IN`) or auto-detected, which handles Hinglish code-switching.

## Sources
- Gemini pricing: https://ai.google.dev/gemini-api/docs/pricing
- Gemini rate limits: https://ai.google.dev/gemini-api/docs/rate-limits
- Gemini 3.5 Transcribe: https://aistudio.google.com/docs/models/gemini-3.5-transcribe
- Transcribe guide: https://aistudio.google.com/docs/transcribe
- Audio understanding: https://aistudio.google.com/docs/audio
- Transcribe RPD forum report: https://discuss.ai.google.dev/t/tier-2-gemini-3-5-transcribe-shows-10-000-rpd-but-api-enforces-100-rpd/183223
- Open ASR leaderboard analysis: https://northflank.com/blog/best-open-source-speech-to-text-stt-model-in-2026-benchmarks , https://pinggy.io/blog/best_open_source_self_hosted_speech_to_text_models/
- Groq rate limits: https://console.groq.com/docs/rate-limits
