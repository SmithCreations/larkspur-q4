// The whole machine as one sample-by-sample model: four input channels, the
// stereo buss, the monitor section, and the four-track tape deck. It runs
// inside the audio worklet for live use and on the main thread for mixdown
// export and tests, so what you export is produced by the same code you heard.

import { TAPE_RATE, LEADER, Tape, speedFactor, pitchFactor, counterAt } from '../core/tape.js';
import { Transport } from '../core/transport.js';

export const IN_MIC = 0, IN_OFF = 1, IN_TAPE = 2;          // channel INPUT switch
export const FN_DIRECT = 0, FN_SAFE = 1, FN_BUSS = 2;      // RECORD FUNCTION switch
export const NR_ON = 0, NR_SYNC = 1, NR_OFF = 2;           // noise reduction switch
export const VU0 = 0.25;                                   // signal level shown as 0 on the meters

const NR_REF = 0.1, ENV_MIN = 3e-4;
const DRIVE = [1.2, 1.7, 2.4];           // tape saturation by condition: new, used, worn
const HISS = [4.5e-4, 8e-4, 1.6e-3];
const WOW = [7e-4, 1.8e-3, 4.5e-3];
const BRIGHT = [1, 0.8, 0.55];

export function defaultParams() {
  return {
    power: false,
    ch: [0, 1, 2, 3].map(() => ({ trim: 0.3, input: IN_OFF, hi: 0, mid: 0, midF: 0.5, lo: 0, fx1: 0, fx2: 0.7, pan: 0, fader: 0 })),
    ret: { level: 0, assign: 1 },
    lineOut: 0, effCue: 2, monLevel: 0.6, cueSw: 1, master: 7.5,
    recFn: [FN_SAFE, FN_SAFE, FN_SAFE, FN_SAFE],
    speed: 'high', pitch: 0, nr: NR_ON, condition: 0, dirt: 0,
    micCh: -1, fileCh: -1, latency: 0, windSeconds: 20,
    clickOn: false, bpm: 96, clickLevel: 0.6, clickBeats: 4,
  };
}

// The metronome is locked to the tape, not to the clock: beat 1 sits where the
// leader ends, so the click falls on the same spots of tape on every pass and
// follows the pitch control. Returns the beat length in tape samples.
export function beatLength(bpm, speed) {
  return TAPE_RATE * speedFactor(speed) * 60 / Math.max(20, Math.min(300, bpm || 96));
}

export function faderGain(x) { return x <= 0 ? 0 : Math.pow(x / 7.5, 2.5); }
export function midFreq(x) { return 250 * Math.pow(20, x); }

