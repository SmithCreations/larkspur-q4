// Getting audio in and out: mixdown to WAV, whole-cassette files, and importing an audio file as a line source.

import { Machine } from './dsp/machine.js';
import { Tape, TAPE_RATE, speedFactor, CHUNK } from './core/tape.js';

const pause = () => new Promise(r => setTimeout(r, 0));

export function encodeWav(left, right, sr) {
  const n = left.length, buf = new ArrayBuffer(44 + n * 4), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 4, true);
  const out = new Int16Array(buf, 44);
  for (let i = 0; i < n; i++) {
    const l = left[i], r = right[i];
    out[i * 2] = (l > 1 ? 1 : l < -1 ? -1 : l) * 32767;
    out[i * 2 + 1] = (r > 1 ? 1 : r < -1 ? -1 : r) * 32767;
  }
  return new Blob([buf], { type: 'audio/wav' });
}

// Play the tape through a second copy of the machine with the current mixer
// settings and capture the line outputs. Returns null if the tape is blank.
export async function renderMixdown(tapeCopy, params, sr, onProgress) {
  const m = new Machine(sr, tapeCopy.length);
  m.tape = new Tape(tapeCopy.length);
  m.tape.load(tapeCopy.chunks);
  const ext = m.tape.extent();
  if (!ext) return null;
  const p = JSON.parse(JSON.stringify(params));
  p.power = true; p.micCh = -1; p.fileCh = -1; p.recFn = [1, 1, 1, 1]; p.latency = 0; p.clickOn = false;
  m.speed = p.speed;
  m.setParams(p);
  const rate = TAPE_RATE * speedFactor(p.speed);
  const start = Math.max(0, ext[0] - rate * 0.3), end = Math.min(m.tape.length - 1, ext[1] + rate * 0.5);
  m.transport.pos = start;
  m.transport.key('play');
  const N = 4096, parts = [];
  const oL = new Float32Array(N), oR = new Float32Array(N);
  let total = 0, blocks = 0;
  while (m.transport.mode === 'play' && m.transport.pos < end) {
    const l = new Float32Array(N), r = new Float32Array(N);
    m.process(null, oL, oR, N, l, r);
    parts.push([l, r]);
    total += N;
    if (++blocks % 40 === 0) {
      if (onProgress) onProgress((m.transport.pos - start) / (end - start));
      await pause();
    }
  }
  const left = new Float32Array(total), right = new Float32Array(total);
  parts.forEach(([l, r], i) => { left.set(l, i * N); right.set(r, i * N); });
  let peak = 0;
  for (let i = 0; i < total; i++) { const a = Math.abs(left[i]), b = Math.abs(right[i]); if (a > peak) peak = a; if (b > peak) peak = b; }
  return { blob: encodeWav(left, right, sr), seconds: total / sr, peak };
}

// ---- whole-cassette files: magic, header length, JSON header, then raw chunks in header order
const MAGIC = 'LQ4TAPE1';

export function packCassette(tapeCopy, meta) {
  const header = { ...meta, length: tapeCopy.length, chunks: tapeCopy.chunks.map(c => [c.t, c.i]) };
  const hb = new TextEncoder().encode(JSON.stringify(header));
  const len = new Uint32Array([hb.length]);
  return new Blob([MAGIC, len, hb, ...tapeCopy.chunks.map(c => c.buf)], { type: 'application/octet-stream' });
}

export async function unpackCassette(file) {
  const buf = await file.arrayBuffer();
  const magic = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(8, buf.byteLength)));
  if (magic !== MAGIC) throw new Error('That file is not a cassette saved from this app.');
  const hl = new DataView(buf).getUint32(8, true);
  let header;
  try { header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 12, hl))); }
  catch { throw new Error('The cassette file is damaged and cannot be read.'); }
  const bytes = CHUNK * 2;
  let off = 12 + hl;
  if (!Array.isArray(header.chunks) || off + header.chunks.length * bytes > buf.byteLength)
    throw new Error('The cassette file is incomplete. It may not have finished saving.');
  const chunks = header.chunks.map(([t, i]) => { const c = { t, i, buf: buf.slice(off, off + bytes) }; off += bytes; return c; });
  return { header, chunks };
}

// Decode an audio file to mono at the engine's sample rate.
export async function decodeToMono(file, ctx, maxSeconds) {
  let audio;
  try { audio = await ctx.decodeAudioData(await file.arrayBuffer()); }
  catch { throw new Error('This file could not be read as audio. Try WAV, MP3 or M4A.'); }
  const full = audio.length, n = Math.min(full, Math.floor(maxSeconds * audio.sampleRate));
  const out = new Float32Array(n);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const d = audio.getChannelData(c);
    for (let i = 0; i < n; i++) out[i] += d[i] / audio.numberOfChannels;
  }
  let peak = 0;
  for (let i = 0; i < n; i += 7) { const a = Math.abs(out[i]); if (a > peak) peak = a; }
  return { data: out, seconds: n / audio.sampleRate, trimmed: n < full, silent: peak < 1e-4 };
}

// Hand a file to the person: the share sheet on phones, a download elsewhere.
export async function saveBlob(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  const touch = matchMedia('(pointer: coarse)').matches;
  if (touch && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return 'shared'; }
    catch (e) { if (e.name === 'AbortError') return 'cancelled'; }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return 'downloaded';
}
