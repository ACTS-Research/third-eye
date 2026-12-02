// The modulation matrix. Sources are plain numbers updated by whoever owns
// them (phone sensors, LFOs, later MIDI / audio / vision). Each frame the
// mappings in the scene turn those numbers into parameter offsets.

import { KNOB_ACTIONS, TOGGLE_ACTIONS, runAction, setFade, setMixB } from '../shared/actions.js';
import { paramRange, paramUnit, paramValue } from '../effects/index.js';
import { macroValue, resolveMacros } from '../shared/macros.js';
import { SOURCES, describeSource, lfoValue, syncSeconds } from '../shared/sources.js';
import { clamp } from '../shared/util.js';

const MIX_RANGE = { min: 0, max: 1 };

export class Modulation {
  constructor(store) {
    this.store = store;
    this.values = new Map(SOURCES.filter((s) => !s.lazy).map((s) => [s.id, 0]));
    this.bipolar = new Map(SOURCES.map((s) => [s.id, s.bipolar]));
    this.smoothed = new Map(); // mapping id -> shaped, smoothed source value
    this.byEffect = new Map(); // effect uid -> mappings targeting it
    this.dirty = true;
    this.lfoState = [];
    this.gates = new Map(); // action binding id -> was above threshold
    this.faderSeen = new Map();
    this.pressed = new Set(); // gates that went high since the last frame
    this.released = new Map(); // their releases, applied after that frame // "macro:N" binding id -> last source value applied

    store.subscribe((op) => {
      if (op.op === 'scene' || op.op === 'replace' || (op.op === 'item' && op.list === 'mappings')) this.dirty = true;
    });

    this.resolve = (item, inst) => this.resolveInto(item, inst);
  }

  set(id, value) {
    // One bad reading must never reach a shader as NaN.
    if (!Number.isFinite(value)) return;
    if (!this.values.has(id)) this.bipolar.set(id, describeSource(id).bipolar);
    this.values.set(id, value);
  }

  get(id) {
    return this.values.get(id) ?? 0;
  }

  // For on/off sources that can change faster than frames are drawn (a MIDI
  // pad tapped quickly): a press is held until one frame has seen it, so the
  // release cannot erase it first.
  gate(id, value) {
    if (value > 0.5) {
      this.pressed.add(id);
      this.released.delete(id);
      this.set(id, value);
    } else if (this.pressed.has(id)) {
      this.released.set(id, value);
    } else {
      this.set(id, value);
    }
  }

  rebuild() {
    this.byEffect.clear();
    const live = new Set();
    for (const m of this.store.state.mappings) {
      live.add(m.id);
      if (!m.enabled) continue;
      if (!this.byEffect.has(m.fx)) this.byEffect.set(m.fx, []);
      this.byEffect.get(m.fx).push(m);
    }
    for (const id of this.smoothed.keys()) if (!live.has(id)) this.smoothed.delete(id);
    this.dirty = false;
  }

  // `beats` is the tempo position; LFOs with a sync length lock to it.
  // `bpm`: the tempo now (a followed clock's, a held one, or the show's),
  // for sliders locked to it.
  frame(dt, beats = 0, bpm = 120) {
    this.bpm = bpm;
    this.beats = beats;
    const state = this.store.state;
    if (this.dirty) this.rebuild();

    // LFOs
    state.lfos.forEach((lfo, i) => {
      const st = (this.lfoState[i] ??= { phase: 0, hold: Math.random() * 2 - 1, from: 0 });
      let wrapped = false;
      if (lfo.sync > 0) {
        // One cycle every `sync` beats, in phase with the downbeat.
        const pos = beats / lfo.sync;
        const cycle = Math.floor(pos);
        wrapped = st.cycle !== undefined && cycle !== st.cycle;
        st.cycle = cycle;
        st.phase = pos - cycle;
      } else {
        st.phase += dt * lfo.rate;
        wrapped = st.phase >= 1;
        if (wrapped) st.phase %= 1;
      }
      if (wrapped) {
        st.from = st.hold;
        st.hold = Math.random() * 2 - 1;
        st.turn = (st.turn ?? 0) ^ 1;
      }
      this.values.set(lfo.id, lfoValue(lfo.shape, st.phase, st));
    });

    // Shape and smooth every mapping once; resolveInto() just reads the result.
    for (const m of state.mappings) {
      if (!m.enabled) continue;
      // A source that has not reported yet (a MIDI knob not touched since
      // loading) must not yank its parameter to zero.
      if (!this.values.has(m.source)) {
        this.smoothed.delete(m.id);
        continue;
      }
      let v = this.values.get(m.source);
      if (m.invert) v = this.bipolar.get(m.source) ? -v : 1 - v;
      v += m.offset;
      const prev = this.smoothed.get(m.id);
      if (prev === undefined || m.smooth <= 0) this.smoothed.set(m.id, v);
      else this.smoothed.set(m.id, prev + (v - prev) * (1 - Math.exp(-dt / m.smooth)));
    }

    // Triggers: a source rising through 0.5 fires its action.
    let macros = null;
    for (const b of state.actions) {
      if (b.action.startsWith('macro:') || KNOB_ACTIONS[b.action]) {
        // Continuous: a knob or fader sets the pinned parameter's own value,
        // so the on-screen fader follows the hardware.
        const has = this.values.has(b.source);
        const v = has ? this.values.get(b.source) : undefined;
        if (!this.faderSeen.has(b.id)) {
          // First sight of this binding: adopt the current reading without
          // applying it, so nothing jumps just because a page loaded.
          this.faderSeen.set(b.id, v);
          continue;
        }
        if (v === undefined || v === this.faderSeen.get(b.id)) continue;
        this.faderSeen.set(b.id, v);
        if (b.action === 'mix') {
          // The bar under the picture: how much of input B is mixed in.
          setMixB(this.store, this.bipolar.get(b.source) ? v * 0.5 + 0.5 : v);
          continue;
        }
        if (b.action === 'fade') {
          // Up is the whole picture, down is black.
          setFade(this.store, this.bipolar.get(b.source) ? v * 0.5 + 0.5 : v);
          continue;
        }
        macros ??= resolveMacros(state);
        const macro = macros[Number(b.action.slice(6))];
        if (!macro) continue;
        const unit = this.bipolar.get(b.source) ? v * 0.5 + 0.5 : v;
        const value = macroValue(macro, unit);
        if (macro.key === 'mix') this.store.patchItem('chain', macro.fx, { mix: value });
        else this.store.setParam(macro.fx, macro.key, value);
        continue;
      }
      // A source rising through half fires. A MIDI pad fires however
      // lightly it is struck: its value is how hard, and a soft touch on a
      // pad is still a press.
      const on = (this.values.get(b.source) ?? 0) > (b.source.startsWith('midi.note.') ? 0 : 0.5);
      const was = this.gates.get(b.id);
      this.gates.set(b.id, on);
      if (was === undefined || on === was) continue;
      // A blink set to hold lasts while its trigger is down.
      if (!on && b.action === 'blink') runAction(this.store, 'blinkEnd');
      const toggleKey = TOGGLE_ACTIONS[b.action];
      if (b.hold && toggleKey) {
        // Held: on while pressed, off on release.
        if (state.globals[toggleKey] !== on) runAction(this.store, b.action);
      } else if (on) {
        runAction(this.store, b.action);
      }
    }
    this.settleGates();
  }

