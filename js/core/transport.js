// The transport as an explicit state machine. It knows nothing about audio:
// the audio engine moves the tape, tells it where the tape is, and asks it
// what to do when a limit is reached.
//
// Modes: stop | play | rec | ff | rew | locate
//   rec    = playing with Record engaged (tracks not on Safe are recording)
//   locate = winding to a target (RTZ, LOC 1/2, Repeat, or the rewind after a punch)

import { COUNT_UNIT, TAPE_RATE } from './tape.js';

export const GAP = 3 * COUNT_UNIT;   // the deck will not locate or loop across less than 0003

export class Transport {
  constructor(length) {
    this.length = length;
    this.pos = 0;
    this.zero = 0;
    this.mode = 'stop';
    this.armed = [false, false, false, false];
    this.recHeld = false;
    this.memo = [null, null];
    this.repeat = false;
    this.locTarget = 0;
    this.locThen = 'stop';
    this.sf = 1;                 // tape speed factor, set by the engine (1 High, 0.5 Normal)
    this.events = [];
    this._rtz = false;
    this._clearPunch();
  }

  _clearPunch() {
    this.rh = { phase: null, start: null, in: null, out: null, loop: false, stage: 0 };
    this.auto = null;
  }
  get postroll() { return 3 * TAPE_RATE * this.sf; }
  get storing() { const p = this.rh.phase; return p === 'start' || p === 'in' || p === 'post'; }
  get punchLocked() { return this.rh.phase !== null || this.auto !== null; }
  // During a rehearsal pass, between the in and out points, the punch track is heard live but nothing is written.
  get rehearsing() { return this.rh.phase === 'run' && this.rh.stage === 1; }

  key(k) {
    const rh = this.rh;
    switch (k) {
      case 'recDown':
        this.recHeld = true;
        if (rh.phase === 'start' && this.mode === 'play') { rh.in = this.pos; rh.phase = 'in'; }
        else if (this.mode === 'play' && !this.punchLocked) { this.mode = 'rec'; this.repeat = false; }
        break;
      case 'recUp': this.recHeld = false; break;
      case 'play': this._play(); break;
      case 'stop': this._abort(); this.mode = 'stop'; break;
      case 'rew':
      case 'ff':
        if (this.mode === 'rec') break;
        if (k === 'rew' && rh.start !== null) {
          const s = rh.start;
          this._abort();
          this._locate(s, 'stop');
          break;
        }
        this._abort();
        this.mode = k;
        break;
      case 'rtz':
        if (this.storing) break;
        if (this.mode === 'rec') this.mode = 'play';
        this._abort();
        this._locate(this.zero, 'stop', true);
        break;
      case 'loc1':
      case 'loc2': {
        const n = k === 'loc1' ? 0 : 1, m = this.memo[n];
        if (this.storing || this.mode === 'rec') break;
        if (m === null || Math.abs(m - this.pos) < GAP) { this.events.push('flash:memo' + (n + 1)); break; }
        this._abort();
        this._locate(m, this.repeat ? 'play' : 'stop');
        break;
      }
      case 'memo1':
      case 'memo2':
        if (this.mode === 'locate' || this.repeat) break;
        this.memo[k === 'memo1' ? 0 : 1] = this.pos;
        break;
      case 'reset':
        this.zero = this.pos;
        if (this.mode === 'locate' && this._rtz) this.mode = 'stop';
        break;
      case 'repeat': {
        if (rh.phase === 'ready' && !this.auto) { rh.loop = true; this._startRun('rhRun'); break; }
        if (this.repeat) { this.repeat = false; break; }
        if (this.mode === 'rec' || this.punchLocked) break;
        const [a, b] = this.memo;
        if (a === null || b === null || Math.abs(a - b) < GAP) { this.events.push('flash:memo1', 'flash:memo2'); break; }
        this.repeat = true;
        this._locate(Math.min(a, b), 'play');
        break;
      }
      case 'rehearsal':
        if (this.mode === 'locate' || this.repeat || this.mode === 'rec' || this.punchLocked) break;
        if (this.mode === 'play') { rh.phase = 'start'; rh.start = this.pos; }
        else if (this.mode === 'stop') rh.phase = 'armed';
        break;
      case 'auto':
        if (this.mode !== 'stop') break;
        if (rh.phase === 'ready' && this.auto === null) this.auto = 'armed';
        else if (this.auto === 'done') this.auto = 'armed';
        break;
      case 'clear':
        if (this.mode === 'rec' && this.auto) this.mode = 'play';
        this._clearPunch();
        break;
    }
  }

  _play() {
    const rh = this.rh;
    if (this.mode === 'locate') { if (this.locThen === 'stop') this.locThen = 'play'; return; }
    if (this.mode === 'rec') { if (this.auto !== 'run') this.mode = 'play'; return; }   // punch out
    if (rh.phase === 'in') { rh.out = this.pos; rh.phase = 'post'; return; }
    if (rh.phase === 'armed') { rh.start = this.pos; rh.phase = 'start'; this.mode = 'play'; return; }
    if (rh.phase === 'start' || rh.phase === 'post' || rh.phase === 'run') return;
    if (this.auto === 'armed') { this._startRun('autoRun'); return; }
    if (this.auto === 'done') { this._startRun('review'); return; }
    if (this.auto) return;
    if (rh.phase === 'ready') { rh.loop = false; this._startRun('rhRun'); return; }
    if (this.recHeld && this.mode !== 'play') { this.mode = 'rec'; this.repeat = false; return; }
    this.mode = 'play';
  }

