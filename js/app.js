// Builds the faceplate, connects every control to the engine, and keeps the session saved.

import { Engine } from './engine.js';
import { store } from './store.js';
import { defaultParams, IN_MIC, IN_TAPE, FN_DIRECT, FN_SAFE, NR_OFF, midFreq } from './dsp/machine.js';
import { tapeLength, formatCounter, LEADER, CASSETTES, TAPE_RATE, speedFactor } from './core/tape.js';
import { h, knob, fader, sw, keyBtn, toast } from './ui/controls.js';
import { Display } from './ui/display.js';
import { Cassette } from './ui/cassette.js';
import { makeDemoTape } from './demo.js';
import { renderMixdown, packCassette, unpackCassette, decodeToMono, saveBlob } from './io.js';

const $ = s => document.querySelector(s);
const body = document.body;
const engine = new Engine();
const TYPE_NAMES = { C46: 'C-46', C60: 'C-60', C90: 'C-90' };

// ---------------------------------------------------------------- session
function freshSession() {
  const p = defaultParams();
  const pans = [0, -0.15, -0.6, 0.6];
  p.ch.forEach((c, i) => { c.input = IN_TAPE; c.fader = 7.5; c.pan = pans[i]; });
  return { v: 1, p, tape: { type: 'C60', pos: LEADER, zero: LEADER }, ui: { sel: 0, tab: 'mix' }, lat: {}, demo: true, hadAudio: false, realWind: false };
}
let S = store.loadSession();
if (!S || S.v !== 1 || !S.p || !S.tape) S = freshSession();
S.p = { ...defaultParams(), ...S.p, power: false, micCh: -1, fileCh: -1 };

let powered = false, tapeLoaded = false, hasAudio = false, interrupted = false, showMemo = null;
let statusText = '', statusUntil = 0, saveTimer = 0, storageWarned = false, wakeLock = null, lastMode = 'stop';
let micChoice = 0, fileChoice = 1;

function currentLatency() {
  if (!engine.mic) return 0;
  const L = S.lat[engine.mic.label] || {};
  return Math.max(0, (L.cal != null ? L.cal : engine.estimateLatency()) + (L.off || 0) / 1000);
}
function save() {
  if (engine.snap && tapeLoaded) { S.tape.pos = engine.snap.pos; S.tape.zero = engine.snap.zero; }
  if (!store.saveSession(S) && !storageWarned) { storageWarned = true; toast('Settings cannot be saved in this browser mode. They will reset when the page closes.'); }
}
function push() {
  S.p.latency = currentLatency();
  S.p.windSeconds = S.realWind ? 120 * CASSETTES[S.tape.type] / CASSETTES.C60 : 20;
  engine.setParams(S.p);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 400);
}
function setStatus(text, ms) { statusText = text; statusUntil = performance.now() + (ms || 2000); }

function confirmBox(text, yes) {
  const d = $('#dlg');
  $('#dlgText').textContent = text;
  $('#dlgYes').textContent = yes || 'OK';
  return new Promise(resolve => {
    const done = v => { d.close(); $('#dlgYes').onclick = $('#dlgNo').onclick = d.oncancel = null; resolve(v); };
    $('#dlgYes').onclick = () => done(true);
    $('#dlgNo').onclick = () => done(false);
    d.oncancel = e => { e.preventDefault(); done(false); };
    d.showModal();
  });
}

// ---------------------------------------------------------------- sound of the keys
function clunk(loud) {
  const ctx = engine.ctx;
  if (!ctx || !powered || ctx.state !== 'running') return;
  const n = Math.round(ctx.sampleRate * 0.035), buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3);
  const src = ctx.createBufferSource(), lp = ctx.createBiquadFilter(), g = ctx.createGain();
  src.buffer = buf; lp.type = 'lowpass'; lp.frequency.value = loud ? 500 : 1100; g.gain.value = loud ? 0.5 : 0.22;
  src.connect(lp).connect(g).connect(ctx.destination);
  src.start();
}
function key(k, quiet) {
  if (!powered) { toast('The machine is off. Press POWER first.'); return false; }
  engine.key(k);
  if (!quiet) clunk();
  return true;
}

// ---------------------------------------------------------------- faceplate
const dB = max => v => (v >= 0 ? '+' : '−') + Math.abs(v * max).toFixed(1) + ' dB';
const ten = v => (v * 10).toFixed(1);
const hz = v => { const f = midFreq(v); return f >= 1000 ? (f / 1000).toFixed(1) + ' kHz' : Math.round(f) + ' Hz'; };
const panFmt = v => (Math.abs(v) < 0.01 ? 'Centre' : (v < 0 ? 'L ' : 'R ') + Math.round(Math.abs(v) * 100));

