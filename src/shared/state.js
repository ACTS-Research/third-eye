// The show state: one plain JSON document shared by /control and /output.
// "Scene" is the part a preset stores (the effects chain and, from Phase 3,
// its modulation); everything else is session-level.

import { EFFECT_BY_ID, defaultParams, paramRange } from '../effects/index.js';
import { normalizeRoom, randomRoom } from './net.js';
import { CODECS, DEFAULT_CODEC } from './sdp.js';
import { LFO_COUNT, LFO_SHAPES, LFO_SYNC } from './sources.js';
import { clamp, uid } from './util.js';

// (phone2 is the second iPhone, which pairs under its own room code.)
export const INPUT_KINDS = ['phone', 'phone2', 'camera', 'pattern', 'file'];
export const INPUT_LABELS = { phone: 'iPhone', phone2: 'iPhone B', camera: 'Local camera', pattern: 'Test pattern', file: 'Video file' };
export const FX_TARGETS = ['all', 'person', 'background'];

export function makeEffect(type, overrides = {}) {
  const def = EFFECT_BY_ID[type];
  if (!def) throw new Error(`Unknown effect "${type}"`);
  const { params, ...rest } = overrides;
  return {
    uid: uid(),
    type,
    bypass: false,
    mix: 1,
    target: 'all',
    ...rest,
    params: { ...defaultParams(def), ...params },
  };
}

// Maps a modulation source onto one effect parameter (key 'mix' = wet/dry).
export function makeMapping(source, fx, key, overrides = {}) {
  return {
    id: uid(),
    source,
    fx,
    key,
    amount: 0.5,
    offset: 0,
    smooth: 0.08,
    invert: false,
    mode: 'add', // 'add' offsets the dialled-in value, 'set' replaces it
    enabled: true,
    ...overrides,
  };
}

export function defaultLfos() {
  const rates = [0.1, 0.25, 0.5, 1];
  return Array.from({ length: LFO_COUNT }, (_, i) => ({ id: `lfo.${i + 1}`, shape: 'sine', rate: rates[i] ?? 1, sync: 0 }));
}

// Fires an action when a source rises through 0.5.
// `hold`: for a switch action (freeze, blackout, bypass), on only while the
// trigger is held instead of flipping on each press. (Before 2026-11-13 this
// was stored as `momentary`, and Freeze had it on by default, so a tap on the
// phone's Freeze button did nothing lasting. The old name is ignored on
// purpose: every trigger is a switch again until hold is ticked for it.)
export const CLOCK_MODES = ['off', 'follow', 'send'];
export const CLOCK_OFFSET_MS = 150;

export function makeActionBinding(source, action, hold = false) {
  return { id: uid(), source, action, hold };
}

export function defaultActions() {
  return [
    makeActionBinding('trig.1', 'blink'),
    makeActionBinding('trig.2', 'freeze'),
    makeActionBinding('trig.3', 'presetPrev'),
    makeActionBinding('trig.4', 'presetNext'),
  ];
}

export function defaultScene() {
  return {
    chain: [makeEffect('feedback'), makeEffect('rgbshift')],
    mappings: [],
    lfos: defaultLfos(),
    // Parameters pinned to the perform screen's faders: [{ fx, key } | null].
    macros: [],
    blink: defaultBlink(),
  };
}

// What Blink does in this preset: the sliders it throws and where to
// (`jumps`: [{ fx, key, to }]), and the shape of the throw. With no jumps
// Blink tears the picture, as it always did.
// Blink's attack and release can be locked to the tempo: `attackBeats` and
// `releaseBeats`, one of these lengths in beats, or 0 for seconds as before
// (30 November 2026; mock-up B1, design/sync2/).
export const BLINK_LENGTHS = [0.25, 0.5, 1, 2, 4, 8, 16];
const blinkBeats = (v) => (BLINK_LENGTHS.includes(Number(v)) ? Number(v) : 0);
export function defaultBlink() {
  return { attack: 0, release: 0.33, attackBeats: 0, releaseBeats: 0, scatter: 0, hold: false, jumps: [] };
}

