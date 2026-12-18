// Logic tests. Open tests/index.html through the local server; results print on the page.

import { TAPE_RATE, COUNT_UNIT, LEADER, CHUNK, Tape, tapeLength, runningSeconds, counterAt, formatCounter, pitchFactor, latencyTape } from '../js/core/tape.js';
import { Transport, GAP } from '../js/core/transport.js';
import { Machine, defaultParams, IN_MIC, IN_TAPE, FN_DIRECT, FN_SAFE, FN_BUSS, NR_OFF } from '../js/dsp/machine.js';
import { packCassette, unpackCassette, encodeWav, renderMixdown } from '../js/io.js';
import { makeDemoTape } from '../js/demo.js';

const out = document.getElementById('out');
let passed = 0, failed = 0;
const pending = [];
function test(name, fn) { pending.push([name, fn]); }
function ok(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg || 'expected equal'}: got ${JSON.stringify(a)}, wanted ${JSON.stringify(b)}`); }
function near(a, b, tol, msg) { if (!(Math.abs(a - b) <= tol)) throw new Error(`${msg || 'expected near'}: got ${a}, wanted ${b} ± ${tol}`); }

// ---- a stand-in for the tape drive: moves the transport the way the engine does
const LEN = tapeLength('C60');
function drive(T, seconds, windSeconds = 20) {
  const dt = 0.002;
  for (let t = 0; t < seconds; t += dt) {
    let v = 0;
    if (T.mode === 'play' || T.mode === 'rec') v = TAPE_RATE * T.sf;
    else if (T.mode === 'ff') v = LEN / windSeconds;
    else if (T.mode === 'rew') v = -LEN / windSeconds;
    else if (T.mode === 'locate') v = (T.locTarget >= T.pos ? 1 : -1) * LEN / windSeconds;
    if (!v) continue;
    const [f, b] = T.limits();
    T.pos += v * dt;
    if ((v > 0 && T.pos >= f) || (v < 0 && T.pos <= b)) T.reached();
  }
}
function deck(pos = LEADER + 10 * TAPE_RATE) { const T = new Transport(LEN); T.pos = pos; T.zero = pos; return T; }

// ---- tape and counter maths
test('counter formats four digits and negatives', () => {
  eq(formatCounter(0), '0000'); eq(formatCounter(12), '0012'); eq(formatCounter(9999), '9999'); eq(formatCounter(-5), '-005');
  eq(counterAt(COUNT_UNIT * 7 + 3, 0), 7); eq(counterAt(0, COUNT_UNIT * 2), -2);
});
test('a C-60 runs 15 minutes at High and 30 at Normal', () => {
  eq(runningSeconds(tapeLength('C60'), 'high'), 900); eq(runningSeconds(tapeLength('C60'), 'normal'), 1800);
  eq(runningSeconds(tapeLength('C46'), 'high'), 690); eq(runningSeconds(tapeLength('C90'), 'high'), 1350);
});
test('varispeed range is about 12 percent and clamps', () => {
  near(pitchFactor(1), 1.12, 1e-9); near(pitchFactor(-1), 0.88, 1e-9); near(pitchFactor(5), 1.12, 1e-9); eq(pitchFactor(0), 1);
});
test('latency converts to tape distance by speed and pitch', () => {
  near(latencyTape(0.1, 'high', 0), 3200, 1e-6); near(latencyTape(0.1, 'normal', 0), 1600, 1e-6); near(latencyTape(0.1, 'high', 1), 3584, 1e-6);
});
test('nothing records in the leader or past the end of the tape', () => {
  const t = new Tape(LEN);
  t.set(0, LEADER - 1, 1000); t.set(0, LEN, 1000); t.set(0, LEADER, 1234);
  eq(t.get(0, LEADER - 1), 0); eq(t.get(0, LEADER), 1234); eq(t.dirty.size, 1);
});
test('tape chunks survive a save and reload', () => {
  const a = new Tape(LEN);
  const base = 4 * CHUNK - 500;   // straddles a chunk boundary
  for (let i = 0; i < 1000; i++) a.set(2, base + i, i - 500);
  const saved = a.takeDirty();
  eq(saved.length, 2); eq(a.dirty.size, 0);
  const b = new Tape(LEN); b.load(saved);
  for (let i = 0; i < 1000; i += 37) eq(b.get(2, base + i), i - 500);
  ok(b.extent()[0] <= base && b.extent()[1] >= base + 1000);
});

// ---- transport state machine
test('RECORD alone does nothing; hold RECORD and press PLAY records', () => {
  const T = deck(); T.armed[0] = true;
  T.key('recDown'); eq(T.mode, 'stop'); T.key('recUp');
  T.key('recDown'); T.key('play'); eq(T.mode, 'rec');
  eq(T.indicators().recLed, 'on'); eq(T.indicators().trk[0], 'on'); eq(T.indicators().trk[1], 'off');
});
test('with every track on SAFE, record is standby with a blinking light', () => {
  const T = deck(); T.key('recDown'); T.key('play');
  eq(T.mode, 'rec'); eq(T.indicators().recLed, 'blink');
});
test('RECORD during play punches in, PLAY punches out, tape keeps moving', () => {
  const T = deck(); T.armed[1] = true;
  T.key('play'); eq(T.mode, 'play'); eq(T.indicators().trk[1], 'blink');
  T.key('recDown'); eq(T.mode, 'rec'); T.key('recUp');
  T.key('play'); eq(T.mode, 'play'); T.key('stop'); eq(T.mode, 'stop');
});
test('wind keys are ignored while recording; STOP always stops', () => {
  const T = deck(); T.armed[0] = true; T.key('recDown'); T.key('play');
  T.key('ff'); eq(T.mode, 'rec'); T.key('rew'); eq(T.mode, 'rec'); T.key('stop'); eq(T.mode, 'stop');
});
test('odd key combinations leave a defined state', () => {
  const T = deck();
  T.key('ff'); T.key('rew'); eq(T.mode, 'rew'); T.key('ff'); eq(T.mode, 'ff');
  T.key('play'); eq(T.mode, 'play'); T.key('rew'); T.key('recDown'); eq(T.mode, 'rew'); T.key('play'); eq(T.mode, 'rec');
  T.key('recUp'); T.key('stop'); eq(T.mode, 'stop');
});
test('play stops at the end of the tape and rewind stops at the start', () => {
  const T = deck(LEN - TAPE_RATE); T.key('play'); drive(T, 2);
  eq(T.mode, 'stop'); eq(T.pos, LEN); ok(T.events.includes('end'));
  T.key('rew'); drive(T, 25); eq(T.mode, 'stop'); eq(T.pos, 0); ok(T.events.includes('begin'));
  T.key('rew'); drive(T, 1); eq(T.pos, 0);
});
test('RTZ winds to counter zero and stops; PLAY during the wind plays on arrival', () => {
  const T = deck(); T.key('play'); drive(T, 5); T.key('rtz'); eq(T.mode, 'locate');
  drive(T, 5); eq(T.mode, 'stop'); eq(T.pos, T.zero);
  T.key('ff'); drive(T, 0.5); T.key('rtz'); T.key('play'); drive(T, 3); eq(T.mode, 'play'); ok(T.pos >= T.zero);
});
test('COUNTER RESET moves zero but stored points stay on the same tape', () => {
  const T = deck(); T.key('play'); drive(T, 4); T.key('memo1'); const spot = T.memo[0];
  drive(T, 2); T.key('reset'); eq(T.zero, T.pos); eq(T.memo[0], spot);
  ok(counterAt(spot, T.zero) < 0);
});
test('COUNTER RESET during RTZ stops the tape there', () => {
  const T = deck(); T.key('ff'); drive(T, 1); T.key('rtz'); drive(T, 0.3); T.key('reset');
  eq(T.mode, 'stop'); eq(T.zero, T.pos);
});
test('LOC winds to a stored point, but not across less than 0003', () => {
  const T = deck(); T.key('memo1'); const m = T.memo[0];
  T.pos = m + GAP - 10; T.key('loc1'); eq(T.mode, 'stop'); ok(T.events.includes('flash:memo1'));
  T.pos = m + GAP * 4; T.key('loc1'); eq(T.mode, 'locate'); drive(T, 3); eq(T.mode, 'stop'); eq(T.pos, m);
  T.key('loc2'); ok(T.events.filter(e => e === 'flash:memo2').length === 1, 'unset point flashes');
});
test('REPEAT loops between the lower and higher point whichever key holds which', () => {
  const T = deck(); const a = T.pos + 6 * TAPE_RATE, b = T.pos + 2 * TAPE_RATE;
  T.memo = [a, b];
  T.key('repeat'); eq(T.repeat, true); drive(T, 3); eq(T.mode, 'play'); ok(T.pos >= b && T.pos < a);
  drive(T, 6); eq(T.mode, 'play'); ok(T.pos >= b && T.pos <= a + 64, 'still inside the loop after wrapping');
  T.key('stop'); eq(T.repeat, true); T.key('repeat'); eq(T.repeat, false);
});
test('REPEAT refuses with no points or points too close', () => {
  const T = deck(); T.key('repeat'); eq(T.repeat, false); ok(T.events.includes('flash:memo1'));
  T.memo = [T.pos, T.pos + GAP - 1]; T.key('repeat'); eq(T.repeat, false);
});
test('rehearsal stores start, in and out, rewinds, then rehearses without recording', () => {
  const T = deck(); T.armed[1] = true;
  T.key('rehearsal'); eq(T.indicators().rhsl, 'blink');
  T.key('play'); const start = T.pos; drive(T, 2);
  T.key('recDown'); T.key('recUp'); eq(T.mode, 'play', 'marking IN does not record'); eq(T.indicators().recLed, 'blink');
  drive(T, 1.5); T.key('play'); ok(T.rh.out > T.rh.in);
  drive(T, 2.9); eq(T.mode, 'play', 'still in the 3 second post-roll');
  drive(T, 3); eq(T.mode, 'stop'); eq(T.pos, start); eq(T.indicators().rhsl, 'on');
  T.key('recDown'); T.key('play'); T.key('recUp');
  eq(T.mode, 'play', 'cannot enter record while punch points are stored');
  let sawLive = false, sawRec = false;
  for (let i = 0; i < 60; i++) { drive(T, 0.1); if (T.rehearsing) sawLive = true; if (T.mode === 'rec') sawRec = true; }
  ok(sawLive, 'monitor switched to live between the points'); ok(!sawRec, 'nothing recorded');
  drive(T, 5); eq(T.mode, 'stop'); eq(T.pos, start);
});
test('auto punch records only between the stored points, then rewinds and stops', () => {
  const T = deck(); T.armed[1] = true;
  T.key('rehearsal'); T.key('play'); const start = T.pos; drive(T, 2); T.key('recDown'); T.key('recUp'); drive(T, 1); T.key('play'); drive(T, 8);
  eq(T.mode, 'stop'); T.key('auto'); eq(T.indicators().auto, 'blink'); eq(T.indicators().rhsl, 'off');
  T.key('play');
  let first = null, last = null;
  for (let i = 0; i < 4000; i++) { drive(T, 0.002); if (T.mode === 'rec') { if (first === null) first = T.pos; last = T.pos; } }
  near(first, T.rh.in, 200, 'punch in point'); near(last, T.rh.out, 200, 'punch out point');
  eq(T.mode, 'stop'); eq(T.pos, start); eq(T.auto, 'done'); eq(T.indicators().auto, 'on');
  T.key('clear'); eq(T.auto, null); eq(T.rh.phase, null);
});
test('rehearsal is refused during repeat, locate and record', () => {
  const T = deck(); T.armed[0] = true; T.key('recDown'); T.key('play'); T.key('rehearsal'); eq(T.rh.phase, null); T.key('stop');
  T.key('ff'); drive(T, 0.5); T.key('rtz'); T.key('rehearsal'); eq(T.rh.phase, null);
});

// ---- the audio machine
const SR = 48000;
function machine() {
  const m = new Machine(SR, LEN), p = defaultParams();
  p.power = true; p.monLevel = Math.SQRT1_2;
  m.setParams(p);
  m.transport.pos = m.transport.zero = LEADER + TAPE_RATE;
  return [m, p];
}
function run(m, seconds, input) {
  const N = 128, blocks = Math.ceil(seconds * SR / N);
  const L = new Float32Array(blocks * N), R = new Float32Array(blocks * N);
  const oL = new Float32Array(N), oR = new Float32Array(N), lL = new Float32Array(N), lR = new Float32Array(N), inp = new Float32Array(N);
  for (let b = 0; b < blocks; b++) {
    if (input) for (let i = 0; i < N; i++) inp[i] = input((b * N + i) / SR);
    m.process(input ? inp : null, oL, oR, N, lL, lR);
    L.set(lL, b * N); R.set(lR, b * N);
  }
  return [L, R];
}
const sine = (f, a) => t => a * Math.sin(2 * Math.PI * f * t);
function rms(x, from, to) { from = Math.round(from); to = Math.round(to); let s = 0; for (let i = from; i < to; i++) s += x[i] * x[i]; return Math.sqrt(s / (to - from)); }
function freq(x, from, to) { from = Math.round(from); to = Math.round(to); let c = 0; for (let i = from + 1; i < to; i++) if (x[i - 1] < 0 && x[i] >= 0) c++; return c * SR / (to - from); }
function recordTone(m, p, track, seconds, input, fn = FN_DIRECT) {
  const start = m.transport.pos;
  p.ch[track].input = IN_MIC; p.ch[track].trim = 0; p.ch[track].fader = 7.5; p.micCh = track; p.recFn[track] = fn;
  m.setParams(p);
  m.transport.key('recDown'); m.transport.key('play'); m.transport.key('recUp');
  run(m, seconds, input);
  m.transport.key('stop'); run(m, 0.3);
  p.recFn[track] = FN_SAFE; p.ch[track].input = IN_TAPE; p.micCh = -1;
  m.setParams(p);
  return start;
}
function playBack(m, start, seconds) { m.transport.pos = start; m.transport.key('play'); const r = run(m, seconds); m.transport.key('stop'); run(m, 0.3); return r; }

test('a tone recorded on track 1 plays back at the same pitch and level', () => {
  const [m, p] = machine();
  const start = recordTone(m, p, 0, 1.5, sine(440, 0.2));
  const [L] = playBack(m, start, 1.2);
  near(freq(L, SR * 0.4, SR * 1.0), 440, 6, 'pitch');
  near(rms(L, SR * 0.4, SR * 1.0), 0.2 / Math.SQRT2 * Math.SQRT1_2, 0.03, 'level through a centred pan');
  ok(!m.tape.tracks[1].length && !m.tape.tracks[2].length, 'tracks on SAFE were not touched');
});
test('a take recorded with the pitch turned up plays back lower and slower at centre', () => {
  const [m, p] = machine();
  p.pitch = 1; const start = recordTone(m, p, 0, 1.5, sine(440, 0.2));
  p.pitch = 0; m.setParams(p);
  const [L] = playBack(m, start, 1.2);
  near(freq(L, SR * 0.5, SR * 1.0), 440 / 1.12, 6);
});
test('a High-speed recording played at Normal speed is an octave down', () => {
  const [m, p] = machine();
  const start = recordTone(m, p, 0, 1.5, sine(440, 0.2));
  p.speed = 'normal'; m.setParams(p);
  const [L] = playBack(m, start, 2);
  near(freq(L, SR * 0.6, SR * 1.6), 220, 4);
});
test('the speed switch waits for the tape to stop', () => {
  const [m, p] = machine();
  m.transport.key('play'); run(m, 0.3);
  p.speed = 'normal'; m.setParams(p); run(m, 0.2); eq(m.speed, 'high');
  m.transport.key('stop'); run(m, 0.5); eq(m.speed, 'normal');
});
test('varispeed glides: no jump in tape speed when the pitch knob moves', () => {
  const [m, p] = machine();
  m.transport.key('play'); run(m, 0.5);
  const before = m.v; p.pitch = 1; m.setParams(p); run(m, 128 / SR);
  ok(Math.abs(m.v - before) / before < 0.03, 'speed changed gradually'); run(m, 0.6);
  near(m.v / before, 1.12, 0.01);
});
test('latency compensation moves a late take back into time', () => {
  const [m, p] = machine();
  p.latency = 0.1; p.nr = NR_OFF;
  const burst = t => (t >= 0.6 && t < 0.9 ? 0.3 * Math.sin(2 * Math.PI * 500 * t) : 0);
  const start = recordTone(m, p, 0, 1.2, burst);
  const [L] = playBack(m, start, 1.2);
  let onset = -1;
  for (let i = 0; i < L.length; i++) if (Math.abs(L[i]) > 0.03) { onset = i / SR; break; }
  near(onset, 0.5, 0.03, 'a sound that arrived 0.1 s late is heard at the moment it was played');
});
test('BUSS records the panned mix: left to track 3, nothing on the right', () => {
  const [m, p] = machine();
  p.ch[0].input = IN_MIC; p.ch[0].trim = 0; p.ch[0].fader = 7.5; p.ch[0].pan = -1; p.micCh = 0;
  p.recFn[2] = FN_BUSS; p.recFn[3] = FN_BUSS; m.setParams(p);
  const start = m.transport.pos;
  m.transport.key('recDown'); m.transport.key('play'); m.transport.key('recUp');
  run(m, 1, sine(300, 0.2)); m.transport.key('stop'); run(m, 0.3);
  let p3 = 0, p4 = 0;
  for (let i = 0; i < 20000; i += 5) { p3 = Math.max(p3, Math.abs(m.tape.get(2, Math.floor(start) + 8000 + i))); p4 = Math.max(p4, Math.abs(m.tape.get(3, Math.floor(start) + 8000 + i))); }
  ok(p3 > 2000, 'track 3 has the signal'); ok(p4 < 50, 'track 4 is silent');
});
test('recording over a take erases it, and a punch leaves no click', () => {
  const [m, p] = machine();
  const start = recordTone(m, p, 0, 2, sine(200, 0.2));
  p.ch[0].input = IN_MIC; p.micCh = 0; p.recFn[0] = FN_DIRECT; m.setParams(p);
  m.transport.pos = start; m.transport.key('play'); run(m, 0.7, () => 0);
  m.transport.key('recDown'); m.transport.key('recUp'); run(m, 0.5, () => 0); m.transport.key('play'); run(m, 0.5, () => 0);
  m.transport.key('stop'); run(m, 0.3);
  p.recFn[0] = FN_SAFE; p.ch[0].input = IN_TAPE; p.micCh = -1; p.nr = NR_OFF; m.setParams(p);
  const [L] = playBack(m, start, 1.7);
  ok(rms(L, SR * 0.3, SR * 0.6) > 0.02, 'audio before the punch is intact');
  ok(rms(L, SR * 0.85, SR * 1.1) < 0.01, 'the punched section is erased');
  ok(rms(L, SR * 1.35, SR * 1.6) > 0.02, 'audio after the punch is intact');
  let jump = 0;
  for (let i = Math.round(SR * 0.6); i < SR * 1.35; i++) jump = Math.max(jump, Math.abs(L[i] - L[i - 1]));
  ok(jump < 0.03, 'no step larger than the signal itself at the punch points: ' + jump.toFixed(4));
});
test('noise reduction lowers hiss on a blank stretch of tape', () => {
  const quiet = nr => {
    const [m, p] = machine();
    p.nr = nr; p.ch[0].input = IN_TAPE; p.ch[0].fader = 7.5; m.setParams(p);
    m.tape.set(0, Math.floor(m.transport.pos) + 10, 1);
    const [L] = playBack(m, m.transport.pos, 1);
    return rms(L, SR * 0.5, SR * 0.9);
  };
  const off = quiet(NR_OFF), on = quiet(0);
  ok(off > 5e-5, 'hiss is present with NR off'); ok(on < off / 10, `NR on is at least 20 dB quieter (${(20 * Math.log10(off / on)).toFixed(0)} dB)`);
});
test('all channels off or master at zero gives silence without errors', () => {
  const [m, p] = machine();
  p.master = 0; m.setParams(p); m.transport.key('play');
  const [L, R] = run(m, 0.3, sine(440, 0.5));
  eq(rms(L, 0, L.length), 0); eq(rms(R, 0, R.length), 0);
});
test('power off is silent', () => {
  const [m, p] = machine(); p.power = false; m.setParams(p);
  const o = new Float32Array(128).fill(1); m.process(null, o, o, 128); eq(o[5], 0);
});

test('an armed track meter shows the input before recording, with the tape stopped', () => {
  const [m, p] = machine();
  p.ch[0].input = IN_MIC; p.ch[0].trim = 0; p.ch[0].fader = 7.5; p.micCh = 0; m.setParams(p);
  run(m, 0.3, sine(440, 0.2)); let s = m.snapshot();
  ok(s.mic > 0.15, 'the raw microphone level is reported: ' + s.mic);
  ok(s.mt[0] < 0.001, 'track 1 on SAFE shows the (silent) tape, not the input');
  p.recFn[0] = FN_DIRECT; m.setParams(p);
  run(m, 0.3, sine(440, 0.2)); s = m.snapshot();
  eq(s.mode, 'stop'); near(s.mt[0], 0.2, 0.03, 'meter 1 follows the input while stopped');
  ok(s.mt[1] < 0.001, 'other meters stay quiet'); eq(m.tape.dirty.size, 0, 'nothing is written');
  p.ch[0].input = IN_TAPE; m.setParams(p);
  run(m, 0.3, sine(440, 0.2)); s = m.snapshot();
  ok(s.mt[0] < 0.001 && s.mic > 0.15, 'with the channel on TAPE the meter is dead even though the microphone is live');
});

// ---- metronome
function clickTimes(m, seconds) {
  // Listen to the headphone output and return the time of each click onset, in seconds.
  const N = 128, oL = new Float32Array(N), oR = new Float32Array(N), lL = new Float32Array(N), lR = new Float32Array(N);
  const times = []; let quiet = 1e9, line = 0;
  for (let b = 0; b < seconds * SR / N; b++) {
    m.process(null, oL, oR, N, lL, lR);
    for (let i = 0; i < N; i++) {
      line = Math.max(line, Math.abs(lL[i]), Math.abs(lR[i]));
      if (Math.abs(oL[i]) > 0.02) { if (quiet > SR * 0.1) times.push((b * N + i) / SR); quiet = 0; } else quiet++;
    }
  }
  return { times, line };
}
function clickDeck(bpm) {
  const [m, p] = machine();
  p.clickOn = true; p.bpm = bpm; p.clickLevel = 1; p.nr = NR_OFF; p.monLevel = 0; m.setParams(p);
  m.transport.pos = LEADER;
  return [m, p];
}
test('the click keeps the set tempo and starts on beat 1 at the start of the tape', () => {
  const [m] = clickDeck(120); m.transport.key('play');
  const { times, line } = clickTimes(m, 3.2);
  ok(times.length >= 6, 'clicks heard: ' + times.length); ok(times[0] < 0.05, 'first click at the start');
  for (let i = 2; i < times.length; i++) near(times[i] - times[i - 1], 0.5, 0.01, 'beat spacing');
  eq(line, 0, 'nothing reaches the line outputs');
});
test('the click is silent when switched off, when stopped and while winding', () => {
  const [m, p] = clickDeck(120);
  eq(clickTimes(m, 1).times.length, 0, 'stopped');
  m.transport.key('ff'); eq(clickTimes(m, 1).times.length, 0, 'winding'); m.transport.key('stop'); run(m, 0.5);
  p.clickOn = false; m.setParams(p); m.transport.pos = LEADER; m.transport.key('play');
  eq(clickTimes(m, 1.5).times.length, 0, 'off');
});
test('the click is never recorded onto tape', () => {
  const [m, p] = clickDeck(120);
  p.recFn = [FN_BUSS, FN_BUSS, FN_BUSS, FN_BUSS]; m.setParams(p);
  m.transport.key('recDown'); m.transport.key('play'); m.transport.key('recUp');
  ok(clickTimes(m, 2).times.length >= 3, 'clicks were sounding while recording');
  m.transport.key('stop'); run(m, 0.3);
  let peak = 0;
  for (let t = 0; t < 4; t++) for (let i = 0; i < TAPE_RATE * 2; i += 3) peak = Math.max(peak, Math.abs(m.tape.get(t, LEADER + i)));
  eq(peak, 0);
});
test('the click lands on the same spot of tape on every pass and follows the pitch control', () => {
  const [m, p] = clickDeck(120);
  m.transport.pos = LEADER + 0.3 * TAPE_RATE; m.transport.key('play');   // start between beats
  const a = clickTimes(m, 1.5).times;
  near(a[0], 0.24, 0.03, 'first click waits for the next beat: 0.2 s of tape plus about 0.04 s for the motor to get up to speed');
  near(a[1] - a[0], 0.5, 0.01, 'then keeps tempo');
  m.transport.key('stop'); run(m, 0.3);
  p.pitch = 1; m.setParams(p); m.transport.pos = LEADER; m.transport.key('play');
  const b = clickTimes(m, 3).times;
  near(b[b.length - 1] - b[b.length - 2], 0.5 / 1.12, 0.01, 'tempo rises with the tape speed');
});
test('at Normal tape speed the click still plays the set tempo', () => {
  const [m, p] = clickDeck(100);
  p.speed = 'normal'; m.setParams(p); run(m, 0.2); m.transport.pos = LEADER; m.transport.key('play');
  const t = clickTimes(m, 3).times;
  near(t[3] - t[2], 0.6, 0.01);
});
test('the mixdown has no click in it', async () => {
  const p = defaultParams(); p.clickOn = true; p.clickLevel = 1;
  const t = new Tape(LEN); t.set(0, LEADER + 10, 1); t.set(0, LEADER + TAPE_RATE * 3, 1);
  p.ch[0].input = IN_TAPE; p.ch[0].fader = 7.5; p.nr = NR_OFF;
  const r = await renderMixdown({ length: LEN, chunks: t.takeDirty() }, p, 44100);
  ok(!r || r.peak < 0.01, 'peak ' + (r && r.peak));
});

// ---- files
test('a cassette file round-trips', async () => {
  const d = makeDemoTape(LEN);
  const copy = { length: LEN, chunks: d.chunks };
  const first = new Int16Array(copy.chunks[3].buf).slice(100, 110).join(',');
  const blob = packCassette(copy, { type: 'C60', speed: 'high', nr: 0 });
  const back = await unpackCassette(blob);
  eq(back.header.type, 'C60'); eq(back.chunks.length, copy.chunks.length);
  eq(new Int16Array(back.chunks[3].buf).slice(100, 110).join(','), first);
  let threw = false;
  try { await unpackCassette(new Blob(['not a cassette at all'])); } catch { threw = true; }
  ok(threw, 'a wrong file is rejected with a message');
});
test('WAV export has a valid header and the right length', async () => {
  const b = encodeWav(new Float32Array(1000), new Float32Array(1000), 48000);
  eq(b.size, 44 + 4000);
  const v = new DataView(await b.arrayBuffer());
  eq(v.getUint32(24, true), 48000); eq(v.getUint16(22, true), 2); eq(v.getUint16(34, true), 16);
});
test('mixdown of the demo tape produces sound; a blank tape produces nothing', async () => {
  const d = makeDemoTape(LEN), p = defaultParams();
  p.ch.forEach(c => { c.input = IN_TAPE; c.fader = 7.5; });
  const r = await renderMixdown({ length: LEN, chunks: d.chunks }, p, 44100);
  ok(r && r.seconds > 15 && r.seconds < 30, 'length ' + (r && r.seconds)); ok(r.peak > 0.05 && r.peak < 1.2, 'peak ' + r.peak);
  eq(await renderMixdown({ length: LEN, chunks: [] }, p, 44100), null);
});

// ---- run
(async () => {
  for (const [name, fn] of pending) {
    try { await fn(); passed++; out.insertAdjacentHTML('beforeend', `<span class="pass">PASS</span>  ${name}\n`); }
    catch (e) { failed++; out.insertAdjacentHTML('beforeend', `<span class="fail">FAIL</span>  ${name}\n      ${String(e.message).replace(/</g, '&lt;')}\n`); }
  }
  const s = `${passed} passed, ${failed} failed`;
  document.getElementById('summary').textContent = s;
  document.title = s;
})();