function buildMixer() {
  const mixer = $('#mixer');
  const strips = [];
  const sel = h('div', { class: 'chsel' }, ['1', '2', '3', '4', 'MON'].map((n, i) =>
    h('button', { type: 'button', class: 'selbtn', text: n, 'aria-label': i < 4 ? 'Show channel ' + n + ' controls' : 'Show monitor controls', onclick: () => selectStrip(i) })));
  mixer.append(sel);

  for (let c = 0; c < 4; c++) {
    const ch = S.p.ch[c];
    const K = (prop, label, cls, o) => knob({ label, cls, value: ch[prop], onInput: v => { ch[prop] = v; push(); }, ...o, aria: `Channel ${c + 1} ${o.aria || label}` }).el;
    inputSw[c] = sw({ label: 'INPUT', aria: `Channel ${c + 1} input`, positions: ['MIC/LINE', 'OFF', 'TAPE'], value: ch.input, onInput: v => { ch.input = v; inputChanged(v); push(); } });
    const knobs = h('div', { class: 'knobs' },
      K('trim', 'TRIM', 'k-trim', { min: 0, max: 1, def: 0.3, fmt: v => '+' + Math.round(v * 40) + ' dB' }),
      inputSw[c].el,
      K('hi', 'EQ HIGH', 'k-eq', { min: -1, max: 1, def: 0, detent: 0, fmt: dB(10) }),
      K('midF', 'MID FREQ', 'k-mid', { min: 0, max: 1, def: 0.5, fmt: hz }),
      K('mid', 'MID', 'k-eq', { min: -1, max: 1, def: 0, detent: 0, fmt: dB(12), aria: 'mid gain' }),
      K('lo', 'LOW', 'k-eq', { min: -1, max: 1, def: 0, detent: 0, fmt: dB(10) }),
      K('fx1', 'EFFECT 1', 'k-fx', { min: 0, max: 1, def: 0, fmt: ten }),
      K('fx2', 'EFF 2 / TAPE CUE', 'k-fx', { min: 0, max: 1, def: 0.7, fmt: ten, aria: 'effect 2 or tape cue' }),
      K('pan', 'PAN', 'k-pan', { min: -1, max: 1, def: 0, detent: 0, fmt: panFmt }));
    const f = fader({ label: String(c + 1), aria: `Channel ${c + 1} fader`, min: 0, max: 10, value: ch.fader, def: 7.5, fmt: v => v.toFixed(1), onInput: v => { ch.fader = v; push(); } });
    chFader[c] = f;
    const strip = h('div', { class: 'strip' }, knobs, f.el);
    strips.push(strip); mixer.append(strip);
  }

  const P = S.p;
  const monKnobs = h('div', { class: 'knobs' },
    h('div', { class: 'grp', text: 'FX RETURN 7-8' }),
    knob({ label: 'LEVEL', cls: 'k-lvl', aria: 'Effects return level', min: 0, max: 1, value: P.ret.level, def: 0, fmt: ten, onInput: v => { P.ret.level = v; push(); } }).el,
    sw({ label: 'ASSIGN', aria: 'Effects return assign', positions: ['L-R', 'OFF', 'MON'], value: P.ret.assign, onInput: v => { P.ret.assign = v; push(); } }).el,
    h('div', { class: 'grp', text: 'MONITOR SELECT' }),
    sw({ label: 'LINE OUT', aria: 'Monitor line out', positions: ['L-R', 'MONO', 'OFF'], value: P.lineOut, onInput: v => { P.lineOut = v; push(); } }).el,
    sw({ label: 'EFFECT / CUE', aria: 'Monitor effect or cue', positions: ['EFF 1', 'EFF 2/CUE', 'OFF'], value: P.effCue, onInput: v => { P.effCue = v; push(); } }).el,
    knob({ label: 'LEVEL', cls: 'k-lvl', aria: 'Monitor level', min: 0, max: 1, value: P.monLevel, def: 0.6, fmt: ten, onInput: v => { P.monLevel = v; push(); } }).el,
    sw({ label: 'SEND 2 IS', aria: 'Effect 2 or tape cue', positions: ['EFFECT 2', 'TAPE CUE'], value: P.cueSw, onInput: v => { P.cueSw = v; push(); } }).el);
  const mf = fader({ label: 'MASTER', cls: 'master', aria: 'Master fader', min: 0, max: 10, value: P.master, def: 7.5, fmt: v => v.toFixed(1), onInput: v => { P.master = v; push(); } });
  const mstrip = h('div', { class: 'strip mon' }, monKnobs, mf.el);
  strips.push(mstrip); mixer.append(mstrip);

  function selectStrip(i) {
    S.ui.sel = i;
    strips.forEach((s, k) => s.classList.toggle('sel', k === i));
    [...sel.children].forEach((b, k) => b.setAttribute('aria-pressed', k === i));
  }
  selectStrip(S.ui.sel || 0);
}

let warnedPhones = false;
function inputChanged(v) {
  if (v === IN_MIC && engine.mic && !warnedPhones) {
    warnedPhones = true;
    toast('Wear headphones while a microphone channel is on MIC/LINE. Through speakers the microphone hears itself and howls.', 8000);
  }
}

// TRK n on DIRECT records channel n. For the track meter to show the player's level before
// recording, the source has to be plugged into that channel, the channel has to listen to it
// (INPUT on MIC/LINE) and its fader has to be up. TAPE or OFF can never feed a DIRECT track,
// so those two are set for the user; a missing or misplaced microphone is explained.
function readyChannel(t) {
  const P = S.p, ch = P.ch[t], n = t + 1;
  if (P.recFn[t] !== FN_DIRECT || !powered) return;
  const micHere = engine.mic && P.micCh === t, fileHere = P.fileCh === t;
  if (!micHere && !fileHere) {
    toast(engine.mic
      ? `The microphone is plugged into channel ${P.micCh + 1}, but TRK ${n} records channel ${n}. Move it to channel ${n} in Setup, or record on TRK ${P.micCh + 1}.`
      : `TRK ${n} records channel ${n}, and nothing is plugged into it yet. Connect the microphone to channel ${n} in Setup, then meter ${n} will show your level.`, 9000);
    return;
  }
  const did = [];
  if (ch.input !== IN_MIC) { ch.input = IN_MIC; inputSw[t].set(IN_MIC); did.push('INPUT set to MIC/LINE'); }
  if (ch.fader < 1) { ch.fader = 7.5; chFader[t].set(7.5); did.push('fader raised to 7.5'); }
  push();
  toast(`${did.length ? `Channel ${n}: ${did.join(' and ')}. ` : ''}Play or sing now: meter ${n} shows your level before you record. Turn TRIM until it peaks around 0.`, 8000);
}