export function defaultState() {
  return {
    v: 1,
    // kindB is the second input, mixed in by the Mix B effect ('' = off). It
    // is never the same source as kind.
    // If a source stops sending (the phone drops, Safari goes to the
    // background): dropA is what the picture does when input A's source
    // has been gone for dropAfter seconds: 'hold' its last frame, fade to
    // 'black', to input 'b', or to another source by name. dropB: 'hold',
    // or 'out' (ease B out of the mix). dropFade is the fade, in seconds.
    // (A fresh page opens on the iPhone: with none paired, the control page
    // shows how to pair one where the picture will be.)
    input: { kind: 'phone', kindB: '', cameraId: '', fit: 'cover', mirror: false, dropA: 'hold', dropB: 'hold', dropAfter: 3, dropFade: 1 },
    // second: a second iPhone may pair (under roomB(room)). Off until the
    // operator asks for it, so a one-phone show registers one code only.
    net: { room: randomRoom(), signal: '', codec: DEFAULT_CODEC, second: false },
    tempo: { bpm: 120 },
    // `clock`: 'off' (the tempo is the show's own), 'follow' (a MIDI clock
    // from another device sets it) or 'send' (this app's tempo goes out as
    // one). `clockIn` / `clockOut`: the device's name ('' for clockIn: any).
    // `clockOffset`: milliseconds a followed beat is moved, earlier (-) or
    // later (+). These belong to the rig, not to a show.
    midi: { enabled: false, clock: 'off', clockIn: '', clockOut: '', clockOffset: 0 },
    audio: { enabled: false, deviceId: '', gain: 1, sensitivity: 1.6 },
    // MediaPipe features, all off by default: each costs GPU and CPU time.
    vision: { face: false, hands: false, gesture: false, pose: false, segment: false, delegate: 'GPU' },
    globals: {
      blackout: false,
      // How much of the picture is let through: 1 the whole of it, 0 black.
      // The fade (the Blackout tile dragged, or a knob on it). Blackout is
      // the cut, and wins: black whatever this is.
      level: 1,
      freeze: false,
      bypassAll: false,
      renderScale: 1,
      fadeTime: 2,
      // The default fade locked to the tempo: a length in beats (one of
      // presets.js FADE_LENGTHS), or 0 for fadeTime's seconds.
      fadeBeats: 0,
      preview: true,
      recFormat: 'mp4',
      // Save each recording to the Downloads folder as it stops.
      recAutoSave: true,
    },
    presetIndex: -1,
    // The running order: which step it is at (-1 = not started), and whether
    // a preset picked by hand has taken the picture off the list meanwhile.
    order: { cue: -1, off: false },
    actions: defaultActions(),
    ...defaultScene(),
  };
}

// Contrast / Brightness and Hue Shift became Tone on 22 November 2026. A
// saved preset that has one keeps its look as nearly as Tone can give it.
function renamed(item) {
  const p = item?.params ?? {};
  const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
  if (item?.type === 'levels') {
    const contrast = num(p.contrast, 1.2);
    return { ...item, type: 'tone', params: { exposure: num(p.brightness, 0) / 2, contrast: num(p.invert, 0) > 0.5 ? -contrast : contrast, saturation: num(p.saturation, 1), hue: 0, tint: 0 } };
  }
  if (item?.type === 'hue') {
    const turn = num(p.shift, 0.25);
    return { ...item, type: 'tone', params: { exposure: 0, contrast: 1, saturation: num(p.saturation, 1), hue: turn - Math.round(turn), tint: 0 } };
  }
  return item;
}

function sanitizeEffect(raw) {
  const item = renamed(raw);
  const def = item && EFFECT_BY_ID[item.type];
  if (!def) return null;
  const params = defaultParams(def);
  for (const [key, spec] of Object.entries(def.params)) {
    const v = Number(item.params?.[key]);
    if (!Number.isFinite(v)) continue;
    const { min, max } = paramRange(spec);
    params[key] = clamp(v, min, max);
  }
  const mix = Number(item.mix);
  // Sliders locked to the tempo: { key: beats }, for a slider whose spec
  // offers lengths (`sync`) and one of those lengths. The slider's own
  // value, in its own units, is kept beside it for when Sync goes off.
  const sync = {};
  // (A slider that goes both ways: a length with its sign, or 'still'.)
  for (const [key, beats] of Object.entries(item.sync && typeof item.sync === 'object' ? item.sync : {})) {
    const spec = def.params[key];
    if (!spec?.sync) continue;
    if (spec.both && beats === 'still') sync[key] = 'still';
    else if (spec.sync.includes(Number(beats)) || (spec.both && spec.sync.includes(-Number(beats)))) sync[key] = Number(beats);
  }
  return {
    uid: typeof item.uid === 'string' && item.uid ? item.uid : uid(),
    type: item.type,
    bypass: !!item.bypass,
    mix: Number.isFinite(mix) ? clamp(mix, 0, 1) : 1,
    target: FX_TARGETS.includes(item.target) ? item.target : 'all',
    params,
    ...(Object.keys(sync).length ? { sync } : {}),
  };
}

