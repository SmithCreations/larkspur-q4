// Main-thread side of the audio engine: owns the AudioContext, the worklet
// node and the microphone, and passes messages to and from the Machine.

const WORKLET_FILES = ['core/tape.js', 'core/transport.js', 'dsp/machine.js', 'worklets/deck-processor.js'];

async function loadWorklet(ctx) {
  const base = new URL('.', import.meta.url);
  try {
    await ctx.audioWorklet.addModule(new URL('worklets/deck-processor.js', base));
    return;
  } catch (first) {
    // Some browsers cannot follow imports inside a worklet. Join the modules into one file instead.
    const parts = await Promise.all(WORKLET_FILES.map(f => fetch(new URL(f, base)).then(r => {
      if (!r.ok) throw first;
      return r.text();
    })));
    const code = parts.join('\n').replace(/^import .*$/gm, '').replace(/^export /gm, '');
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
  }
}

export class Engine {
  constructor() {
    this.ctx = null;
    this.node = null;
    this.mic = null;
    this.snap = null;
    this.ready = false;
    this.handlers = {};
    this.waiting = new Map();
    this.nextId = 1;
  }
  on(name, fn) { this.handlers[name] = fn; }
  emit(name, a) { if (this.handlers[name]) this.handlers[name](a); }

  // Must be called directly from a tap or click: the context is created and resumed before anything is awaited.
  powerOn() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC || !window.AudioWorkletNode) return Promise.reject(new Error('unsupported'));
      this.ctx = new AC({ latencyHint: 'interactive' });
    }
    const resumed = this.ctx.resume();
    this.setSession(this.mic ? 'play-and-record' : 'playback');
    return this._boot(resumed);
  }

  async _boot(resumed) {
    await resumed;
    if (this.node) return;
    await loadWorklet(this.ctx);
    this.node = new AudioWorkletNode(this.ctx, 'deck', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
    this.node.port.onmessage = e => this._message(e.data);
    this.node.onprocessorerror = () => this.emit('error', 'The audio engine stopped unexpectedly. Reload the page to restart it.');
    this.node.connect(this.ctx.destination);
    this.ctx.onstatechange = () => this.emit('state', this.ctx.state);
    this.ready = true;
  }

  powerOff() { if (this.ctx) return this.ctx.suspend(); }

  // On iPhone this keeps playback audible with the ring/silent switch on, and stops the mic forcing the earpiece.
  setSession(type) {
    try { if (navigator.audioSession) navigator.audioSession.type = type; } catch { /* not supported */ }
  }

  _message(d) {
    if (d.type === 'snap') { this.snap = d.s; if (d.s.ev.length) this.emit('events', d.s.ev); }
    else if (d.type === 'dirty') this.emit('dirty', d.list);
    else if (d.id && this.waiting.has(d.id)) { this.waiting.get(d.id)(d); this.waiting.delete(d.id); }
  }
  post(msg, transfer) { if (this.node) this.node.port.postMessage(msg, transfer || []); }
  ask(msg) {
    return new Promise(resolve => {
      const id = this.nextId++;
      this.waiting.set(id, resolve);
      this.post({ ...msg, id });
    });
  }

  setParams(p) { this.post({ type: 'params', p }); }
  key(k) { this.post({ type: 'key', k }); }
  loadTape(length, chunks, pos, zero) { this.post({ type: 'tape', length, chunks, pos, zero }, chunks.map(c => c.buf)); }
  setFile(data) { this.post({ type: 'file', data }, data ? [data.buffer] : []); }
  flush() { return this.ask({ type: 'flush' }); }
  getTape() { return this.ask({ type: 'getTape' }); }
  calibrate() { this.post({ type: 'cal' }); }

  async plugMic(deviceId) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      const e = new Error('insecure'); e.name = 'InsecureContext'; throw e;
    }
    this.unplugMic();
    this.setSession('play-and-record');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false, noiseSuppression: false, autoGainControl: false,
          deviceId: deviceId ? { exact: deviceId } : undefined,
        },
      });
    } catch (e) { this.setSession('playback'); throw e; }
    const track = stream.getAudioTracks()[0];
    const source = this.ctx.createMediaStreamSource(stream);
    source.connect(this.node);
    track.onended = () => { if (this.mic && this.mic.track === track) { this.unplugMic(); this.emit('micLost'); } };
    const settings = track.getSettings ? track.getSettings() : {};
    this.mic = { stream, track, source, label: track.label || 'Microphone', deviceId: settings.deviceId || '', latency: settings.latency || 0 };
    return this.mic;
  }

  unplugMic() {
    if (!this.mic) return;
    try { this.mic.source.disconnect(); } catch { /* already gone */ }
    this.mic.track.onended = null;
    this.mic.stream.getTracks().forEach(t => t.stop());
    this.mic = null;
    this.setSession('playback');
  }

  async microphones() {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      return list.filter(d => d.kind === 'audioinput' && d.deviceId);
    } catch { return []; }
  }

  // Best estimate of the delay between the tape playing and a performance arriving back at the tape.
  estimateLatency() {
    if (!this.ctx) return 0;
    const out = (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0);
    const inn = this.mic && this.mic.latency ? this.mic.latency : 0.01;
    return out + inn;
  }
}