const inputSw = [], chFader = [];
async function armChanged(v, t) {
  if (v === FN_SAFE) return;
  readyChannel(t);
  if (!store.available) { toast('This browser is not letting the app save audio. Anything you record will be lost when the page closes.', 8000); return; }
  const sp = await store.space();
  if (sp && sp.free < 40e6) toast('Storage is almost full (' + Math.round(sp.free / 1e6) + ' MB left). Free some space before recording, or the take may not be saved.', 9000);
}

let recKey, playKey, memoKey, clickKey, tempoKnob, clickVolKnob;
function buildRecorder() {
  const tc = $('#trackctl'), P = S.p;
  const fnWrap = h('div', { class: 'recfn' });
  for (let t = 0; t < 4; t++)
    fnWrap.append(sw({ label: 'TRK ' + (t + 1), aria: `Track ${t + 1} record function`, orient: 'v', positions: ['DIRECT', 'SAFE', t & 1 ? 'BUSS R' : 'BUSS L'], value: P.recFn[t], onInput: v => { P.recFn[t] = v; push(); armChanged(v, t); } }).el);
  tc.append(h('div', { class: 'grpbox' }, fnWrap, h('div', { class: 'grp', text: 'RECORD FUNCTION' })),
    sw({ label: 'TAPE SPEED', orient: 'v', positions: ['HIGH', 'NORMAL'], value: P.speed === 'high' ? 0 : 1, onInput: v => {
      P.speed = v ? 'normal' : 'high'; push();
      if (engine.snap && engine.snap.mode !== 'stop') toast('The speed will change when the tape stops.');
    } }).el);

  const loc = $('#locate');
  const btn = (label, k, cls) => keyBtn({ label, cls: 'small ' + (cls || ''), down: () => key(k) }).el;
  memoKey = keyBtn({ label: 'MEMO IN', cls: 'small', latch: 1500, down: () => key('', true) });
  const locBtn = n => {
    let timer = 0, acted = false;
    return keyBtn({ label: 'LOC ' + n, cls: 'small', down: () => {
      acted = false;
      if (!powered) { key(''); acted = true; return; }
      if (memoKey.isHeld()) { key('memo' + n); setStatus('MEMO ' + n + ' STORED'); acted = true; return; }
      timer = setTimeout(() => { showMemo = n - 1; acted = true; }, 500);
    }, up: () => { clearTimeout(timer); showMemo = null; if (!acted) key('loc' + n); } }).el;
  };
  clickKey = keyBtn({ label: 'CLICK', cls: 'small', lamp: 'green', aria: 'Metronome click on or off', down: () => {
    P.clickOn = !P.clickOn; push();
    if (powered) setStatus(P.clickOn ? 'CLICK ' + P.bpm + ' BPM' : 'CLICK OFF');
  } });
  const tempoRead = h('output', { class: 'bpmread', 'aria-label': 'Tempo in beats per minute', text: P.bpm });
  tempoKnob = knob({ label: 'TEMPO', cls: 'k-tempo', aria: 'Metronome tempo', min: 40, max: 240, value: P.bpm, def: 96, fmt: v => Math.round(v) + ' BPM', onInput: v => {
    const b = Math.round(v);
    tempoRead.textContent = b;
    if (b === P.bpm) return;
    P.bpm = b; push();
    if (ui.bpm) ui.bpm.value = b;
  } });
  clickVolKnob = knob({ label: 'CLICK VOL', cls: 'k-tempo k-cvol', aria: 'Metronome click volume', min: 0, max: 1, value: P.clickLevel, def: 0.6, fmt: v => Math.round(v * 100) + ' %', onInput: v => {
    P.clickLevel = v; push();
    if (ui.clickLevel) ui.clickLevel.value = v;
  } });
  loc.append(
    h('div', { class: 'btngrid' },
      btn('REHEARSAL', 'rehearsal'), btn('AUTO PUNCH', 'auto'), btn('CLEAR', 'clear'), clickKey.el, btn('COUNTER RESET', 'reset'),
      locBtn(1), locBtn(2), memoKey.el, btn('REPEAT', 'repeat'), btn('RTZ', 'rtz')),
    h('div', { class: 'knobrow' }, clickVolKnob.el, h('div', { class: 'tempo' }, h('div', { class: 'bpmbox' }, tempoRead, h('span', { text: 'BPM' })), tempoKnob.el),
    knob({ label: 'PITCH CONTROL', cls: 'k-pitch', min: -1, max: 1, value: P.pitch, def: 0, detent: 0, fmt: v => (v >= 0 ? '+' : '−') + Math.abs(v * 12).toFixed(1) + ' %', onInput: v => { P.pitch = v; push(); } }).el));

  const tr = $('#transport');
  recKey = keyBtn({ label: 'RECORD', glyph: '●', cls: 'k-rec', lamp: 'red', latch: 1500, aria: 'Record. Hold and press Play to record', down: () => key('recDown'), up: () => { if (powered) engine.key('recUp'); } });
  playKey = keyBtn({ label: 'PLAY', glyph: '▶', lamp: 'green', down: () => key('play') });
  tr.append(
    keyBtn({ label: 'REW', glyph: '◀◀', down: () => key('rew') }).el,
    keyBtn({ label: 'F FWD', glyph: '▶▶', down: () => key('ff') }).el,
    keyBtn({ label: 'STOP', glyph: '■', down: () => key('stop') }).el,
    playKey.el, recKey.el);
}