// RBJ biquad coefficients, returned as [b0, b1, b2, a1, a2].
function norm(b0, b1, b2, a0, a1, a2) { return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0]; }
export function lowShelf(f, dB, sr) {
  const A = Math.pow(10, dB / 40), w = 2 * Math.PI * f / sr, c = Math.cos(w), al = Math.sin(w) / 2 * Math.SQRT2, r = 2 * Math.sqrt(A) * al;
  return norm(A * ((A + 1) - (A - 1) * c + r), 2 * A * ((A - 1) - (A + 1) * c), A * ((A + 1) - (A - 1) * c - r),
    (A + 1) + (A - 1) * c + r, -2 * ((A - 1) + (A + 1) * c), (A + 1) + (A - 1) * c - r);
}
export function highShelf(f, dB, sr) {
  const A = Math.pow(10, dB / 40), w = 2 * Math.PI * Math.min(f, sr * 0.45) / sr, c = Math.cos(w), al = Math.sin(w) / 2 * Math.SQRT2, r = 2 * Math.sqrt(A) * al;
  return norm(A * ((A + 1) + (A - 1) * c + r), -2 * A * ((A - 1) + (A + 1) * c), A * ((A + 1) + (A - 1) * c - r),
    (A + 1) - (A - 1) * c + r, 2 * ((A - 1) - (A + 1) * c), (A + 1) - (A - 1) * c - r);
}
export function peaking(f, dB, q, sr) {
  const A = Math.pow(10, dB / 40), w = 2 * Math.PI * f / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q);
  return norm(1 + al * A, -2 * c, 1 - al * A, 1 + al / A, -2 * c, 1 - al / A);
}
export function lowpass(f, sr) {
  const w = 2 * Math.PI * Math.min(f, sr * 0.45) / sr, c = Math.cos(w), al = Math.sin(w) / (2 * Math.SQRT1_2);
  return norm((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al);
}

// Print audio straight onto a tape track, as the record electronics would
// (compander encode, then saturation). `samples` is at TAPE_RATE.
export function printToTape(tape, t, start, samples, nr) {
  const kA = 1 - Math.exp(-1 / (0.002 * TAPE_RATE)), kR = 1 - Math.exp(-1 / (0.03 * TAPE_RATE));
  let e2 = NR_REF * NR_REF;
  for (let i = 0; i < samples.length; i++) {
    let x = samples[i];
    if (nr) {
      const q = x * x;
      e2 += (q - e2) * (q > e2 ? kA : kR);
      x *= Math.sqrt(NR_REF / Math.max(Math.sqrt(e2), ENV_MIN));
    }
    x = Math.tanh(x * DRIVE[0]) / DRIVE[0];
    tape.set(t, start + i, Math.round(x * 32767));
  }
}

const EQ = 0, RECLP = 12, PLAYLP = 16;   // filter slots

export class Machine {
  constructor(sr, length) {
    this.sr = sr;
    this.tape = new Tape(length || 900 * TAPE_RATE);
    this.transport = new Transport(this.tape.length);
    this.speed = 'high';
    this.v = 0;                 // tape samples moved per output sample
    this.pitch = 1;
    this.coast = false;
    this.co = new Float64Array(20 * 5);
    this.z = new Float64Array(20 * 2);
    const f4 = () => new Float64Array(4);
    this.pre = f4(); this.preT = f4(); this.fd = f4(); this.fdT = f4();
    this.pl = f4(); this.plT = f4(); this.pr = f4(); this.prT = f4();
    this.s1 = f4(); this.s2 = f4();
    this.master = 0; this.masterT = 0; this.mon = 0; this.monT = 0;
    this.wg = f4(); this.wAcc = f4(); this.wCnt = f4();
    this.wIdx = new Int32Array(4).fill(-1);
    this.encE = f4().fill(NR_REF * NR_REF); this.decE = f4().fill(NR_REF * NR_REF);
    this.tout = f4(); this.direct = f4(); this.src = f4();
    this.inSel = new Int8Array(4); this.fn = new Int8Array(4); this.nrOn = new Int8Array(4);
    this.dl = [0, 1, 2, 3].map(() => new Float32Array(65536));
    this.dw = 0;
    this.mt = new Float32Array(4); this.mm = new Float32Array(2);
    this.file = null; this.fileIdx = 0; this.rolling = false;
    this.wf = 1; this.wph = 0; this.wr = 0; this.drop = 1; this.dropT = 1; this.dropN = 0;
    this.events = [];
    this.cal = null;
    this.anyWriting = false;
    this.micPk = 0;             // raw input peak since the last snapshot
    this.beat = -1; this.ckN = -1; this.ckW = 0; this.ckA = 0;   // metronome: last beat seen, click sample counter, pitch, loudness
    this.kG =1 - Math.exp(-1 / (0.01 * sr));
    this.kPlay = 1 - Math.exp(-1 / (0.04 * sr));
    this.kStop = 1 - Math.exp(-1 / (0.03 * sr));
    this.kWind = 1 - Math.exp(-1 / (0.3 * sr));
    this.kPitch = 1 - Math.exp(-1 / (0.08 * sr));
    this.kA = 1 - Math.exp(-1 / (0.002 * sr));
    this.kR = 1 - Math.exp(-1 / (0.03 * sr));
    this.fadeStep = 1 / (0.006 * sr);
    this.setParams(defaultParams());
  }

  setParams(p) {
    this.p = p;
    const sr = this.sr;
    for (let c = 0; c < 4; c++) {
      const ch = p.ch[c];
      this.preT[c] = Math.pow(10, ch.trim * 2);                 // LINE = unity, MIC = +40 dB
      this.fdT[c] = faderGain(ch.fader);
      const a = (ch.pan + 1) * Math.PI / 4;
      this.plT[c] = Math.cos(a); this.prT[c] = Math.sin(a);
      this.s1[c] = ch.fx1 * ch.fx1 * 2;
      this.s2[c] = ch.fx2 * ch.fx2 * 2;
      this.inSel[c] = ch.input;
      this.fn[c] = p.recFn[c];
      this.nrOn[c] = p.nr === NR_ON || (p.nr === NR_SYNC && c < 3) ? 1 : 0;
      this.co.set(highShelf(10000, ch.hi * 10, sr), (EQ + c * 3) * 5);
      this.co.set(peaking(midFreq(ch.midF), ch.mid * 12, 0.9, sr), (EQ + c * 3 + 1) * 5);
      this.co.set(lowShelf(100, ch.lo * 10, sr), (EQ + c * 3 + 2) * 5);
      this.transport.armed[c] = p.recFn[c] !== FN_SAFE;
    }
    this.masterT = faderGain(p.master);
    this.monT = p.monLevel * p.monLevel * 2;
    this.pitchT = pitchFactor(p.pitch);
    this.latSamples = Math.max(0, Math.min(60000, Math.round(p.latency * sr)));
    // The speed switch only takes effect while the tape is at rest.
    if (this.v === 0 && this.transport.mode === 'stop') this.speed = p.speed;
    this._tapeCoefs();
  }

  _tapeCoefs() {
    const p = this.p, sf = speedFactor(this.speed), sr = this.sr;
    const play = lowpass(15000 * sf * BRIGHT[p.condition] * (1 - 0.75 * p.dirt), sr);
    const rec = lowpass(14400 * sf, sr);
    for (let t = 0; t < 4; t++) { this.co.set(rec, (RECLP + t) * 5); this.co.set(play, (PLAYLP + t) * 5); }
    this.hiss = HISS[p.condition] * (sf < 1 ? 1.4 : 1);
    this.drive = DRIVE[p.condition];
    this.wowDepth = WOW[p.condition];
    this.transport.sf = sf;
  }

  loadTape(length, chunks, pos, zero) {
    this.tape = new Tape(length);
    this.tape.load(chunks || []);
    const T = this.transport = new Transport(length);
    T.pos = Math.max(0, Math.min(length, pos || 0));
    T.zero = zero || 0;
    this.v = 0;
    this.wIdx.fill(-1); this.wg.fill(0);
    this.setParams(this.p);
  }

  setFile(data) { this.file = data || null; this.fileIdx = 0; }
  startCal() { this.transport.key('stop'); this.cal = { n: 0, period: Math.round(this.sr * 0.4), peak: 0, peakAt: 0, round: 0, hits: [] }; }

  bq(i, x) {
    const c = this.co, z = this.z, o = i * 5, s = i * 2;
    const y = c[o] * x + z[s];
    z[s] = c[o + 1] * x - c[o + 3] * y + z[s + 1] + 1e-20;
    z[s + 1] = c[o + 2] * x - c[o + 4] * y;
    return y;
  }

  _commit(t, idx, val, g) {
    const tape = this.tape;
    if (idx < LEADER || idx >= tape.length) return;
    const old = tape.get(t, idx);
    tape.set(t, idx, Math.round(old + (val * 32767 - old) * g));
  }

  // Latency check: play clicks through the output and time their arrival at the input.
  _calibrate(inp, outL, outR, n) {
    const c = this.cal;
    for (let i = 0; i < n; i++) {
      const ph = c.n++ % c.period;
      outL[i] = outR[i] = ph < 48 ? Math.sin(ph * 0.6) * 0.8 * (1 - ph / 48) : 0;
      const x = inp ? Math.abs(inp[i]) : 0;
      if (x > c.peak) { c.peak = x; c.peakAt = ph; }
      if (ph === c.period - 1) {
        if (c.peak > 0.02 && c.round > 0) c.hits.push(c.peakAt);
        c.peak = 0;
        if (++c.round >= 6) {
          c.hits.sort((a, b) => a - b);
          this.events.push(c.hits.length >= 3 ? 'cal:' + (c.hits[c.hits.length >> 1] / this.sr) : 'cal:fail');
          this.cal = null;
          outL.fill(0, i + 1, n); outR.fill(0, i + 1, n);
          return;
        }
      }
    }
  }

  // inp: mono input block or null. outL/outR: what the headphones hear.
  // lineL/lineR (optional): the stereo mix at the line outputs, for mixdown.
  process(inp, outL, outR, n, lineL, lineR) {
    const P = this.p, T = this.transport, tape = this.tape, sr = this.sr;
    if (!P.power) { outL.fill(0, 0, n); outR.fill(0, 0, n); return; }
    if (this.cal) { this._calibrate(inp, outL, outR, n); return; }
    if (this.speed !== P.speed && this.v === 0 && T.mode === 'stop') { this.speed = P.speed; this._tapeCoefs(); }

    const sf = T.sf, len = tape.length;
    const base = TAPE_RATE * sf / sr, windV = len / (P.windSeconds * sr);
    const { pre, preT, fd, fdT, pl, plT, pr, prT, s1, s2, wg, wAcc, wCnt, wIdx, encE, decE, tout, direct, src, inSel, fn, nrOn, dl, mt, mm } = this;
    const kG = this.kG, kA = this.kA, kR = this.kR, hiss = this.hiss, drive = this.drive, invDrive = 1 / drive;
    const cueSw = P.cueSw, lineOut = P.lineOut, effCue = P.effCue, micCh = P.micCh, fileCh = P.fileCh;
    const D = this.latSamples, latTape = D * base * this.pitchT;
    const file = this.file, armed = T.armed;
    let pos = T.pos, v = this.v, pitch = this.pitch, master = this.master, mon = this.mon, dw = this.dw;
    let lim = T.limits(), fLim = lim[0], bLim = lim[1];
    let wAny = this.anyWriting;
    const clickOn = P.clickOn, beatT = beatLength(P.bpm, this.speed), bar = P.clickBeats | 0;
    const ckGain = P.clickLevel * P.clickLevel * 0.9, ckLen = Math.round(sr * 0.06), ckDecay = 1 / (0.011 * sr);

    for (let i = 0; i < n; i++) {
      // ---- transport and tape motion
      const mode = T.mode;
      let vt = 0, k = this.kStop;
      if (mode === 'play' || mode === 'rec') {
        pitch += (this.pitchT - pitch) * this.kPitch;
        vt = base * pitch * this.wf; k = this.kPlay; this.coast = true;
      } else if (mode === 'ff') { vt = windV; k = this.kWind; this.coast = false; }
      else if (mode === 'rew') { vt = -windV; k = this.kWind; this.coast = false; }
      else if (mode === 'locate') { vt = T.locTarget >= pos ? windV : -windV; k = this.kWind; this.coast = false; }
      v += (vt - v) * k;
      if (vt === 0 && v < 1e-3 && v > -1e-3) v = 0;

      if ((i & 15) === 0) {
        this.wph += 16 / sr;
        this.wr += (Math.random() - 0.5 - this.wr) * 0.02;
        this.wf = 1 + this.wowDepth * (0.6 * Math.sin(this.wph * 4.4) + 0.4 * Math.sin(this.wph * 45.9) + this.wr);
        if (this.dropN > 0) { if (--this.dropN === 0) this.dropT = 1; }
        else if (Math.random() < P.dirt * 0.003 + (P.condition === 2 ? 0.0006 : 0)) { this.dropT = 0.25; this.dropN = 40 + (Math.random() * 200 | 0); }
        this.drop += (this.dropT - this.drop) * 0.2;
      }

      if (v !== 0) {
        pos += v;
        if ((v > 0 && pos >= fLim) || (v < 0 && pos <= bLim)) {
          const was = T.mode;
          T.pos = pos; T.reached(); pos = T.pos;
          lim = T.limits(); fLim = lim[0]; bLim = lim[1];
          if (was === 'locate' || T.mode === 'stop' || pos >= len || pos <= 0) v = 0;
        }
      }

      const rollingNow = mode === 'play' || mode === 'rec';
      if (rollingNow && !this.rolling) this.fileIdx = 0;
      this.rolling = rollingNow;
      const audible = this.coast && v > 0;
      const recOn = mode === 'rec' && v > 0;

      // ---- tape playback
      const ip = Math.floor(pos), fr = pos - ip;
      for (let t = 0; t < 4; t++) {
        let s = 0;
        if (audible && wg[t] === 0) {
          if (ip >= LEADER && ip < len - 1) {
            const a = tape.get(t, ip), b = tape.get(t, ip + 1);
            s = (a + (b - a) * fr) * (1 / 32768) + hiss * (Math.random() * 2 - 1);
            s *= this.drop;
          }
          s = this.bq(PLAYLP + t, s);
          if (nrOn[t]) {
            const q = s * s;
            decE[t] += (q - decE[t]) * (q > decE[t] ? kA : kR);
            const env = Math.sqrt(decE[t]);
            s *= (env < 0.003 ? 0.003 : env > 0.4 ? 0.4 : env) / NR_REF;
          }
        }
        tout[t] = s;
      }

      // ---- input channels and the stereo buss
      const m = inp ? inp[i] : 0;
      const am = m < 0 ? -m : m;
      if (am > this.micPk) this.micPk = am;
      let fs = 0;
      if (file && rollingNow && this.fileIdx < file.length) fs = file[this.fileIdx++];
      let bL = 0, bR = 0, f1 = 0, f2 = 0;
      master += (this.masterT - master) * kG;
      mon += (this.monT - mon) * kG;
      dw = (dw + 1) & 65535;
      for (let c = 0; c < 4; c++) {
        const sel = inSel[c];
        // Signals that come from inside the machine are delayed to line up with the (late) microphone while recording.
        const internal = sel === IN_TAPE ? tout[c] : sel === IN_MIC && fileCh === c ? fs : 0;
        dl[c][dw] = internal;
        const intl = wAny && D > 0 ? dl[c][(dw - D) & 65535] : internal;
        pre[c] += (preT[c] - pre[c]) * kG;
        fd[c] += (fdT[c] - fd[c]) * kG;
        pl[c] += (plT[c] - pl[c]) * kG;
        pr[c] += (prT[c] - pr[c]) * kG;
        let x = 0;
        if (sel === IN_TAPE) x = intl;
        else if (sel === IN_MIC) x = Math.tanh(((micCh === c ? m : 0) + intl) * pre[c]);
        if (sel !== IN_OFF) {
          x = this.bq(EQ + c * 3, x);
          x = this.bq(EQ + c * 3 + 1, x);
          x = this.bq(EQ + c * 3 + 2, x);
        }
        const f = x * fd[c];
        direct[c] = f;
        bL += f * pl[c]; bR += f * pr[c];
        f1 += f * s1[c];
        if (cueSw === 0) f2 += f * s2[c];
      }
      const oL = bL * master, oR = bR * master;

      // ---- record sources, cue mix and monitor
      let cue = 0;
      for (let t = 0; t < 4; t++) {
        const x = fn[t] === FN_DIRECT ? direct[t] : (t & 1) ? oR : oL;
        src[t] = x;
        const live = wg[t] > 0 || (armed[t] && (!audible || T.rehearsing));
        if (cueSw === 1) cue += (live ? x : tout[t]) * s2[t];
        const lvl = armed[t] ? (x < 0 ? -x : x) : (tout[t] < 0 ? -tout[t] : tout[t]);
        if (lvl > mt[t]) mt[t] = lvl;
      }
      let mL = 0, mR = 0;
      if (lineOut === 0) { mL = oL; mR = oR; } else if (lineOut === 1) { mL = mR = (oL + oR) * 0.5; }
      const ec = effCue === 0 ? f1 : effCue === 1 ? (cueSw === 1 ? cue : f2) : 0;
      mL += ec; mR += ec;
      const aL = mL < 0 ? -mL : mL, aR = mR < 0 ? -mR : mR;
      if (aL > mm[0]) mm[0] = aL;
      if (aR > mm[1]) mm[1] = aR;
      outL[i] = mL * mon; outR[i] = mR * mon;
      if (lineL) { lineL[i] = oL; lineR[i] = oR; }

      // ---- metronome: headphones only, never recorded and never in the mixdown
      if (rollingNow && audible && pos >= LEADER) {
        const rel = pos - LEADER, b = Math.floor(rel / beatT);
        if (b !== this.beat) {
          // Only sound a beat we actually rolled across, not one we landed in the middle of.
          if (clickOn && rel - b * beatT < beatT * 0.02) {
            const accent = bar > 1 && b % bar === 0;
            this.ckN = 0; this.ckW = 2 * Math.PI * (accent ? 1760 : 1175) / sr; this.ckA = accent ? 1 : 0.7;
          }
          this.beat = b;
        }
      } else if (!rollingNow) this.beat = -1;
      if (this.ckN >= 0) {
        const c = Math.sin(this.ckN * this.ckW) * Math.exp(-this.ckN * ckDecay) * this.ckA * ckGain;
        outL[i] += c; outR[i] += c;
        if (++this.ckN >= ckLen) this.ckN = -1;
      }

      // ---- record onto tape
      wAny = false;
      const wp = pos - latTape, idx = Math.floor(wp);
      for (let t = 0; t < 4; t++) {
        const want = recOn && fn[t] !== FN_SAFE;
        if (!want && wg[t] === 0) {
          if (wIdx[t] !== -1) { wIdx[t] = -1; wCnt[t] = 0; }
          continue;
        }
        wAny = true;
        let g = wg[t] + (want ? this.fadeStep : -this.fadeStep);
        g = g > 1 ? 1 : g < 0 ? 0 : g;
        let x = src[t];
        if (nrOn[t]) {
          const q = x * x;
          encE[t] += (q - encE[t]) * (q > encE[t] ? kA : kR);
          const env = Math.sqrt(encE[t]);
          x *= Math.sqrt(NR_REF / (env < ENV_MIN ? ENV_MIN : env));
        }
        x = Math.tanh(x * drive) * invDrive;
        x = this.bq(RECLP + t, x);
        if (idx !== wIdx[t]) {
          if (wCnt[t] > 0) this._commit(t, wIdx[t], wAcc[t] / wCnt[t], wg[t]);
          wIdx[t] = idx; wAcc[t] = 0; wCnt[t] = 0;
        }
        wAcc[t] += x; wCnt[t]++;
        wg[t] = g;
      }
    }

    T.pos = pos; this.v = v; this.pitch = pitch; this.master = master; this.mon = mon; this.dw = dw;
    this.anyWriting = wAny;
  }

  snapshot() {
    const T = this.transport;
    const s = {
      pos: T.pos, zero: T.zero, len: this.tape.length, vel: this.v * this.sr, mode: T.mode,
      counter: counterAt(T.pos, T.zero),
      memo: T.memo.map(m => (m === null ? null : counterAt(m, T.zero))),
      ind: T.indicators(), mt: Array.from(this.mt), mm: Array.from(this.mm),
      speed: this.speed, writing: this.anyWriting, beat: this.beat, mic: this.micPk, ev: this.events.concat(T.events),
    };
    this.mt.fill(0); this.mm.fill(0); this.micPk = 0;
    this.events.length = 0; T.events.length = 0;
    return s;
  }
}
