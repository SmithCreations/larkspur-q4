// The cassette in its well, drawn in millimetres (a real shell is about 100 x 64).
// The two tape packs grow and shrink with the tape position, and each reel turns
// at the rate its pack size dictates: the fuller reel turns slower, both follow the
// pitch control and tape speed, and both reverse when the tape runs backwards.

import { TAPE_RATE } from '../core/tape.js';

const HUB = 11, FULL = 24.5;        // pack radius in mm: bare hub and full reel
const CM_PER_S = 9.5;               // tape speed at High
const CXL = 29, CXR = 71, CY = 29;  // reel centres
const MAX_STEP = 0.4;               // most a reel may turn per frame, so fast winding never appears to run backwards
const FONT = '"Avenir Next Condensed", "Arial Narrow", "Helvetica Neue", Arial, sans-serif';

export class Cassette {
  constructor(canvas) {
    this.c = canvas;
    this.g = canvas.getContext('2d');
    this.aL = 0; this.aR = 0.5;
    const css = getComputedStyle(document.documentElement);
    this.ink = css.getPropertyValue('--legend').trim() || '#e8dfc4';
    this.accent = css.getPropertyValue('--accent').trim() || '#e8a530';
  }

  resize() {
    const r = this.c.getBoundingClientRect(), d = Math.min(3, devicePixelRatio || 1);
    const w = Math.round(r.width * d), hh = Math.round(r.height * d);
    if (w && hh && (this.c.width !== w || this.c.height !== hh)) { this.c.width = w; this.c.height = hh; }
  }

  rr(x, y, w, h, r) {
    const g = this.g;
    g.beginPath();
    if (g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h);
  }

  // frac: 0 at the start of the tape, 1 at the end. vel: tape samples per second (signed). dt: seconds.
  draw(frac, vel, dt, info) {
    this.resize();
    const g = this.g, W = this.c.width, H = this.c.height;
    frac = frac < 0 ? 0 : frac > 1 ? 1 : frac;
    const rL = Math.sqrt(HUB * HUB + (FULL * FULL - HUB * HUB) * (1 - frac));
    const rR = Math.sqrt(HUB * HUB + (FULL * FULL - HUB * HUB) * frac);

    // Tape moving forward pulls both reels anticlockwise as seen from this side.
    const mm = vel / TAPE_RATE * CM_PER_S * 10 * dt;
    let dL = -mm / rL, dR = -mm / rR;
    const big = Math.max(Math.abs(dL), Math.abs(dR));
    if (big > MAX_STEP) { dL *= MAX_STEP / big; dR *= MAX_STEP / big; }
    this.aL += dL; this.aR += dR;
    const blur = Math.min(1, big / MAX_STEP);   // 0 at play speed, 1 when winding flat out

    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    const s = Math.min(W / 104, H / 68);
    g.setTransform(s, 0, 0, s, (W - 100 * s) / 2, (H - 64 * s) / 2);

    // ---- shell
    const shell = g.createLinearGradient(0, 0, 0, 64);
    shell.addColorStop(0, '#34383a'); shell.addColorStop(0.5, '#25282a'); shell.addColorStop(1, '#1a1c1d');
    g.fillStyle = shell; this.rr(0, 0, 100, 64, 3.2); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.10)'; g.lineWidth = 0.5; this.rr(0.4, 0.4, 99.2, 63.2, 3); g.stroke();

    // ---- label, with the window cut out of it
    g.fillStyle = this.ink; this.rr(5, 4.5, 90, 43, 2); g.fill();
    g.fillStyle = this.accent; g.fillRect(5, 41.2, 90, 3.2);
    g.fillStyle = '#b8402f'; g.fillRect(5, 44.4, 90, 1.1);
    g.strokeStyle = 'rgba(20,26,24,0.28)'; g.lineWidth = 0.25;
    for (const y of [10.2, 13.4]) { g.beginPath(); g.moveTo(36, y); g.lineTo(78, y); g.stroke(); }
    g.fillStyle = '#141a18'; g.textBaseline = 'middle'; g.textAlign = 'left';
    g.font = `700 4.6px ${FONT}`; g.fillText(info.title, 13.5, 9.6);
    g.textAlign = 'right'; g.font = `600 3px ${FONT}`; g.fillText(info.type, 92, 9.2);
    g.beginPath(); g.arc(9.2, 9.6, 2.7, 0, 7); g.fill();
    g.fillStyle = this.ink; g.textAlign = 'center'; g.font = `700 3.6px ${FONT}`; g.fillText('A', 9.2, 9.9);

    // ---- window: packs, tape leaving them, and the hubs
    const wx = 13, wy = 16.5, ww = 74, wh = 23;
    g.fillStyle = '#07090a'; this.rr(wx, wy, ww, wh, 2.2); g.fill();
    g.save();
    this.rr(wx, wy, ww, wh, 2.2); g.clip();
    g.strokeStyle = '#5a4033'; g.lineWidth = 0.45;
    g.beginPath(); g.moveTo(CXL - rL * 0.985, CY + rL * 0.17); g.lineTo(7, 60);
    g.moveTo(CXR + rR * 0.985, CY + rR * 0.17); g.lineTo(93, 60); g.stroke();
    this.pack(CXL, rL); this.pack(CXR, rR);
    g.restore();
    this.hub(CXL, this.aL, blur); this.hub(CXR, this.aR, blur);
    // glass: a soft reflection and the window frame
    g.save();
    this.rr(wx, wy, ww, wh, 2.2); g.clip();
    const glass = g.createLinearGradient(0, wy, 0, wy + wh);
    glass.addColorStop(0, 'rgba(255,255,255,0.13)'); glass.addColorStop(0.35, 'rgba(255,255,255,0.02)'); glass.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = glass; g.fillRect(wx, wy, ww, wh);
    g.restore();
    g.strokeStyle = 'rgba(0,0,0,0.55)'; g.lineWidth = 0.6; this.rr(wx, wy, ww, wh, 2.2); g.stroke();
    // tape-remaining scale along the bottom of the window
    g.strokeStyle = 'rgba(232,223,196,0.35)'; g.lineWidth = 0.25;
    for (let i = 0; i <= 10; i++) { const x = 42 + i * 1.6; g.beginPath(); g.moveTo(x, wy + wh - (i % 5 ? 1.2 : 2.2)); g.lineTo(x, wy + wh - 0.4); g.stroke(); }