// ---------------------------------------------------------------- rear panel and setup
const ui = {};
function buildSetup() {
  const P = S.p;
  const opt = (v, t, sel) => h('option', { value: v, text: t, selected: sel });
  const chOpts = cur => [1, 2, 3, 4].map(n => opt(n - 1, 'Channel ' + n, n - 1 === cur));
  ui.micCh = h('select', { id: 'micCh', onchange: () => { micChoice = +ui.micCh.value; if (engine.mic) { P.micCh = micChoice; push(); readyChannel(micChoice); } } }, chOpts(micChoice));
  ui.micBar = h('i');
  ui.micLevel = h('div', { class: 'miclevel', id: 'micLevel', hidden: true, role: 'img', 'aria-label': 'Microphone signal level' }, ui.micBar);
  ui.micLevelNote = h('p', { class: 'note', id: 'micLevelNote', hidden: true, text: 'This bar shows the raw microphone signal, before any channel settings. If it moves when you make a sound, the microphone is working.' });
  ui.micDev = h('select', { id: 'micDev', hidden: true, onchange: () => connectMic(ui.micDev.value) });
  ui.micBtn = h('button', { type: 'button', id: 'micBtn', text: 'Connect microphone', onclick: () => (engine.mic ? disconnectMic() : connectMic()) });
  ui.micInfo = h('p', { class: 'note', id: 'micInfo', text: 'No microphone connected.' });
  ui.fileCh = h('select', { id: 'fileCh', onchange: () => { fileChoice = +ui.fileCh.value; if (P.fileCh >= 0) { P.fileCh = fileChoice; push(); } } }, chOpts(fileChoice));
  ui.file = h('input', { type: 'file', id: 'fileIn', accept: 'audio/*,.wav,.mp3,.m4a,.aac,.aif,.aiff,.caf,.flac,.ogg', onchange: importFile });
  ui.fileInfo = h('p', { class: 'note', id: 'fileInfo', text: 'No audio file plugged in.' });
  ui.fileOut = h('button', { type: 'button', id: 'fileOut', text: 'Unplug file', hidden: true, onclick: () => { engine.setFile(null); P.fileCh = -1; push(); ui.fileInfo.textContent = 'No audio file plugged in.'; ui.fileOut.hidden = true; ui.file.value = ''; } });
  ui.latInfo = h('p', { class: 'note', id: 'latInfo' });
  ui.latOff = h('input', { type: 'range', id: 'latOff', min: -100, max: 300, step: 5, value: 0, oninput: () => { if (!engine.mic) return; (S.lat[engine.mic.label] = S.lat[engine.mic.label] || {}).off = +ui.latOff.value; push(); showLatency(); } });
  ui.type = h('select', { id: 'tapeType' }, Object.keys(CASSETTES).map(k => opt(k, `${TYPE_NAMES[k]} (${CASSETTES[k] / 60} min at High, ${CASSETTES[k] / 30} at Normal)`, k === S.tape.type)));
  ui.cond = h('select', { id: 'tapeCond', onchange: () => { P.condition = +ui.cond.value; push(); } }, ['New', 'Used', 'Worn'].map((t, i) => opt(i, t, i === P.condition)));
  ui.wind = h('input', { type: 'checkbox', id: 'realWind', checked: S.realWind, onchange: () => { S.realWind = ui.wind.checked; push(); } });
  ui.cassIn = h('input', { type: 'file', id: 'cassIn', accept: '.lq4,application/octet-stream', onchange: loadCassetteFile });
  ui.mix = h('button', { type: 'button', id: 'mixBtn', text: 'Mix down to WAV', onclick: exportMix });
  ui.mixInfo = h('p', { class: 'note', id: 'mixInfo' });
  ui.space = h('p', { class: 'note', id: 'spaceInfo' });
  ui.bpm = h('input', { type: 'number', id: 'bpm', min: 40, max: 240, step: 1, inputmode: 'numeric', value: P.bpm, onchange: () => {
    const b = Math.max(40, Math.min(240, Math.round(+ui.bpm.value) || 96));
    ui.bpm.value = b; tempoKnob.set(b);
    P.bpm = b; push();
    document.querySelector('.bpmread').textContent = b;
  } });
  ui.clickLevel = h('input', { type: 'range', id: 'clickLevel', min: 0, max: 1, step: 0.05, value: P.clickLevel, oninput: () => { P.clickLevel = +ui.clickLevel.value; clickVolKnob.set(P.clickLevel); push(); } });
  ui.clickBeats = h('select', { id: 'clickBeats', onchange: () => { P.clickBeats = +ui.clickBeats.value; push(); } },
    [[0, 'No accent'], [2, 'Every 2 beats'], [3, 'Every 3 beats'], [4, 'Every 4 beats'], [6, 'Every 6 beats']].map(([v, t]) => opt(v, t, v === P.clickBeats)));
  const field = (label, control, id) => h('label', { class: 'field', for: id || control.id }, h('span', { text: label }), control);

  $('#setup').append(
    h('h2', { text: 'Rear panel and setup' }),
    h('section', {}, h('h3', { text: 'Inputs' }),
      field('Microphone plugged into', ui.micCh), ui.micBtn, ui.micDev, ui.micInfo, ui.micLevel, ui.micLevelNote,
      field('Audio file plugged into', ui.fileCh), field('Choose audio file', ui.file), ui.fileOut, ui.fileInfo,
      h('p', { class: 'note', text: 'A plugged-in file plays from its beginning each time the tape starts. Set the channel to MIC/LINE to hear or record it.' })),
    h('section', {}, h('h3', { text: 'Metronome' }),
      field('Tempo (beats per minute)', ui.bpm), field('Click volume', ui.clickLevel), field('Accent', ui.clickBeats),
      h('p', { class: 'note', text: 'Switch it on with the CLICK key. The click is locked to the tape: beat 1 is where the tape leader ends, so it falls in the same places on every pass and follows the pitch control and tape speed. It is heard in the headphones only and is never recorded or mixed down. Wear headphones, or the microphone will pick it up.' })),
    h('section', {}, h('h3', { text: 'Noise reduction' }),
      sw({ label: 'NR', aria: 'Noise reduction', positions: ['ON', 'SYNC', 'OFF'], value: P.nr, onInput: v => { P.nr = v; push(); } }).el,
      h('p', { class: 'note', text: 'ON for normal use. SYNC leaves track 4 untreated. A tape recorded with it on must be played with it on.' })),
    h('section', {}, h('h3', { text: 'Cassette' }),
      field('Tape length', ui.type),
      h('div', { class: 'row' },
        h('button', { type: 'button', id: 'blankBtn', text: 'Insert blank cassette', onclick: insertBlank }),
        h('button', { type: 'button', id: 'demoBtn', text: 'Insert demo cassette', onclick: insertDemo })),
      field('Tape condition', ui.cond),
      h('label', { class: 'check', for: 'realWind' }, ui.wind, h('span', { text: 'Wind at real speed (about 2 minutes end to end)' })),
      h('div', { class: 'row' },
        h('button', { type: 'button', id: 'cassSave', text: 'Save cassette to a file', onclick: saveCassetteFile }),
        field('Load cassette file', ui.cassIn)),
      ui.space),
    h('section', {}, h('h3', { text: 'Mixdown' }), ui.mix, ui.mixInfo),
    h('section', {}, h('h3', { text: 'Recording delay' }), ui.latInfo, field('Fine adjustment (ms)', ui.latOff),
      h('button', { type: 'button', id: 'calBtn', text: 'Measure with speakers', onclick: calibrate }),
      h('p', { class: 'note', text: 'Sound takes a moment to get out of the speakers and back in through the microphone. The app shifts each take back by this amount so overdubs line up. To measure it, unplug headphones, turn the volume up and keep the room quiet.' })),
    h('section', {}, h('h3', { text: 'First recording' }),
      h('ol', { class: 'steps' }, [
        'Press POWER, then PLAY to hear the demo cassette. Each channel is set to TAPE so its fader mixes one track.',
        'Insert a blank cassette, connect the microphone to channel 1 and put on headphones.',
        'Set channel 1 INPUT to MIC/LINE, fader near 7. Turn TRIM up until meter 1 peaks around 0.',
        'Set TRK 1 to DIRECT. Its light blinks: the track is ready.',
        'Hold RECORD and press PLAY. Press STOP when you are done, then set TRK 1 back to SAFE.',
        'Press RTZ, set channel 1 INPUT to TAPE and press PLAY to listen.',
        'For the next part, record onto TRK 2 and turn up channel 1 TAPE CUE (with EFFECT/CUE on EFF 2/CUE) to hear track 1 while you play.',
      ].map(t => h('li', { text: t })))),
    h('section', {}, h('h3', { text: 'Keyboard' }), h('p', { class: 'note', text: 'Space: play or stop. Hold R and press Space: record. R while playing: punch in. Arrow keys adjust the focused control; double-click or Home resets it.' })));
  showLatency(); updateMixInfo(); updateSpace();
}