// Accepts anything (old saves, imported JSON) and returns a valid scene.
export function sanitizeScene(scene) {
  const chain = [];
  const seen = new Set();
  for (const raw of Array.isArray(scene?.chain) ? scene.chain : []) {
    const item = sanitizeEffect(raw);
    if (!item) continue;
    if (seen.has(item.uid)) item.uid = uid();
    seen.add(item.uid);
    chain.push(item);
  }

  const mappings = [];
  const ids = new Set();
  for (const raw of Array.isArray(scene?.mappings) ? scene.mappings : []) {
    if (!raw || typeof raw.source !== 'string' || !raw.source) continue;
    const target = chain.find((it) => it.uid === raw.fx);
    if (!target) continue;
    if (raw.key !== 'mix' && !(raw.key in EFFECT_BY_ID[target.type].params)) continue;
    const m = makeMapping(raw.source, raw.fx, raw.key, {
      amount: num(raw.amount, 0.5, -1, 1),
      offset: num(raw.offset, 0, -1, 1),
      smooth: num(raw.smooth, 0.08, 0, 5),
      invert: !!raw.invert,
      mode: raw.mode === 'set' ? 'set' : 'add',
      enabled: raw.enabled !== false,
    });
    if (typeof raw.id === 'string' && raw.id && !ids.has(raw.id)) m.id = raw.id;
    ids.add(m.id);
    mappings.push(m);
  }

  const shapes = Object.values(LFO_SHAPES);
  const lfos = defaultLfos();
  (Array.isArray(scene?.lfos) ? scene.lfos : []).slice(0, LFO_COUNT).forEach((raw, i) => {
    if (shapes.includes(raw?.shape)) lfos[i].shape = raw.shape;
    lfos[i].rate = num(raw?.rate, lfos[i].rate, 0.01, 20);
    if (Object.values(LFO_SYNC).includes(raw?.sync)) lfos[i].sync = raw.sync;
  });

  // Pinned macros: keep slot positions, drop ones whose target is gone.
  const macros = (Array.isArray(scene?.macros) ? scene.macros : []).slice(0, 8).map((slot) => {
    const target = slot && chain.find((it) => it.uid === slot.fx);
    if (!target) return null;
    if (slot.key !== 'mix' && !(slot.key in EFFECT_BY_ID[target.type].params)) return null;
    return { fx: slot.fx, key: slot.key };
  });
  while (macros.length && !macros.at(-1)) macros.pop();

  // (Saved before 24 November 2026 as `glitch`: Blink's old name.)
  const g = scene?.blink ?? scene?.glitch ?? {};
  const blink = { attack: num(g.attack, 0, 0, 5), release: num(g.release, 0.33, 0, 10), attackBeats: blinkBeats(g.attackBeats), releaseBeats: blinkBeats(g.releaseBeats), scatter: num(g.scatter, 0, 0, 1), hold: !!g.hold, jumps: [] };
  for (const j of Array.isArray(g.jumps) ? g.jumps : []) {
    const target = j && chain.find((it) => it.uid === j.fx);
    if (!target || blink.jumps.some((x) => x.fx === j.fx && x.key === j.key)) continue;
    const spec = j.key === 'mix' ? { min: 0, max: 1 } : EFFECT_BY_ID[target.type].params[j.key];
    if (!spec) continue;
    const { min, max } = j.key === 'mix' ? spec : paramRange(spec);
    const to = Number(j.to);
    if (Number.isFinite(to)) blink.jumps.push({ fx: j.fx, key: j.key, to: clamp(to, min, max) });
  }

  return { chain, mappings, lfos, macros, blink };
}

