// AudioWorklet: turns mic audio into 16 kHz 16-bit PCM chunks (~40 ms) and reports loudness.
class PcmRecorder extends AudioWorkletProcessor {
  constructor() { super(); this.buf = []; this.ratio = sampleRate / 16000; this.pos = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    let sum = 0;
    for (let i = 0; i < ch.length; i++) sum += ch[i] * ch[i];
    // simple decimation to 16 kHz
    for (; this.pos < ch.length; this.pos += this.ratio) this.buf.push(ch[Math.floor(this.pos)]);
    this.pos -= ch.length;
    if (this.buf.length >= 640) {
      const out = new Int16Array(this.buf.length);
      for (let i = 0; i < this.buf.length; i++) out[i] = Math.max(-1, Math.min(1, this.buf[i])) * 0x7fff;
      this.port.postMessage({ pcm: out.buffer, rms: Math.sqrt(sum / ch.length) }, [out.buffer]);
      this.buf = [];
    }
    return true;
  }
}
registerProcessor('pcm-recorder', PcmRecorder);