function showLatency() {
  if (!ui.latInfo) return;
  if (!engine.mic) { ui.latInfo.textContent = 'Connect a microphone to see the delay being corrected.'; ui.latOff.disabled = true; return; }
  const L = S.lat[engine.mic.label] || {};
  ui.latOff.disabled = false;
  ui.latOff.value = L.off || 0;
  ui.latInfo.textContent = `Correcting ${Math.round(currentLatency() * 1000)} ms for "${engine.mic.label}" (${L.cal != null ? 'measured' : 'estimated'}${L.off ? ', adjusted ' + (L.off > 0 ? '+' : '') + L.off + ' ms' : ''}).`;
}
function updateMixInfo() {
  if (!ui.mix) return;
  ui.mix.disabled = !hasAudio || !powered;
  ui.mixInfo.textContent = !powered ? 'Power on to mix down.' : hasAudio ? 'Plays the tape through the mixer as it is set now and saves the stereo result.' : 'Nothing to mix yet: the tape is blank.';
}
async function updateSpace() {
  if (!ui.space) return;
  const sp = await store.space();
  ui.space.textContent = !store.available ? 'This browser is not allowing saved audio.' : sp ? `Storage: ${(sp.used / 1e6).toFixed(0)} MB used, ${sp.free > 2e9 ? 'plenty' : (sp.free / 1e6).toFixed(0) + ' MB'} free.` : '';
}