function num(value, fallback, min, max) {
  const v = Number(value);
  return Number.isFinite(v) ? clamp(v, min, max) : fallback;
}

export function sceneOf(state) {
  return structuredClone({ chain: state.chain, mappings: state.mappings, lfos: state.lfos, macros: state.macros ?? [], blink: state.blink ?? defaultBlink() });
}

export function sanitizeActions(list, fallback) {
  if (!Array.isArray(list)) return fallback;
  const out = list
    .filter((b) => b && typeof b.source === 'string' && typeof b.action === 'string')
    // ('glitch' is Blink's name before 24 November 2026.)
    .map((b) => ({ id: typeof b.id === 'string' && b.id ? b.id : uid(), source: b.source, action: b.action === 'glitch' ? 'blink' : b.action, hold: !!b.hold }));
  return oneJobOnBlackout(out);
}

// One control cannot be both the fade to black and the cut: as the fade it
// would also throw the cut each time it rose through half, and the Blackout
// tile would flash at the top of a knob's travel. (A knob put on Blackout
// before there was a fade, 28 November 2026, was the cut; the same knob
// mapped again once there was one became the fade as well. The owner saw
// it, 29 November.) Such a control is the fade.
export function oneJobOnBlackout(actions) {
  const fades = new Set(actions.filter((b) => b.action === 'fade').map((b) => b.source));
  return fades.size ? actions.filter((b) => !(b.action === 'blackout' && fades.has(b.source))) : actions;
}

export function sanitizeState(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const state = {
    ...base,
    input: { ...base.input, ...pick(raw.input, base.input) },
    net: { ...base.net, ...pick(raw.net, base.net) },
    tempo: { ...base.tempo, ...pick(raw.tempo, base.tempo) },
    midi: { ...base.midi, ...pick(raw.midi, base.midi) },
    audio: { ...base.audio, ...pick(raw.audio, base.audio) },
    vision: { ...base.vision, ...pick(raw.vision, base.vision) },
    globals: { ...base.globals, ...pick(raw.globals, base.globals) },
    presetIndex: Number.isInteger(raw.presetIndex) ? raw.presetIndex : -1,
    order: { ...base.order, ...pick(raw.order, base.order) },
    actions: sanitizeActions(raw.actions, base.actions),
    ...(Array.isArray(raw.chain) ? sanitizeScene(raw) : defaultScene()),
  };
  if (!Number.isInteger(state.order.cue) || state.order.cue < -1) state.order.cue = -1;
  if (!INPUT_KINDS.includes(state.input.kind)) state.input.kind = 'pattern';
  if (!INPUT_KINDS.includes(state.input.kindB) || state.input.kindB === state.input.kind) state.input.kindB = '';
  state.globals.level = Number.isFinite(state.globals.level) ? clamp(state.globals.level, 0, 1) : 1;
  if (!['hold', 'black', 'b', ...INPUT_KINDS].includes(state.input.dropA)) state.input.dropA = 'hold';
  if (!['hold', 'out'].includes(state.input.dropB)) state.input.dropB = 'hold';
  state.input.dropAfter = clamp(Number(state.input.dropAfter) || 0, 0.5, 30);
  state.input.dropFade = clamp(Number(state.input.dropFade) || 0, 0, 10);
  if (!CLOCK_MODES.includes(state.midi.clock)) state.midi.clock = 'off';
  state.midi.clockOffset = clamp(Math.round(Number(state.midi.clockOffset) || 0), -CLOCK_OFFSET_MS, CLOCK_OFFSET_MS);
  if (!CODECS[state.net.codec]) state.net.codec = DEFAULT_CODEC;
  state.tempo.bpm = clamp(Number(state.tempo.bpm) || 120, 30, 300);
  state.net.room = normalizeRoom(state.net.room);
  if (state.net.room.length < 4) state.net.room = base.net.room;
  return state;
}

// Keeps only keys the defaults know about, with matching primitive types.
function pick(src, shape) {
  const out = {};
  if (!src || typeof src !== 'object') return out;
  for (const key of Object.keys(shape)) {
    if (typeof src[key] === typeof shape[key]) out[key] = src[key];
  }
  return out;
}