    // ---- raised head area at the bottom
    g.fillStyle = '#17191a';
    g.beginPath(); g.moveTo(21, 49.5); g.lineTo(79, 49.5); g.lineTo(85, 64); g.lineTo(15, 64); g.closePath(); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.08)'; g.lineWidth = 0.35;
    g.beginPath(); g.moveTo(15, 64); g.lineTo(21, 49.5); g.lineTo(79, 49.5); g.lineTo(85, 64); g.stroke();
    g.fillStyle = '#050606';
    for (const [x, r] of [[30, 1.9], [70, 1.9], [39.5, 2.6], [60.5, 2.6]]) { g.beginPath(); g.arc(x, 57.5, r, 0, 7); g.fill(); }
    this.rr(45, 59.2, 10, 4.8, 0.6); g.fill();
    g.fillStyle = '#5a4033'; g.fillRect(45, 62.6, 10, 0.7);          // the tape crossing the head opening
    g.fillStyle = '#8a8474'; g.fillRect(48, 60.4, 4, 1.6);           // pressure pad

    // ---- screws
    for (const [x, y] of [[3.4, 3.4], [96.6, 3.4], [3.4, 60.6], [96.6, 60.6], [50, 52.6]]) {
      g.fillStyle = '#0e0f10'; g.beginPath(); g.arc(x, y, 1.25, 0, 7); g.fill();
      g.strokeStyle = '#4a4e50'; g.lineWidth = 0.3;
      g.beginPath(); g.moveTo(x - 0.75, y - 0.45); g.lineTo(x + 0.75, y + 0.45); g.moveTo(x - 0.45, y + 0.75); g.lineTo(x + 0.45, y - 0.75); g.stroke();
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
  }

  // A wound pack of tape: brown oxide with a faint sheen and winding rings.
  pack(cx, r) {
    const g = this.g;
    const grad = g.createRadialGradient(cx - r * 0.25, CY - r * 0.3, HUB * 0.6, cx, CY, r);
    grad.addColorStop(0, '#6b4c3c'); grad.addColorStop(0.6, '#4a3328'); grad.addColorStop(1, '#33231c');
    g.fillStyle = grad; g.beginPath(); g.arc(cx, CY, r, 0, 7); g.fill();
    g.strokeStyle = 'rgba(0,0,0,0.20)'; g.lineWidth = 0.2;
    for (let q = HUB + 2.2; q < r - 0.5; q += 2.2) { g.beginPath(); g.arc(cx, CY, q, 0, 7); g.stroke(); }
    g.strokeStyle = 'rgba(255,255,255,0.10)'; g.lineWidth = 0.35; g.beginPath(); g.arc(cx, CY, r - 0.2, 3.5, 5.2); g.stroke();
  }

  // The spool: a white ring with six drive teeth, plus one red and two grey marks so the turning is easy to see.
  hub(cx, a, blur) {
    const g = this.g;
    g.save(); g.translate(cx, CY); g.rotate(a);
    const ring = g.createRadialGradient(-2, -2, 2, 0, 0, HUB);
    ring.addColorStop(0, '#fbf8ee'); ring.addColorStop(1, '#cfc8b4');
    g.fillStyle = ring; g.beginPath(); g.arc(0, 0, HUB, 0, 7); g.fill();
    g.fillStyle = '#07090a'; g.beginPath(); g.arc(0, 0, 5.4, 0, 7); g.fill();
    g.fillStyle = '#e9e3d1';
    for (let i = 0; i < 6; i++) {
      g.rotate(Math.PI / 3);
      g.beginPath(); g.moveTo(5.6, -1.05); g.lineTo(3.3, -0.7); g.lineTo(3.3, 0.7); g.lineTo(5.6, 1.05); g.closePath(); g.fill();
    }
    g.globalAlpha = 1 - blur * 0.6;
    g.fillStyle = '#b8402f'; g.beginPath(); g.arc(8.3, 0, 1.15, 0, 7); g.fill();
    g.fillStyle = '#8f8a7a';
    for (const an of [2.094, 4.189]) { g.beginPath(); g.arc(Math.cos(an) * 8.3, Math.sin(an) * 8.3, 0.8, 0, 7); g.fill(); }
    g.globalAlpha = 1;
    if (blur > 0.15) {   // smear the marks into a ring while winding fast
      g.strokeStyle = `rgba(150,120,105,${0.35 * blur})`; g.lineWidth = 1.6; g.beginPath(); g.arc(0, 0, 8.3, 0, 7); g.stroke();
    }
    g.restore();
    g.strokeStyle = 'rgba(0,0,0,0.35)'; g.lineWidth = 0.3; g.beginPath(); g.arc(cx, CY, HUB, 0, 7); g.stroke();
  }
}
