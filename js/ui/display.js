// The lit display: a meter per track, stereo monitor meters, the four-digit
// tape counter and the status indicators. Drawn on a canvas.

import { VU0 } from '../dsp/machine.js';

const STEPS = [-20, -15, -10, -7, -5, -3, -1, 0, 1, 3, 6, 8];   // meter segments in dB against the 0 mark
const SEG = { 0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc', 5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abfgcd', '-': 'g', ' ': '' };

export class Display {
  constructor(canvas) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    this.levels = new Float32Array(6);
    const css = getComputedStyle(document.documentElement);
    this.on = css.getPropertyValue('--vfd').trim() || '#8ff5e2';
    this.hot = css.getPropertyValue('--rec').trim() || '#ff5a4d';
    this.dim = 'rgba(143,245,226,0.09)';
  }

  resize() {
    const r = this.c.getBoundingClientRect(), d = Math.min(3, devicePixelRatio || 1);
    const w = Math.round(r.width * d), hh = Math.round(r.height * d);
    if (w && hh && (this.c.width !== w || this.c.height !== hh)) { this.c.width = w; this.c.height = hh; }
  }

  digit(ch, x, y, w, hh, lit) {
    const g = this.g, t = Math.max(2, w * 0.17), on = SEG[ch] || '';
    const seg = (name, rx, ry, rw, rh) => {
      g.fillStyle = lit && on.includes(name) ? this.on : this.dim;
      g.beginPath();
      if (g.roundRect) g.roundRect(rx, ry, rw, rh, t / 2); else g.rect(rx, ry, rw, rh);
      g.fill();
    };
    const half = hh / 2;
    seg('a', x + t, y, w - 2 * t, t);
    seg('g', x + t, y + half - t / 2, w - 2 * t, t);
    seg('d', x + t, y + hh - t, w - 2 * t, t);
    seg('f', x, y + t * 0.6, t, half - t);
    seg('b', x + w - t, y + t * 0.6, t, half - t);
    seg('e', x, y + half + t * 0.4, t, half - t);
    seg('c', x + w - t, y + half + t * 0.4, t, half - t);
  }

  // s: { power, meters[6] (linear peaks: tracks 1-4, monitor L, R), trk[4], counter (4 chars), ind, status, nr, speed }
  draw(s, now) {
    this.resize();
    const g = this.g, W = this.c.width, H = this.c.height;
    g.clearRect(0, 0, W, H);
    if (!s.power) return;
    const blink = (now % 560) < 280;
    const lit = st => st === 'on' || st === true || (st === 'blink' && blink);
    const fs = Math.max(8, H * 0.095);
    g.textBaseline = 'middle';
    g.font = `600 ${fs}px ui-monospace, "SF Mono", Menlo, Consolas, monospace`;

    // meters
    const mx = W * 0.03, mw = W * 0.5, top = H * 0.1, bot = H * 0.76, colW = mw / 6.6;
    const names = ['1', '2', '3', '4', 'L', 'R'];
    for (let i = 0; i < 6; i++) {
      const target = s.meters[i] || 0;
      this.levels[i] = Math.max(target, this.levels[i] * 0.9);
      const dB = 20 * Math.log10(Math.max(1e-5, this.levels[i]) / VU0);
      const x = mx + i * colW + (i > 3 ? colW * 0.5 : 0), bw = colW * 0.62;
      const segH = (bot - top) / STEPS.length;
      for (let k = 0; k < STEPS.length; k++) {
        const y = bot - (k + 1) * segH;
        const active = dB >= STEPS[k];
        g.fillStyle = active ? (STEPS[k] >= 6 ? this.hot : this.on) : this.dim;
        g.fillRect(x, y + 1, bw, segH - 2);
      }
      g.textAlign = 'center';
      g.fillStyle = this.on;
      g.fillText(names[i], x + bw / 2, H * 0.92);
      if (i < 4) {
        g.fillStyle = lit(s.trk[i]) ? this.hot : 'rgba(255,90,77,0.12)';
        g.beginPath(); g.arc(x + bw / 2, H * 0.83, Math.max(2, H * 0.028), 0, 7); g.fill();
      }
    }
    // 0 mark
    const zeroY = bot - 8 * ((bot - top) / STEPS.length);
    g.fillStyle = this.on; g.textAlign = 'left';
    g.fillText('0', mx + 6.1 * colW + colW * 0.5, zeroY + 1);

    // indicators
    const ix = W * 0.585;
    const row = (items, y) => {
      let x = ix;
      g.textAlign = 'left';
      for (const [label, st, hot] of items) {
        g.fillStyle = lit(st) ? (hot ? this.hot : this.on) : this.dim;
        g.fillText(label, x, y);
        x += g.measureText(label).width + fs * 0.7;
      }
    };
    const I = s.ind;
    row([['MEMO1', I.memo1], ['MEMO2', I.memo2], ['REPEAT', I.repeat]], H * 0.13);
    row([['RHSL', I.rhsl], ['START', I.start], ['IN', I.in], ['OUT', I.out], ['AUTO', I.auto]], H * 0.27);
    row([[s.speed === 'normal' ? 'NORMAL' : 'HIGH', true], ['NR', s.nr], ['REC', I.recLed, true]], H * 0.41);

    // counter
    const dh = H * 0.3, dwid = dh * 0.56, gap = dwid * 0.34, cy = H * 0.52;
    for (let i = 0; i < 4; i++) this.digit(s.counter[i], ix + i * (dwid + gap), cy, dwid, dh, true);

    // status line
    g.textAlign = 'left';
    g.fillStyle = this.on;
    g.fillText(s.status || '', ix, H * 0.92);
  }
}
