// Panel controls: knob, fader, slide switch and key. Each works with mouse,
// touch, scroll wheel and keyboard, and shows its value while being adjusted.

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const k in attrs || {}) {
    const v = attrs[k];
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid);
  return el;
}

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
let tipEl = null, tipTimer = 0;
function tip(el, text) {
  tipEl = tipEl || document.getElementById('tip');
  if (!tipEl) return;
  const r = el.getBoundingClientRect();
  tipEl.textContent = text;
  tipEl.style.left = clamp(r.left + r.width / 2, 40, innerWidth - 40) + 'px';
  tipEl.style.top = Math.max(28, r.top - 6) + 'px';
  tipEl.classList.add('on');
  clearTimeout(tipTimer);
}
function tipOff(delay) { clearTimeout(tipTimer); tipTimer = setTimeout(() => tipEl && tipEl.classList.remove('on'), delay || 0); }

let toastTimer = 0;
export function toast(text, ms) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), ms || 5000);
}

// Shared behaviour for anything with a continuous value.
function continuous(el, o, render, dragScale) {
  const range = o.max - o.min, def = o.def === undefined ? o.value : o.def;
  let v = o.value, raw = v, lastDown = 0;
  const fmt = o.fmt || (x => x.toFixed(2));
  function apply(nv, fire, fine) {
    nv = clamp(nv, o.min, o.max);
    if (o.detent !== undefined && !fine && Math.abs(nv - o.detent) < range * 0.025) nv = o.detent;
    const changed = nv !== v;
    v = nv;
    render(v, (v - o.min) / range);
    el.setAttribute('aria-valuenow', String(Math.round(v * 100) / 100));
    el.setAttribute('aria-valuetext', fmt(v));
    if (fire && changed) o.onInput(v);
  }
  el.setAttribute('role', 'slider');
  el.setAttribute('tabindex', '0');
  el.setAttribute('aria-label', o.aria || o.label || '');
  el.setAttribute('aria-valuemin', o.min);
  el.setAttribute('aria-valuemax', o.max);
  el.addEventListener('pointerdown', e => {
    if (e.button) return;
    e.preventDefault();
    el.focus({ preventScroll: true });
    const now = performance.now();
    if (now - lastDown < 320) { raw = def; apply(def, true, true); tip(el, fmt(v)); tipOff(700); lastDown = 0; return; }
    lastDown = now;
    el.setPointerCapture(e.pointerId);
    const y0 = e.clientY, r0 = raw = v, scale = dragScale();
    el.classList.add('adjusting');
    tip(el, fmt(v));
    const move = ev => {
      if (ev.pointerId !== e.pointerId) return;
      raw = r0 + (y0 - ev.clientY) / scale * range * (ev.shiftKey ? 0.25 : 1);
      apply(raw, true, ev.shiftKey);
      tip(el, fmt(v));
    };
    const up = ev => {
      if (ev.pointerId !== e.pointerId) return;
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.classList.remove('adjusting');
      tipOff(500);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  });
  el.addEventListener('wheel', e => {
    e.preventDefault();
    apply(v - Math.sign(e.deltaY) * range / (e.shiftKey ? 200 : 50), true, e.shiftKey);
    tip(el, fmt(v)); tipOff(700);
  }, { passive: false });
  el.addEventListener('keydown', e => {
    const step = range / (e.shiftKey ? 200 : 40);
    let nv = null;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') nv = v + step;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') nv = v - step;
    else if (e.key === 'Home' || e.key === 'Delete' || e.key === 'Backspace') nv = def;
    if (nv === null) return;
    e.preventDefault(); e.stopPropagation();
    apply(nv, true, true);
    tip(el, fmt(v)); tipOff(900);
  });
  el.addEventListener('contextmenu', e => e.preventDefault());
  apply(v, false, true);
  return { el, set: nv => apply(nv, false, true), get value() { return v; } };
}

export function knob(o) {
  const cap = h('div', { class: 'cap' });
  const el = h('div', { class: 'ctl knob ' + (o.cls || '') }, h('div', { class: 'dial' }, cap), o.label ? h('span', { class: 'lbl', text: o.label }) : null);
  return continuous(el, o, (v, t) => { cap.style.transform = `rotate(${-135 + 270 * t}deg)`; }, () => 170);
}

