// Runs the Machine on the audio thread. All timing comes from the audio clock.
import { Machine } from '../dsp/machine.js';

class DeckProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.m = new Machine(sampleRate);
    this.blocks = 0;
    this.sinceFlush = 0;
    this.snapEvery = Math.max(1, Math.round(sampleRate / 128 / 30));
    this.flushEvery = Math.round(sampleRate / 128 * 1.5);
    this.scratch = new Float32Array(128);
    this.mono = new Float32Array(128);
    this.port.onmessage = e => this.onMessage(e.data);
  }

  onMessage(d) {
    const m = this.m;
    switch (d.type) {
      case 'params': m.setParams(d.p); break;
      case 'key': m.transport.key(d.k); break;
      case 'tape': m.loadTape(d.length, d.chunks, d.pos, d.zero); break;
      case 'file': m.setFile(d.data); break;
      case 'flush': this.flush(); this.port.postMessage({ type: 'flushed', id: d.id }); break;
      case 'getTape': this.port.postMessage({ type: 'tapeCopy', id: d.id, length: m.tape.length, chunks: m.tape.all() }); break;
      case 'cal': m.startCal(); break;
    }
  }

  flush() {
    const list = this.m.tape.takeDirty();
    this.sinceFlush = 0;
    if (list.length) this.port.postMessage({ type: 'dirty', list }, list.map(c => c.buf));
  }

  process(inputs, outputs) {
    const out = outputs[0], n = out[0].length, m = this.m;
    const input = inputs[0];
    let inp = null;
    if (input && input.length) {
      inp = input[0];
      if (input.length > 1) {
        if (this.mono.length < n) this.mono = new Float32Array(n);
        const a = input[0], b = input[1], mono = this.mono;
        for (let i = 0; i < n; i++) mono[i] = (a[i] + b[i]) * 0.5;
        inp = mono;
      }
    }
    if (this.scratch.length < n) this.scratch = new Float32Array(n);
    m.process(inp, out[0], out[1] || this.scratch, n);

    if (++this.blocks % this.snapEvery === 0) this.port.postMessage({ type: 'snap', s: m.snapshot() });
    if (m.tape.dirty.size) {
      this.sinceFlush++;
      if (!m.anyWriting || this.sinceFlush >= this.flushEvery) this.flush();
    }
    return true;
  }
}

registerProcessor('deck', DeckProcessor);
