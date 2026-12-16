// Tape geometry and storage. Everything here is measured in tape samples:
// a fixed number of samples per centimetre of tape, so the same stretch of
// tape holds the same data whatever speed it was recorded at.

export const TAPE_RATE = 32000;          // tape samples that pass the head per second at High speed
export const CHUNK_BITS = 16;
export const CHUNK = 1 << CHUNK_BITS;    // samples per stored chunk
export const COUNT_UNIT = 16000;         // tape samples per counter digit
export const LEADER = 5 * TAPE_RATE;     // clear leader at the head of the tape: nothing records here
export const CASSETTES = { C46: 690, C60: 900, C90: 1350 }; // four-track running time in seconds at High speed

export function tapeLength(type) { return (CASSETTES[type] || CASSETTES.C60) * TAPE_RATE; }
export function speedFactor(speed) { return speed === 'normal' ? 0.5 : 1; }
export function pitchFactor(p) { return 1 + 0.12 * Math.max(-1, Math.min(1, p)); }
export function counterAt(pos, zero) { return Math.floor((pos - zero) / COUNT_UNIT + 1e-9); }
export function formatCounter(n) {
  return n >= 0 ? String(n % 10000).padStart(4, '0') : '-' + String((-n) % 1000).padStart(3, '0');
}
export function runningSeconds(length, speed) { return length / (TAPE_RATE * speedFactor(speed)); }
// How far the tape travels during a delay of `seconds`.
export function latencyTape(seconds, speed, pitch) { return seconds * TAPE_RATE * speedFactor(speed) * pitchFactor(pitch); }

export class Tape {
  constructor(length) {
    this.length = length;
    this.tracks = [[], [], [], []];      // sparse arrays of Int16Array chunks; a missing chunk is blank tape
    this.dirty = new Set();
    this._last = [-1, -1, -1, -1];
  }
  get(t, i) {
    if (i < 0) return 0;
    const c = this.tracks[t][i >> CHUNK_BITS];
    return c ? c[i & (CHUNK - 1)] : 0;
  }
  set(t, i, v) {
    if (i < LEADER || i >= this.length) return;
    const ci = i >> CHUNK_BITS;
    let c = this.tracks[t][ci];
    if (!c) c = this.tracks[t][ci] = new Int16Array(CHUNK);
    c[i & (CHUNK - 1)] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
    if (ci !== this._last[t]) { this._last[t] = ci; this.dirty.add(t * 65536 + ci); }
  }
  put(t, ci, int16) { this.tracks[t][ci] = int16; }
  takeDirty() {
    const out = [];
    for (const key of this.dirty) {
      const t = key >> 16, i = key & 65535, c = this.tracks[t][i];
      if (c) out.push({ t, i, buf: c.slice().buffer });
    }
    this.dirty.clear();
    this._last.fill(-1);
    return out;
  }
  all() {
    const out = [];
    this.tracks.forEach((tr, t) => tr.forEach((c, i) => { if (c) out.push({ t, i, buf: c.slice().buffer }); }));
    return out;
  }
  load(chunks) {
    this.tracks = [[], [], [], []];
    this.dirty.clear();
    for (const c of chunks) this.tracks[c.t][c.i] = new Int16Array(c.buf);
  }
  // First and last tape position that holds a chunk, or null for a blank tape.
  extent() {
    let lo = Infinity, hi = -1;
    for (const tr of this.tracks) tr.forEach((c, i) => { if (c) { if (i < lo) lo = i; if (i > hi) hi = i; } });
    return hi < 0 ? null : [Math.max(LEADER, lo * CHUNK), Math.min(this.length, (hi + 1) * CHUNK)];
  }
}