export function fader(o) {
  const slot = h('div', { class: 'slot' }, h('div', { class: 'fcap' }));
  const el = h('div', { class: 'ctl fader ' + (o.cls || '') }, h('div', { class: 'scale' }), slot, o.label ? h('span', { class: 'lbl', text: o.label }) : null);
  return continuous(el, o, (v, t) => { el.style.setProperty('--t', t.toFixed(4)); }, () => Math.max(60, slot.clientHeight - 30));
}

// Slide switch. positions: array of labels; orient: 'h' or 'v'.
export function sw(o) {
  const n = o.positions.length;
  let v = o.value;
  const nub = h('div', { class: 'nub' });
  const slot = h('div', { class: 'swslot' }, nub);
  const labels = o.positions.map((p, i) => h('span', { class: 'pos', text: p, 'data-i': i }));
  const el = h('div', { class: `ctl sw sw-${o.orient || 'h'} sw-${n} ` + (o.cls || ''), role: 'slider', tabindex: 0, 'aria-label': o.aria || o.label || '', 'aria-valuemin': 0, 'aria-valuemax': n - 1 },
    o.label ? h('span', { class: 'lbl', text: o.label }) : null,
    h('div', { class: 'swbody' }, h('div', { class: 'poslbls' }, labels), slot));
  function apply(nv, fire) {
    nv = clamp(Math.round(nv), 0, n - 1);
    const changed = nv !== v;
    v = nv;
    el.style.setProperty('--i', v);
    el.setAttribute('aria-valuenow', v);
    el.setAttribute('aria-valuetext', o.positions[v]);
    labels.forEach((l, i) => l.classList.toggle('sel', i === v));
    if (fire && changed) o.onInput(v);
  }
  const fromPoint = e => {
    const r = slot.getBoundingClientRect();
    const t = o.orient === 'v' ? (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width;
    return clamp(Math.floor(t * n), 0, n - 1);
  };
  slot.addEventListener('pointerdown', e => {
    if (e.button) return;
    e.preventDefault();
    el.focus({ preventScroll: true });
    slot.setPointerCapture(e.pointerId);
    apply(fromPoint(e), true);
    const move = ev => { if (ev.pointerId === e.pointerId) apply(fromPoint(ev), true); };
    const up = ev => {
      if (ev.pointerId !== e.pointerId) return;
      slot.removeEventListener('pointermove', move); slot.removeEventListener('pointerup', up); slot.removeEventListener('pointercancel', up);
    };
    slot.addEventListener('pointermove', move); slot.addEventListener('pointerup', up); slot.addEventListener('pointercancel', up);
  });
  labels.forEach((l, i) => l.addEventListener('click', () => { el.focus({ preventScroll: true }); apply(i, true); }));
  el.addEventListener('keydown', e => {
    const fwd = e.key === 'ArrowRight' || e.key === 'ArrowDown', back = e.key === 'ArrowLeft' || e.key === 'ArrowUp';
    if (!fwd && !back) return;
    e.preventDefault(); e.stopPropagation();
    apply(v + (fwd ? 1 : -1), true);
  });
  apply(v, false);
  return { el, set: nv => apply(nv, false), get value() { return v; } };
}

// Momentary key. down/up fire on press and release. With latch, the key stays
// "held" for a moment after release so a second key can be pressed with one finger or a mouse.
export function keyBtn(o) {
  const lamp = o.lamp ? h('span', { class: 'lamp ' + o.lamp }) : null;
  const el = h('button', { class: 'key ' + (o.cls || ''), type: 'button', 'aria-label': o.aria || o.label },
    lamp, o.glyph ? h('span', { class: 'glyph', text: o.glyph, 'aria-hidden': 'true' }) : null, h('span', { class: 'klbl', text: o.label }));
  let pressed = false, timer = 0;
  const release = () => { el.classList.remove('held'); if (o.up) o.up(); };
  const down = () => {
    if (pressed) return;
    pressed = true;
    clearTimeout(timer);
    const wasHeld = el.classList.contains('held');
    el.classList.add('down', 'held');
    if (!wasHeld && o.down) o.down();
  };
  const up = () => {
    if (!pressed) return;
    pressed = false;
    el.classList.remove('down');
    if (o.latch) timer = setTimeout(release, o.latch); else release();
  };
  el.addEventListener('pointerdown', e => { if (e.button) return; e.preventDefault(); el.setPointerCapture(e.pointerId); down(); });
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('keydown', e => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); e.stopPropagation(); down(); } });
  el.addEventListener('keyup', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); up(); } });
  el.addEventListener('contextmenu', e => e.preventDefault());
  return { el, lamp, isHeld: () => el.classList.contains('held') };
}