  // Called by frame() last: let go of gates that were released mid-frame.
  settleGates() {
    for (const [id, value] of this.released) this.set(id, value);
    this.released.clear();
    this.pressed.clear();
  }

  // Fills inst.values with base value + modulation for every parameter.
  resolveInto(item, inst) {
    const v = inst.values;
    const params = item.params;
    const specs = inst.def.params;
    for (const key in specs) v[key] = params[key];
    v.mix = item.mix;
    // A slider locked to the tempo is as long as its beats come to now.
    // A slider that is a speed (`run`) is locked in one of two ways: to
    // the tempo's pace (its value becomes the speed that makes one cycle in
    // its beats, either way, or none for "still"; where it has got to is
    // kept, so it never jumps), or, with `lock: 'beat'`, to the beat itself
    // (its place is given outright: the beat counted in its beats).
    if (inst.locked) for (const key in inst.locked) inst.locked[key] = null;
    if (item.sync) {
      for (const key in item.sync) {
        const spec = specs[key];
        if (!spec?.sync) continue;
        const beats = item.sync[key];
        if (!spec.run) {
          const { min, max } = paramRange(spec);
          v[key] = syncSeconds(beats, this.bpm, min, max);
        } else if (spec.lock === 'beat') {
          if (inst.locked) inst.locked[key] = (this.beats ?? 0) / beats;
        } else {
          v[key] = beats === 'still' ? 0 : (Math.sign(beats) * spec.cycle) / ((Math.abs(beats) * 60) / (this.bpm > 0 ? this.bpm : 120));
        }
      }
    }

    const list = this.byEffect.get(item.uid);
    if (!list) return;
    for (const m of list) {
      const spec = m.key === 'mix' ? MIX_RANGE : specs[m.key];
      if (!spec) continue;
      const { min, max } = m.key === 'mix' ? MIX_RANGE : paramRange(spec);
      const range = max - min;
      const s = this.smoothed.get(m.id);
      if (s === undefined) continue;
      if (spec.curve) {
        // A curved slider is moved along its travel, not through its values,
        // so a source sweeps it the way a hand on the bar would.
        if (m.mode === 'set') {
          const unit = clamp(this.bipolar.get(m.source) ? s * 0.5 + 0.5 : s, 0, 1);
          v[m.key] = paramValue(spec, m.amount >= 0 ? unit * m.amount : 1 + unit * m.amount);
        } else {
          v[m.key] = paramValue(spec, paramUnit(spec, v[m.key]) + s * m.amount);
        }
        continue;
      }
      if (m.mode === 'set') {
        const unit = clamp(this.bipolar.get(m.source) ? s * 0.5 + 0.5 : s, 0, 1);
        v[m.key] = m.amount >= 0 ? min + unit * m.amount * range : max + unit * m.amount * range;
      } else {
        v[m.key] += s * m.amount * range;
      }
      v[m.key] = clamp(v[m.key], min, max);
    }
  }

  // Where each LFO is in its cycle, for the edit screen to draw: its phase,
  // which of two cycles it is in (`turn`), how many cycles a second it is
  // making (`cps`, from the tempo when it is locked to it), and what Random
  // steps and Drift are going from and to.
  lfoSnapshot(bpm) {
    return this.store.state.lfos.map((lfo, i) => {
      const st = this.lfoState[i];
      const r = (x) => Math.round(x * 1000) / 1000;
      return { phase: r(st?.phase ?? 0), turn: st?.turn ?? 0, cps: lfo.sync > 0 ? bpm / 60 / lfo.sync : lfo.rate, from: r(st?.from ?? 0), hold: r(st?.hold ?? 0) };
    });
  }

  snapshot() {
    const out = {};
    for (const [id, value] of this.values) out[id] = Math.round(value * 1000) / 1000;
    return out;
  }
}