function micError(e) {
  const tail = ' Your tape is unchanged. You can also bring sound in with "Choose audio file".';
  switch (e && e.name) {
    case 'NotAllowedError': case 'SecurityError': return 'Microphone access was blocked. Allow the microphone for this site in the browser settings, then try again.' + tail;
    case 'NotFoundError': case 'OverconstrainedError': return 'No microphone was found on this device.' + tail;
    case 'NotReadableError': case 'AbortError': return 'The microphone could not be started. Another app may be using it.' + tail;
    case 'InsecureContext': return 'The microphone only works on a secure (https) address or on localhost.' + tail;
    default: return 'The microphone could not be connected (' + ((e && e.message) || 'unknown reason') + ').' + tail;
  }
}
async function connectMic(deviceId) {
  if (!powered) { toast('Power on first, then connect the microphone.'); return; }
  try {
    const m = await engine.plugMic(deviceId);
    S.p.micCh = micChoice;
    push();
    readyChannel(micChoice);
    ui.micBtn.textContent = 'Disconnect microphone';
    ui.micInfo.textContent = `Connected: ${m.label}. Wear headphones before switching the channel to MIC/LINE.`;
    const devs = await engine.microphones();
    ui.micDev.replaceChildren(...devs.map(d => h('option', { value: d.deviceId, text: d.label || 'Microphone', selected: d.deviceId === m.deviceId })));
    ui.micDev.hidden = devs.length < 2;
    if (/bluetooth|airpods|hands-free|buds/i.test(m.label)) toast('This looks like a Bluetooth microphone. Bluetooth adds a long delay and lowers sound quality while recording. Wired headphones work much better for overdubs.', 10000);
  } catch (e) { toast(micError(e), 10000); }
  showLatency();
}
function disconnectMic() {
  engine.unplugMic();
  S.p.micCh = -1; push();
  ui.micBtn.textContent = 'Connect microphone';
  ui.micInfo.textContent = 'No microphone connected.';
  ui.micDev.hidden = true;
  showLatency();
}

async function importFile() {
  const f = ui.file.files[0];
  if (!f) return;
  if (!powered) { toast('Power on first, then choose the file.'); ui.file.value = ''; return; }
  const s = engine.snap, sf = speedFactor(S.p.speed);
  const room = s ? (s.len - Math.max(s.pos, LEADER)) / (TAPE_RATE * sf) : 900;
  ui.fileInfo.textContent = 'Reading ' + f.name + '…';
  try {
    const r = await decodeToMono(f, engine.ctx, Math.max(1, room));
    if (r.silent) { ui.fileInfo.textContent = 'That file is silent, so it was not plugged in.'; return; }
    engine.setFile(r.data);
    S.p.fileCh = fileChoice; push();
    ui.fileOut.hidden = false;
    ui.fileInfo.textContent = `${f.name}: ${Math.round(r.seconds)} s plugged into channel ${fileChoice + 1}.` + (r.trimmed ? ' It is longer than the tape left from here, so the end was cut off.' : '');
  } catch (e) { ui.fileInfo.textContent = e.message; ui.file.value = ''; }
}

function calibrate() {
  if (!engine.mic) { toast('Connect the microphone first.'); return; }
  toast('Measuring: you will hear a few clicks.', 3500);
  engine.calibrate();
}

// ---------------------------------------------------------------- tape handling
async function loadTapeIntoEngine() {
  await store.check();
  const length = tapeLength(S.tape.type);
  let chunks = [];
  if (S.demo) {
    const d = makeDemoTape(length);
    chunks = d.chunks;
    S.tape.pos = S.tape.zero = d.start;
    S.demo = false; S.hadAudio = true;
    if (store.available) try { await store.replaceChunks(chunks); } catch { /* reported when recording */ }
  } else if (store.available) {
    try { chunks = await store.loadChunks(); } catch { chunks = []; }
    if (!chunks.length && S.hadAudio) {
      toast('The saved tape was not found. The browser may have cleared this site’s storage, so the cassette is blank.', 10000);
      S.hadAudio = false;
    }
  }
  hasAudio = chunks.length > 0;
  engine.loadTape(length, chunks, S.tape.pos, S.tape.zero);
  tapeLoaded = true;
}

async function swapTape(type, chunks, pos, hadAudio) {
  if (powered) engine.key('stop');
  S.tape = { type, pos, zero: pos };
  S.hadAudio = hadAudio; S.demo = false;
  hasAudio = chunks.length > 0;
  if (store.available) try { await store.replaceChunks(chunks); } catch { toast('The cassette could not be saved to this device. It will be lost when the page closes.', 8000); }
  ui.type.value = type;
  if (engine.node) { engine.loadTape(tapeLength(type), chunks, pos, pos); tapeLoaded = true; push(); }
  save(); updateMixInfo(); updateSpace();
}
async function insertBlank() {
  if (hasAudio && !(await confirmBox('Insert a blank cassette? The recording on the current cassette will be erased. Save it to a file first if you want to keep it.', 'Insert blank'))) return;
  await swapTape(ui.type.value, [], 0, false);
  toast('Blank ' + TYPE_NAMES[ui.type.value] + ' inserted. The first five seconds are leader and do not record.');
}
async function insertDemo() {
  if (hasAudio && !(await confirmBox('Insert the demo cassette? The recording on the current cassette will be erased.', 'Insert demo'))) return;
  const d = makeDemoTape(tapeLength(ui.type.value));
  await swapTape(ui.type.value, d.chunks, d.start, true);
  toast('Demo cassette inserted. Set the channels to TAPE and press PLAY.');
}
async function saveCassetteFile() {
  if (!powered) { toast('Power on first.'); return; }
  if (!hasAudio) { toast('The cassette is blank, so there is nothing to save.'); return; }
  const copy = await engine.getTape();
  const blob = packCassette(copy, { type: S.tape.type, speed: S.p.speed, nr: S.p.nr });
  await saveBlob(blob, 'larkspur-cassette.lq4');
}
async function loadCassetteFile() {
  const f = ui.cassIn.files[0];
  ui.cassIn.value = '';
  if (!f) return;
  try {
    const { header, chunks } = await unpackCassette(f);
    if (hasAudio && !(await confirmBox('Load this cassette? The recording on the current cassette will be erased.', 'Load cassette'))) return;
    const type = CASSETTES[header.type] ? header.type : 'C60';
    await swapTape(type, chunks, LEADER, chunks.length > 0);
    toast('Cassette loaded. It was recorded at ' + (header.speed === 'normal' ? 'Normal' : 'High') + ' speed.');
  } catch (e) { toast(e.message, 8000); }
}

