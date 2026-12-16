// A short synthesised four-track demo, printed onto a fresh tape so there is
// something to play and mix before anything has been recorded.

import { Tape, TAPE_RATE, LEADER } from './core/tape.js';
import { printToTape } from './dsp/machine.js';

const BPM = 96, BEAT = 60 / BPM, BARS = 8, SR = TAPE_RATE;
const CHORDS = [[110, 130.81, 164.81], [87.31, 110, 130.81], [130.81, 164.81, 196], [98, 123.47, 146.83]];  // Am F C G
const TUNE = [440, 0, 523.25, 440, 392, 0, 329.63, 392, 349.23, 0, 440, 523.25, 392, 329.63, 0, 293.66,
  523.25, 0, 659.25, 523.25, 587.33, 523.25, 392, 0, 493.88, 0, 392, 293.66, 392, 440, 493.88, 0];

function rng(seed) { let s = seed; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1; }

export function demoParts() {
  const n = Math.round(BARS * 4 * BEAT * SR);
  const drums = new Float32Array(n), bass = new Float32Array(n), keys = new Float32Array(n), lead = new Float32Array(n);
  const noise = rng(7);
  const hit = (buf, at, len, fn) => { const s = Math.round(at * SR), e = Math.min(n, s + Math.round(len * SR)); for (let i = s; i < e; i++) buf[i] += fn((i - s) / SR); };

  for (let bar = 0; bar < BARS; bar++) {
    const t0 = bar * 4 * BEAT, chord = CHORDS[bar % 4];
    for (const b of [0, 2, 2.5]) hit(drums, t0 + b * BEAT, 0.25, t => 0.55 * Math.sin(2 * Math.PI * (45 * t + 9 * (1 - Math.exp(-t * 28)))) * Math.exp(-t * 14));
    for (const b of [1, 3]) hit(drums, t0 + b * BEAT, 0.18, t => (0.3 * noise() + 0.2 * Math.sin(2 * Math.PI * 185 * t)) * Math.exp(-t * 24));
    let prev = 0;
    for (let e = 0; e < 8; e++) hit(drums, t0 + e * BEAT / 2, 0.05, t => { const x = noise(); const y = x - prev; prev = x; return 0.09 * y * Math.exp(-t * 90); });
    for (let e = 0; e < 8; e++) {
      const f = chord[0] / (chord[0] > 120 ? 2 : 1) * (e === 6 ? 1.5 : 1);
      hit(bass, t0 + e * BEAT / 2, BEAT * 0.45, t => 0.4 * (Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(4 * Math.PI * f * t)) * Math.min(1, t * 200) * Math.exp(-t * 5));
    }
    hit(keys, t0, 4 * BEAT, t => {
      let s = 0;
      for (const f of chord) s += Math.sin(2 * Math.PI * f * 2 * t) + 0.2 * Math.sin(2 * Math.PI * f * 6 * t);
      return 0.09 * s * Math.min(1, t * 6) * Math.min(1, (4 * BEAT - t) * 5) * (1 + 0.15 * Math.sin(2 * Math.PI * 4.5 * t));
    });
    for (let e = 0; e < 8; e++) {
      const f = TUNE[(bar * 8 + e) % TUNE.length];
      if (bar >= 2 && f) hit(lead, t0 + e * BEAT / 2, BEAT * 0.9, t => 0.22 * (Math.sin(2 * Math.PI * f * t) + 0.4 * Math.sin(2 * Math.PI * f * 2 * t + 0.6)) * Math.min(1, t * 300) * Math.exp(-t * 4.5));
    }
  }
  // Bring every part down so the meters sit around 0 with peaks below +6.
  for (const part of [drums, bass, keys, lead]) for (let i = 0; i < n; i++) part[i] *= 0.5;
  return [drums, bass, keys, lead];
}

// Returns chunks ready for the engine and storage.
export function makeDemoTape(length) {
  const tape = new Tape(length);
  const start = LEADER + Math.round(0.5 * TAPE_RATE);
  demoParts().forEach((part, t) => printToTape(tape, t, start, part, true));
  return { chunks: tape.all(), start: LEADER };
}
