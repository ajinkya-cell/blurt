"use client";
// Mic recording with LIVE transcription.
// mic -> 16 kHz PCM -> /live WebSocket (text appears while you talk) -> to-do list ~1.5s after you stop.
// A MediaRecorder clip is recorded at the same time; if live fails, that clip is handed to onAudio().
import { useCallback, useEffect, useRef, useState } from "react";
import { blobToBase64 } from "@/lib/client";

const MAX_MS = 9.5 * 60 * 1000; // Gemini Live sessions cap at 10 min
export const BAR_N = 36;

function pickMime() {
  for (const m of ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"])
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m;
  return "";
}

/**
 * callbacks (always read fresh, so they can close over current state):
 *   context()          -> { vocabulary, language, todos, today } sent with the request
 *   setStatus(msg, err)
 *   onDraft(text)      -> transcript is ready, list is being updated
 *   onDone(result)     -> {transcript, summary, todos, trace}
 *   onFail(draft, msg) -> AI was busy; draft (may be empty) is what was heard
 *   onAudio({audio, mimeType}) -> live failed; process the recorded clip instead
 */
export function useVoice(barsRef, callbacks) {
  const cb = useRef(callbacks);
  cb.current = callbacks;
  const R = useRef({ levels: new Array(BAR_N).fill(0) });
  const [phase, setPhase] = useState("idle"); // idle | recording | finishing
  const phaseRef = useRef("idle");
  const [wave, setWave] = useState({ text: "", live: false });

  const go = (p) => { phaseRef.current = p; setPhase(p); };

  const paintLive = (L) => {
    const text = L.interim && !L.final.includes(L.interim) ? `${L.final} ${L.interim}`.trim() : L.final || L.interim;
    setWave({ text, live: !!L.interim });
  };

  const meter = (src) => {
    const r = R.current;
    const an = r.audioCtx.createAnalyser();
    an.fftSize = 512;
    src.connect(an);
    const buf = new Uint8Array(an.fftSize);
    let tick = 0;
    const loop = () => {
      an.getByteTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += ((v - 128) / 128) ** 2;
      const rms = Math.min(Math.sqrt(sum / buf.length) * 5, 1);
      if (++tick % 3 === 0) { r.levels.shift(); r.levels.push(rms); } // scroll the waveform
      const bars = barsRef.current?.children || [];
      for (let i = 0; i < bars.length; i++)
        bars[i].style.height = `${10 + r.levels[i] * 42 * (0.75 + 0.25 * Math.sin(i * 1.7 + tick / 6))}px`;
      r.raf = requestAnimationFrame(loop);
    };
    loop();
  };

  const startLive = async (src) => {
    const r = R.current;
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/live`);
    ws.binaryType = "arraybuffer";
    const L = { ws, ok: true, final: "", interim: "", resolve: null, queue: [] };
    r.live = L;
    ws.onopen = () => {
      const { vocabulary, language } = cb.current.context();
      ws.send(JSON.stringify({ type: "start", vocabulary, language }));
      L.queue.splice(0).forEach((b) => ws.send(b));
    };
    ws.onmessage = (e) => {
      const ev = JSON.parse(e.data);
      if (ev.type === "interim") { L.interim = ev.text; paintLive(L); }
      else if (ev.type === "final") { L.final = ev.text; L.interim = ""; paintLive(L); }
      else if (ev.type === "draft") cb.current.onDraft(ev.draft);
      else if (ev.type === "done" || ev.type === "error") {
        if (ev.type === "error" && ev.fallback) L.ok = false;
        else if (ev.type === "error" && !L.resolve) L.early = ev; // e.g. free limit used up: no point uploading the clip
        L.resolve?.(ev);
      }
    };
    ws.onclose = () => {
      if (L.resolve) L.resolve({ type: "error", error: "Live connection closed", fallback: true });
      else L.ok = false;
    };

    await r.audioCtx.audioWorklet.addModule("/pcm-worklet.js");
    const node = new AudioWorkletNode(r.audioCtx, "pcm-worklet");
    L.node = node;
    node.port.onmessage = (e) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(e.data);
      else if (ws.readyState === WebSocket.CONNECTING) L.queue.push(e.data);
    };
    src.connect(node);
  };

  const stop = useCallback(async () => {
    if (phaseRef.current !== "recording") return;
    const r = R.current;
    clearInterval(r.timer);
    cancelAnimationFrame(r.raf);
    r.levels.fill(0);
    const recorded = new Promise((res) => (r.recorder.onstop = res));
    r.recorder.stop();
    r.live?.node?.port.postMessage("flush");
    r.stream.getTracks().forEach((t) => t.stop());
    const ctx = r.audioCtx;
    setTimeout(() => ctx?.close(), 300);

    if (Date.now() - r.startedAt < 600) {
      r.live?.ws.close();
      go("idle");
      return cb.current.setStatus("That was quick — hold on a bit longer.");
    }

    go("finishing");
    const L = r.live;
    r.live = null;
    let result = L?.early || null;
    if (!result && L?.ok && L.ws.readyState === WebSocket.OPEN) {
      cb.current.setStatus("Finishing up…");
      result = await new Promise((resolve) => {
        L.resolve = resolve;
        setTimeout(() => {
          const { todos, today } = cb.current.context();
          L.ws.send(JSON.stringify({ type: "stop", todos, today }));
        }, 150);
        setTimeout(() => resolve({ type: "error", error: "Live timed out", fallback: true }), 20000);
      });
    }
    L?.ws.close();
    go("idle");

    if (result?.type === "done") return cb.current.onDone(result);
    if (result?.type === "error" && !result.fallback) return cb.current.onFail(result.draft || "", result.error);

    console.warn("[live] falling back to file transcription", result);
    await recorded;
    const blob = new Blob(r.chunks, { type: r.recorder.mimeType || "audio/webm" });
    if (blob.size < 2000) return cb.current.setStatus("I didn't catch that — try again.", true);
    await cb.current.onAudio({ audio: await blobToBase64(blob), mimeType: blob.type });
  }, []);

  const start = useCallback(async () => {
    if (phaseRef.current !== "idle") return;
    const r = R.current;
    try {
      r.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
    } catch {
      return cb.current.setStatus("Microphone blocked. Allow mic access and try again.", true);
    }
    const mimeType = pickMime();
    r.recorder = new MediaRecorder(r.stream, mimeType ? { mimeType, audioBitsPerSecond: 64000 } : undefined);
    r.chunks = [];
    r.recorder.ondataavailable = (e) => e.data.size && r.chunks.push(e.data);
    r.recorder.start(1000);
    r.startedAt = Date.now();
    setWave({ text: "", live: false });
    go("recording");
    r.timer = setInterval(() => {
      const s = Math.floor((Date.now() - r.startedAt) / 1000);
      cb.current.setStatus(`${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} · tap the red button when you're done`);
      if (Date.now() - r.startedAt > MAX_MS) stop();
    }, 250);

    r.audioCtx = new AudioContext({ sampleRate: 16000 });
    const src = r.audioCtx.createMediaStreamSource(r.stream);
    meter(src);
    startLive(src).catch((e) => {
      console.warn("[live] unavailable:", e);
      if (r.live) r.live.ok = false;
    });
  }, [stop]);

  // Release the mic if the page unmounts mid-recording.
  useEffect(() => () => {
    const r = R.current;
    clearInterval(r.timer);
    cancelAnimationFrame(r.raf);
    r.stream?.getTracks().forEach((t) => t.stop());
    r.live?.ws.close();
  }, []);

  return { phase, wave, start, stop };
}