async function exportMix() {
  if (!powered || !hasAudio) return;
  engine.key('stop');
  ui.mix.disabled = true;
  ui.mixInfo.textContent = 'Mixing down… 0%';
  try {
    const copy = await engine.getTape();
    const r = await renderMixdown(copy, S.p, engine.ctx.sampleRate, f => { ui.mixInfo.textContent = 'Mixing down… ' + Math.round(f * 100) + '%'; });
    if (!r) ui.mixInfo.textContent = 'Nothing to mix: the tape is blank.';
    else if (r.peak < 1e-4) ui.mixInfo.textContent = 'The mix came out silent. Set the channel INPUT switches to TAPE and raise the faders and MASTER, as you would to hear it, then try again.';
    else {
      const how = await saveBlob(r.blob, 'larkspur-mixdown.wav');
      ui.mixInfo.textContent = (how === 'cancelled' ? 'Mixdown ready but not saved.' : `Mixdown saved: ${Math.round(r.seconds)} s.`) + (r.peak > 1 ? ' It clipped: lower the MASTER fader and mix again.' : '');
    }
  } catch (e) { ui.mixInfo.textContent = 'The mixdown failed: ' + e.message; }
  ui.mix.disabled = false;
}

// ---------------------------------------------------------------- power
async function togglePower() {
  const btn = $('#power');
  if (powered) {
    engine.key('stop');
    S.p.power = false; engine.setParams(S.p);
    await engine.flush(); save();
    if (engine.mic) disconnectMic();
    await engine.powerOff();
    powered = false;
    body.classList.remove('on'); btn.setAttribute('aria-pressed', 'false');
    releaseWake(); updateMixInfo();
    return;
  }
  let boot;
  try { boot = engine.powerOn(); } catch (e) { boot = Promise.reject(e); }
  try { await boot; }
  catch (e) {
    toast(e.message === 'unsupported' ? 'This browser cannot run the audio engine. Use a current Chrome, Edge or Safari.' : 'The audio engine could not start: ' + e.message, 10000);
    return;
  }
  if (!tapeLoaded) await loadTapeIntoEngine();
  S.p.power = true; powered = true;
  push();
  body.classList.add('on'); btn.setAttribute('aria-pressed', 'true');
  store.persist(); updateMixInfo(); updateSpace();
}

async function requestWake() {
  try { if (!wakeLock && navigator.wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.onrelease = () => { wakeLock = null; }; } } catch { /* not allowed right now */ }
}
function releaseWake() { if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; } }

// ---------------------------------------------------------------- engine events
engine.on('dirty', list => {
  hasAudio = true; S.hadAudio = true; updateMixInfo();
  if (!store.available) return;
  store.putChunks(list).catch(() => {
    if (!storageWarned) { storageWarned = true; toast('This take could not be saved: storage is full or blocked. It will play until the page closes. Free some space and record again.', 12000); }
  });
});
engine.on('events', evs => {
  for (const e of evs) {
    if (e === 'end') { setStatus('END OF TAPE', 4000); clunk(true); }
    else if (e === 'begin') { setStatus('START OF TAPE'); clunk(true); }
    else if (e.startsWith('flash:memo')) setStatus('MEMO ' + e.slice(-1) + ': NOT SET OR TOO CLOSE', 2500);
    else if (e.startsWith('cal:')) {
      if (e === 'cal:fail') toast('The clicks were not heard clearly. Unplug headphones, turn the volume up and try again in a quiet room.', 8000);
      else {
        (S.lat[engine.mic ? engine.mic.label : '?'] = S.lat[engine.mic ? engine.mic.label : '?'] || {}).cal = +e.slice(4);
        push(); showLatency();
        toast('Measured delay: ' + Math.round(+e.slice(4) * 1000) + ' ms. Overdubs will be shifted to match.');
      }
    }
  }
});
engine.on('micLost', () => {
  engine.key('stop');
  S.p.micCh = -1; push();
  ui.micBtn.textContent = 'Connect microphone';
  ui.micInfo.textContent = 'The microphone was disconnected.';
  showLatency();
  toast('The microphone was disconnected. Recording stopped and everything recorded so far is saved.', 9000);
});
engine.on('state', st => {
  if (powered && st !== 'running') { interrupted = true; engine.key('stop'); engine.post({ type: 'flush' }); }
});
engine.on('error', msg => toast(msg, 15000));

document.addEventListener('visibilitychange', async () => {
  if (document.hidden) { engine.post({ type: 'flush' }); save(); return; }
  if (powered && engine.ctx.state !== 'running') { try { await engine.ctx.resume(); } catch { /* resumes on the next tap */ } }
  if (interrupted) { interrupted = false; toast('Audio was interrupted (a call, the lock screen or another app). The tape stopped and everything recorded up to that moment is saved.', 9000); }
});
addEventListener('pagehide', () => { engine.post({ type: 'flush' }); save(); });
document.addEventListener('pointerdown', () => { if (powered && engine.ctx && engine.ctx.state !== 'running') engine.ctx.resume().catch(() => {}); }, true);

