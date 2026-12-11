import { GoogleGenAI, Modality } from '@google/genai';
import { SYSTEM, declarations } from './tools.js';

const b64 = (buf) => { let s = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0)).buffer;

// Plays 24 kHz PCM chunks back to back; can be cut off when the owner interrupts.
class Player {
  constructor() { this.ctx = new AudioContext({ sampleRate: 24000 }); this.t = 0; this.nodes = []; }
  play(buf) {
    const pcm = new Int16Array(buf); const f = new Float32Array(pcm.length);
    for (let i = 0; i < pcm.length; i++) f[i] = pcm[i] / 0x8000;
    const ab = this.ctx.createBuffer(1, f.length, 24000); ab.copyToChannel(f, 0);
    const src = this.ctx.createBufferSource(); src.buffer = ab; src.connect(this.ctx.destination);
    this.t = Math.max(this.t, this.ctx.currentTime + 0.02); src.start(this.t); this.t += ab.duration;
    this.nodes.push(src); src.onended = () => { this.nodes = this.nodes.filter((n) => n !== src); };
  }
  stop() { this.nodes.forEach((n) => { try { n.stop(); } catch { /* already stopped */ } }); this.nodes = []; this.t = 0; }
  get speaking() { return this.nodes.length > 0; }
  close() { this.stop(); this.ctx.close(); }
}

/**
 * One Gemini Live session. Events go to onEvent({type, ...}):
 *  status, user_text, bot_text, tool, turn_done, interrupted, latency, error
 * handleTool(name, args) must return the JSON response for a function call.
 */
export class LiveBahi {
  constructor({ onEvent, handleTool }) { this.onEvent = onEvent; this.handleTool = handleTool; this.lastVoiceAt = 0; this.awaitingFirstAudio = false; }

  async connect({ apiKey, tokenUrl, model }) {
    let key = apiKey; let httpOptions;
    if (!key && tokenUrl) {
      const r = await fetch(tokenUrl, { method: 'POST' });
      if (!r.ok) throw new Error('Token server error ' + r.status);
      key = (await r.json()).token; httpOptions = { apiVersion: 'v1alpha' };
    }
    if (!key) throw new Error('No Gemini API key or token server set.');
    const ai = new GoogleGenAI({ apiKey: key, httpOptions });
    this.player = new Player();
    this.onEvent({ type: 'status', value: 'connecting' });
    this.session = await ai.live.connect({
      model,
      config: {
        responseModalities: [Modality.AUDIO],
        systemInstruction: SYSTEM,
        tools: [{ functionDeclarations: declarations }],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
      },
      callbacks: {
        onopen: () => this.onEvent({ type: 'status', value: 'live' }),
        onmessage: (m) => this.onMessage(m),
        onerror: (e) => this.onEvent({ type: 'error', value: e?.message || 'Connection error' }),
        onclose: (e) => this.onEvent({ type: 'status', value: 'closed', reason: e?.reason }),
      },
    });
  }

  async onMessage(m) {
    const sc = m.serverContent;
    if (sc?.inputTranscription?.text) this.onEvent({ type: 'user_text', value: sc.inputTranscription.text });
    if (sc?.outputTranscription?.text) this.onEvent({ type: 'bot_text', value: sc.outputTranscription.text });
    for (const p of sc?.modelTurn?.parts || []) {
      if (p.inlineData?.data && p.inlineData.mimeType?.startsWith('audio/')) {
        if (this.awaitingFirstAudio && this.lastVoiceAt) {
          this.onEvent({ type: 'latency', value: Math.round(performance.now() - this.lastVoiceAt) });
          this.awaitingFirstAudio = false;
        }
        this.player.play(unb64(p.inlineData.data));
      }
    }
    if (sc?.interrupted) { this.player.stop(); this.onEvent({ type: 'interrupted' }); }
    if (sc?.turnComplete) this.onEvent({ type: 'turn_done' });
    if (m.toolCall?.functionCalls?.length) {
      const functionResponses = [];
      for (const fc of m.toolCall.functionCalls) {
        const response = await this.handleTool(fc.name, fc.args || {});
        this.onEvent({ type: 'tool', name: fc.name, args: fc.args, response });
        functionResponses.push({ id: fc.id, name: fc.name, response });
      }
      this.session.sendToolResponse({ functionResponses });
    }
  }

  async startMic() {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    this.mic = new AudioContext();
    await this.mic.audioWorklet.addModule(import.meta.env.BASE_URL + 'pcm-recorder.js');
    const src = this.mic.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.mic, 'pcm-recorder');
    // Cost guard: Live bills every second of audio sent, so only voiced audio goes up.
    // 8 chunks (~320 ms) of pre-roll, and ~1 s of trailing audio so Gemini's own VAD sees the pause.
    const preroll = []; let hang = 0;
    const send = (pcm) => this.session?.sendRealtimeInput({ audio: { data: b64(pcm), mimeType: 'audio/pcm;rate=16000' } });
    this.node.port.onmessage = ({ data }) => {
      const voiced = data.rms > 0.02;
      if (voiced && !this.player.speaking) { this.lastVoiceAt = performance.now(); this.awaitingFirstAudio = true; }
      this.onEvent({ type: 'level', value: data.rms });
      if (voiced) { while (preroll.length) send(preroll.shift()); hang = 25; send(data.pcm); this.sentMs = (this.sentMs || 0) + 40; }
      else if (hang > 0) { hang--; send(data.pcm); this.sentMs = (this.sentMs || 0) + 40; }
      else { preroll.push(data.pcm); if (preroll.length > 8) preroll.shift(); }
    };
    src.connect(this.node);
    this.onEvent({ type: 'mic', value: true });
  }

  stopMic() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.node?.disconnect(); this.mic?.close();
    this.stream = this.node = this.mic = null;
    this.session?.sendRealtimeInput({ audioStreamEnd: true });
    this.onEvent({ type: 'mic', value: false });
  }

  sendText(text) { this.lastVoiceAt = performance.now(); this.awaitingFirstAudio = true; this.session?.sendRealtimeInput({ text }); }

  close() { this.stopMic(); this.session?.close(); this.player?.close(); this.session = null; }
}
