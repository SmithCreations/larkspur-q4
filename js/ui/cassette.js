// The cassette in its window. The two tape packs grow and shrink with the
// tape position and each reel turns at the rate its pack size dictates.

import { TAPE_RATE } from '../core/tape.js';

const HUB = 1.1, FULL = 2.45;   // pack radius in cm: empty hub and full reel

export class Cassette {
  constructor(canvas) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    this.aL = 0; this.aR = 0.5;
    this.still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const css = getComputedStyle(document.documentElement);
    this.ink = css.getPropertyValue('--legend').trim() || '#e8dfc4';
    this.accent = css.getPropertyValue('--accent').trim() || '#e8a530';
  }

  resize() {
    const r = this.c.getBoundingClientRect(), d = Math.min(3, devicePixelRatio || 1);
    const w = Math.round(r.width * d), hh = Math.round(r.height * d);
    if (w && hh && (this.c.width !== w || this.c.height !== hh)) { this.c.width = w; this.c.height = hh; }
  }

  // frac: 0 at the start of the tape, 1 at the end. vel: tape samples per second (signed). dt: seconds.
  draw(frac, vel, dt, info) {
    this.resize();
    const g = this.g, W = this.c.width, H = this.c.height;
    const rL = Math.sqrt(HUB * HUB + (FULL * FULL - HUB * HUB) * (1 - frac));
    const rR = Math.sqrt(HUB * HUB + (FULL * FULL - HUB * HUB) * frac);
    if (!this.still) {
      const cm = vel / TAPE_RATE * 9.5 * dt;
      this.aL += cm / rL; this.aR += cm / rR;
    }
    g.clearRect(0, 0, W, H);
    // shell
    const pad = H * 0.06, sw = W - pad * 2, sh = H - pad * 2, rad = H * 0.07;
    g.fillStyle = '#1b1d1c';
    g.beginPath(); g.roundRect ? g.roundRect(pad, pad, sw, sh, rad) : g.rect(pad, pad, sw, sh); g.fill();
    // label
    const lh = sh * 0.26;
    g.fillStyle = this.ink;
    g.beginPath(); g.roundRect ? g.roundRect(pad + sw * 0.04, pad + sh * 0.07, sw * 0.92, lh, rad * 0.5) : g.rect(pad + sw * 0.04, pad + sh * 0.07, sw * 0.92, lh); g.fill();
    g.fillStyle = this.accent;
    g.fillRect(pad + sw * 0.04, pad + sh * 0.07 + lh * 0.72, sw * 0.92, lh * 0.12);
    g.fillStyle = '#1b1d1c';
    g.textBaseline = 'middle'; g.textAlign = 'left';
    g.font = `700 ${lh * 0.42}px "Avenir Next Condensed", "Arial Narrow", "Helvetica Neue", Arial, sans-serif`;
    g.fillText(info.title, pad + sw * 0.07, pad + sh * 0.07 + lh * 0.36);
    g.textAlign = 'right';
    g.font = `600 ${lh * 0.34}px "Avenir Next Condensed", "Arial Narrow", "Helvetica Neue", Arial, sans-serif`;
    g.fillText(info.type, pad + sw * 0.93, pad + sh * 0.07 + lh * 0.36);
    // window
    const wy = pad + sh * 0.4, wh = sh * 0.5, wx = pad + sw * 0.1, ww = sw * 0.8;
    g.fillStyle = '#0c0e0d';
    g.beginPath(); g.roundRect ? g.roundRect(wx, wy, ww, wh, rad * 0.6) : g.rect(wx, wy, ww, wh); g.fill();
    g.save();
    g.beginPath(); g.rect(wx, wy, ww, wh); g.clip();
    const cy = wy + wh / 2, scale = wh / (FULL * 2.05), cxL = wx + ww * 0.27, cxR = wx + ww * 0.73;
    const reel = (cx, r, a) => {
      g.fillStyle = '#3a2a22';
      g.beginPath(); g.arc(cx, cy, r * scale, 0, 7); g.fill();
      g.fillStyle = '#d9d2bd';
      g.beginPath(); g.arc(cx, cy, HUB * scale, 0, 7); g.fill();
      g.fillStyle = '#0c0e0d';
      g.beginPath(); g.arc(cx, cy, HUB * scale * 0.52, 0, 7); g.fill();
      g.strokeStyle = '#d9d2bd'; g.lineWidth = Math.max(1.5, HUB * scale * 0.2);
      for (let i = 0; i < 6; i++) {
        const an = a + i * Math.PI / 3;
        g.beginPath();
        g.moveTo(cx + Math.cos(an) * HUB * scale * 0.5, cy + Math.sin(an) * HUB * scale * 0.5);
        g.lineTo(cx + Math.cos(an) * HUB * scale * 0.2, cy + Math.sin(an) * HUB * scale * 0.2);
        g.stroke();
      }
    };
    reel(cxL, rL, this.aL);
    reel(cxR, rR, this.aR);
    g.restore();
    if (this.still && vel !== 0) {
      g.fillStyle = this.accent; g.textAlign = 'center';
      g.font = `700 ${wh * 0.3}px system-ui, sans-serif`;
      g.fillText(Math.abs(vel) > TAPE_RATE * 3 ? (vel > 0 ? '▶▶' : '◀◀') : '▶', wx + ww / 2, cy);
    }
  }
}