// ---------------------------------------------------------------- keyboard
const typing = e => /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'range' && e.target.type !== 'checkbox';
addEventListener('keydown', e => {
  if (typing(e) || e.ctrlKey || e.metaKey || e.altKey || $('#dlg').open) return;
  if (e.code === 'Space') {
    e.preventDefault();
    if (e.repeat) return;
    const s = engine.snap;
    key(s && s.mode !== 'stop' && !(recHeldKb && s.mode !== 'rec') ? 'stop' : 'play');
  } else if (e.code === 'KeyR' && !e.repeat) { recHeldKb = true; key('recDown'); }
});
addEventListener('keyup', e => { if (e.code === 'KeyR' && recHeldKb) { recHeldKb = false; if (powered) engine.key('recUp'); } });
let recHeldKb = false;

// ---------------------------------------------------------------- drawing
const display = new Display($('#display canvas'));
const cassette = new Cassette($('#cassette canvas'));
const idle = { memo1: false, memo2: false, repeat: 'off', rhsl: 'off', start: false, in: false, out: false, auto: 'off', recLed: 'off', play: false, trk: ['off', 'off', 'off', 'off'] };
let lastFrame = performance.now(), lastSave = 0, lastBeat = -1, beatAt = 0, micShown = 0;

function modeStatus(s) {
  const I = s.ind;
  switch (s.mode) {
    case 'rec': return s.writing ? 'REC TRK ' + I.trk.map((t, i) => (t === 'on' ? i + 1 : '')).join('') : 'REC STANDBY';
    case 'play': return s.pos < LEADER ? 'LEADER' : I.auto !== 'off' ? 'AUTO PUNCH' : I.rhsl !== 'off' ? 'REHEARSAL' : 'PLAY';
    case 'ff': return 'F FWD';
    case 'rew': return 'REW';
    case 'locate': return 'LOCATE';
    default: return I.rhsl === 'blink' ? 'PLAY, THEN MARK IN/OUT' : I.auto === 'blink' ? 'AUTO: PRESS PLAY' : '';
  }
}

function frame(now) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  const s = powered ? engine.snap : null;
  const len = tapeLength(S.tape.type);
  if (s) {
    const cnt = showMemo !== null ? (s.memo[showMemo] === null ? '----' : formatCounter(s.memo[showMemo])) : formatCounter(s.counter);
    display.draw({ power: true, meters: [...s.mt, ...s.mm], trk: s.ind.trk, counter: cnt, ind: s.ind, status: now < statusUntil ? statusText : modeStatus(s), nr: S.p.nr !== NR_OFF, speed: s.speed }, now);
    cassette.draw(s.pos / s.len, s.vel, dt, { title: 'LARKSPUR', type: TYPE_NAMES[S.tape.type] + '  TYPE II' });
    playKey.lamp.classList.toggle('on', s.ind.play);
    const micOn = !!engine.mic;
    if (ui.micLevel.hidden === micOn) { ui.micLevel.hidden = ui.micLevelNote.hidden = !micOn; micShown = 0; }
    if (micOn) {
      const dbFs = 20 * Math.log10(Math.max(s.mic || 0, 1e-4));           // -80 .. 0
      micShown = Math.max(Math.min(1, Math.max(0, (dbFs + 60) / 60)), micShown - dt * 1.5);
      ui.micBar.style.width = (micShown * 100).toFixed(1) + '%';
    }
    // CLICK lamp: steady when on and stopped, a flash on each beat while the tape rolls.
    if (s.beat !== lastBeat) { lastBeat = s.beat; beatAt = now; }
    clickKey.lamp.classList.toggle('on', S.p.clickOn && (s.beat < 0 || now - beatAt < 90));
    recKey.lamp.classList.toggle('on', s.ind.recLed === 'on' || (s.ind.recLed === 'blink' && now % 560 < 280));
    if (s.mode !== lastMode) {
      if (s.mode === 'stop') { releaseWake(); save(); } else requestWake();
      lastMode = s.mode;
    }
    if (now - lastSave > 3000 && s.mode !== 'stop') { lastSave = now; save(); }
  } else {
    display.draw({ power: false, meters: [], trk: idle.trk, counter: '    ', ind: idle }, now);
    cassette.draw(Math.min(1, S.tape.pos / len), 0, dt, { title: 'LARKSPUR', type: TYPE_NAMES[S.tape.type] + '  TYPE II' });
    playKey.lamp.classList.remove('on'); recKey.lamp.classList.remove('on'); clickKey.lamp.classList.remove('on');
  }
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- start
buildMixer();
buildRecorder();
buildSetup();
$('#power').addEventListener('click', togglePower);
$('#setupBtn').addEventListener('click', () => {
  const open = body.classList.toggle('setup-open');
  $('#setupBtn').setAttribute('aria-expanded', open);
  if (open) updateSpace();
});
for (const b of document.querySelectorAll('#tabs button')) b.addEventListener('click', () => setTab(b.dataset.tab));
function setTab(t) {
  S.ui.tab = t; body.dataset.tab = t;
  for (const b of document.querySelectorAll('#tabs button')) b.setAttribute('aria-pressed', b.dataset.tab === t);
  if (t === 'setup') updateSpace();
}
setTab(S.ui.tab || 'mix');
requestAnimationFrame(frame);
window.larkspur = { engine, cassette, get session() { return S; } };   // for testing from the console
