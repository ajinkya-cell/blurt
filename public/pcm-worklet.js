// Converts mic audio to 16-bit PCM and posts ~100 ms chunks.
// The AudioContext runs at 16 kHz, so no resampling is needed here.
class PcmWorklet extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = Math.round(sampleRate / 10); // 100 ms
    this.buf = new Int16Array(this.size);
    this.n = 0;
    this.port.onmessage = (e) => {
      if (e.data === "flush" && this.n) {
        this.port.postMessage(this.buf.slice(0, this.n).buffer, []);
        this.n = 0;
      }
    };
  }
  process(inputs) {
    const ch = inputs[0]?.[0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const s = Math.max(-1, Math.min(1, ch[i]));
      this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.n === this.size) {
        const out = this.buf.buffer;
        this.port.postMessage(out, [out]);
        this.buf = new Int16Array(this.size);
        this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor("pcm-worklet", PcmWorklet);