  _startRun(kind) { this._locate(this.rh.start, kind); }

  _locate(target, then, rtz) {
    target = Math.max(0, Math.min(this.length, target));
    this._rtz = !!rtz;
    if (Math.abs(target - this.pos) < 1) { this.pos = target; this.mode = 'stop'; this._then(then); return; }
    this.mode = 'locate';
    this.locTarget = target;
    this.locThen = then;
  }

  _then(then) {
    const rh = this.rh;
    switch (then) {
      case 'play': this.mode = 'play'; break;
      case 'rhRun': rh.phase = 'run'; rh.stage = 0; this.mode = 'play'; break;
      case 'autoRun': this.auto = 'run'; rh.stage = 0; this.mode = 'play'; break;
      case 'review': this.auto = 'review'; rh.stage = 0; this.mode = 'play'; break;
      default: this.mode = 'stop';
    }
  }

  // Abandon whatever sequence is in progress, keeping stored punch points where they are complete.
  _abort() {
    const rh = this.rh;
    if (this.storing) { rh.phase = 'armed'; rh.start = rh.in = rh.out = null; }
    else if (rh.phase === 'run') rh.phase = 'ready';
    if (this.auto === 'run') this.auto = 'armed';
    else if (this.auto === 'review') this.auto = 'done';
    rh.stage = 0;
  }

  // Positions the engine must stop and ask about: [forward limit, backward limit].
  limits() {
    let f = this.length, b = 0;
    const rh = this.rh, p = this.pos;
    if (this.mode === 'locate') {
      if (this.locTarget >= p) f = Math.min(f, this.locTarget); else b = Math.max(b, this.locTarget);
    } else if (this.mode === 'play' || this.mode === 'rec') {
      if (rh.out !== null) {
        const end = rh.out + this.postroll;
        if (rh.phase === 'post') f = Math.min(f, end);
        else if (rh.phase === 'run' || this.auto === 'run' || this.auto === 'review')
          f = Math.min(f, rh.stage === 0 ? rh.in : rh.stage === 1 ? rh.out : end);
      }
      if (this.repeat && this.memo[0] !== null && this.memo[1] !== null) {
        const hi = Math.max(this.memo[0], this.memo[1]);
        if (p < hi) f = Math.min(f, hi);
      }
    }
    return [f, b];
  }

  // The tape has reached a limit.
  reached() {
    const rh = this.rh, p = this.pos;
    if (this.mode === 'locate') { this.pos = this.locTarget; this.mode = 'stop'; this._then(this.locThen); return; }
    if (p >= this.length) { this.pos = this.length; this._abort(); this.mode = 'stop'; this.events.push('end'); return; }
    if (p <= 0) { this.pos = 0; if (this.mode === 'rew') { this.mode = 'stop'; this.events.push('begin'); } return; }
    if (this.mode !== 'play' && this.mode !== 'rec') return;
    const end = rh.out !== null ? rh.out + this.postroll : Infinity;
    if (rh.phase === 'post') {
      if (p >= end) { rh.phase = 'ready'; this._locate(rh.start, 'stop'); }
      return;
    }
    if (rh.phase === 'run' || this.auto === 'run' || this.auto === 'review') {
      if (rh.stage === 0 && p >= rh.in) { rh.stage = 1; if (this.auto === 'run') this.mode = 'rec'; return; }
      if (rh.stage === 1 && p >= rh.out) { rh.stage = 2; if (this.auto === 'run') this.mode = 'play'; return; }
      if (rh.stage === 2 && p >= end) {
        if (this.auto) { this.auto = 'done'; this._locate(rh.start, 'stop'); }
        else if (rh.loop) this._locate(rh.start, 'rhRun');
        else { rh.phase = 'ready'; this._locate(rh.start, 'stop'); }
      }
      return;
    }
    if (this.repeat && this.mode === 'play' && this.memo[0] !== null && this.memo[1] !== null) {
      const lo = Math.min(this.memo[0], this.memo[1]), hi = Math.max(this.memo[0], this.memo[1]);
      if (p >= hi && p < hi + 64) this._locate(lo, 'play');
    }
  }

  indicators() {
    const rh = this.rh, rec = this.mode === 'rec';
    let recLed = 'off';
    if (rec) recLed = this.armed.some(Boolean) ? 'on' : 'blink';
    else if (rh.phase === 'in' || this.rehearsing) recLed = 'blink';
    let repeat = 'off';
    if (this.repeat) {
      const lo = Math.min(this.memo[0], this.memo[1]), hi = Math.max(this.memo[0], this.memo[1]);
      repeat = this.mode !== 'locate' && (this.pos < lo - GAP || this.pos > hi + 64) ? 'blink' : 'on';
    }
    return {
      recLed,
      play: this.mode === 'play' || rec,
      trk: this.armed.map(a => (a ? (rec ? 'on' : 'blink') : 'off')),
      memo1: this.memo[0] !== null,
      memo2: this.memo[1] !== null,
      repeat,
      rhsl: this.auto || rh.phase === null ? 'off' : rh.phase === 'ready' || rh.phase === 'run' ? 'on' : 'blink',
      start: rh.start !== null,
      in: rh.in !== null,
      out: rh.out !== null,
      auto: this.auto === null ? 'off' : this.auto === 'armed' || this.auto === 'run' ? 'blink' : 'on',
    };
  }
}
