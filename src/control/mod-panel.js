// Modulation. On the edit screen's Modulation tab: one box for each mapping
// (a source moving a slider); on its LFOs tab, the four LFOs. On the setup screen: the
// triggers (source -> action) and a meter for every source.

import { ACTIONS, KNOB_ACTIONS, TOGGLE_ACTIONS, describeAction } from '../shared/actions.js';
import { MACRO_COUNT } from '../shared/macros.js';
import { EFFECT_BY_ID } from '../effects/index.js';
import { LFO_SHAPES, SOURCES, SYNC_LENGTHS, describeSource, sourceLabel, syncName } from '../shared/sources.js';
import { INPUT_KINDS, makeActionBinding, makeMapping, sceneOf } from '../shared/state.js';
import { el } from '../shared/util.js';
import { bar, choice, menu, syncBar, toggle } from './controls.js';
import { lfoScope } from './lfo-scope.js';

// One cycle of each LFO shape, drawn 32 by 16.
const SHAPE_PICTURES = {
  sine: '<path d="M1 8C5 -3 11 -3 16 8S27 19 31 8"/>',
  triangle: '<path d="M1 8L8.5 2L23.5 14L31 8"/>',
  saw: '<path d="M1 14L15 2V14L29 2V14"/>',
  square: '<path d="M1 13V3H11V13H21V3H31"/>',
  random: '<path d="M1 9H6V4H11V12H16V6H21V13H26V3H31"/>',
  drift: '<path d="M1 10C5 3 8 14 12 9S18 2 21 7S27 14 31 5"/>',
};
const SHAPE_ICONS = Object.entries(LFO_SHAPES).map(([label, value]) => ({ value, label, icon: SHAPE_PICTURES[value] ?? '' }));

// roots: { edit, setup } — mappings and LFOs belong to a preset (edit
// screen); triggers and the full source list are global (setup screen).
export function mountModPanel(roots, ui) {
  const { store, bus } = ui;
  // Sources seen at run time (MIDI controls) join the static catalog.
  const dynamic = new Set();
  ui.knownSources = () => [...SOURCES.map((s) => s.id), ...dynamic];

  function targetOptions() {
    const out = {};
    store.state.chain.forEach((item, i) => {
      const def = EFFECT_BY_ID[item.type];
      out[`${i + 1} ${def.name} · ${def.mixLabel ?? 'wet / dry'}`] = `${item.uid}:mix`;
      for (const key of Object.keys(def.params)) out[`${i + 1} ${def.name} · ${def.params[key].label ?? key}`] = `${item.uid}:${key}`;
    });
    return out;
  }

  ui.targetOptions = targetOptions;

  // Everything a trigger (phone button, gesture, MIDI pad or knob) can drive.
  function actionOptions() {
    const out = { ...ACTIONS };
    for (const kind of INPUT_KINDS) out[`input:${kind}`] = describeAction(`input:${kind}`);
    (ui.presets?.list ?? []).forEach((p, i) => {
      out[`preset:${i}`] = `Preset ${i + 1}: ${p.name}`;
    });
    (ui.presets?.order.steps ?? []).forEach((step, i) => {
      out[`step:${i}`] = `Step ${i + 1}: ${step.name}`;
    });
    for (let i = 0; i < MACRO_COUNT; i++) out[`macro:${i}`] = `Fader ${i + 1} (continuous)`;
    for (const [action, label] of Object.entries(KNOB_ACTIONS)) out[action] = `${label} (continuous)`;
    return out;
  }

  function targetLabel(m) {
    const i = store.state.chain.findIndex((it) => it.uid === m.fx);
    if (i < 0) return '?';
    const def = EFFECT_BY_ID[store.state.chain[i].type];
    return `${i + 1} ${def.name} · ${m.key === 'mix' ? def.mixLabel ?? 'wet / dry' : def.params[m.key]?.label ?? m.key}`;
  }

  // ------------------------------------------------------------ mappings --
  // One box per mapping: one source moving one slider. A preset can have any
  // number, and a slider can be moved by more than one source.
  const mapList = el('div', { class: 'mod-list' });
  const mapNote = el('div', { class: 'dim small keep-1' });
  const moreOpen = new Set(); // mappings whose extra settings are showing
  let boxes = new Map(); // mapping id -> { node, fill, bipolar, source, bars }
  let highlight = null;

  function mutateScene(fn) {
    const scene = sceneOf(store.state);
    fn(scene);
    store.setScene(scene);
  }

  // The slider touched last, if it is still in the chain; else the first
  // slider of the effect that is open; else of the first effect.
  function defaultTarget() {
    const chain = store.state.chain;
    if (!chain.length) return null;
    const touched = ui.lastTouched && store.findEffect(ui.lastTouched.uid) ? ui.lastTouched : null;
    if (touched) return { fx: touched.uid, key: touched.key };
    return { fx: chain[0].uid, key: Object.keys(EFFECT_BY_ID[chain[0].type].params)[0] ?? 'mix' };
  }

  function addMapping(source, overrides, target = defaultTarget()) {
    if (!target) {
      mapNote.textContent = 'Add an effect first.';
      return null;
    }
    const mapping = makeMapping(source ?? 'lfo.1', target.fx, target.key, overrides);
    highlight = mapping.id;
    mutateScene((scene) => scene.mappings.push(mapping));
    return mapping;
  }
  ui.addMapping = addMapping;
  // The Mod button on a slider: shows what moves it, adding a source first
  // if nothing does.
  ui.openMod = (fx, key) => {
    const mine = store.state.mappings.find((m) => m.fx === fx && m.key === key);
    ui.setEditTab('mods');
    if (mine) {
      highlight = mine.id;
      buildMappings();
    } else {
      addMapping('lfo.1', undefined, { fx, key });
    }
    boxes.get(highlight)?.node.scrollIntoView({ block: 'nearest' });
  };

  // "Phone · Roll", but plain "LFO 1" where the name already says the group.
  const sourceName = (id) => {
    const s = describeSource(id);
    return s.label.startsWith(s.group) ? s.label : `${s.group} · ${s.label}`;
  };
  const sourceChoices = (m) => {
    const list = ui.knownSources().map((id) => {
      const s = describeSource(id);
      return { value: id, label: sourceName(id), item: s.label, group: s.group };
    });
    if (!list.some((o) => o.value === m.source)) list.push({ value: m.source, label: sourceName(m.source), item: describeSource(m.source).label, group: describeSource(m.source).group });
    return list;
  };
  const targetChoices = () => Object.entries(targetOptions()).map(([label, value]) => ({ value, label }));

  function buildMappings() {
    const mappings = store.state.mappings;
    boxes = new Map();
    mapList.replaceChildren();
    lfoViews = lfoViews.filter((v) => v.node.isConnected);
    mapNote.textContent = mappings.length ? '' : store.state.chain.length ? 'Nothing moves by itself in this preset.' : 'Add an effect first.';
    for (const m of mappings) {
      const patch = (p) => store.patchItem('mappings', m.id, p);
      const live = () => store.state.mappings.find((x) => x.id === m.id) ?? m;
      const s = describeSource(m.source);
      const title = el('span', { class: 'mod-title', text: `${sourceName(m.source)} → ${targetLabel(m)}` });
      const fill = el('i');
      // An LFO is drawn, with what reaches the slider on it, and its own
      // settings are here in the box (mock-ups S1 and D1, design/sync/).
      // Any other source has no shape to draw: a meter of what reaches
      // the slider (D2).
      const lfoIndex = store.state.lfos.findIndex((l) => l.id === m.source);
      const scope = lfoIndex >= 0 ? lfoScope({ label: `${sourceName(m.source)}: its shape, and what reaches the slider` }) : null;
      const lfoRows = lfoIndex >= 0 ? lfoControls(lfoIndex) : null;
      const others = lfoIndex >= 0 ? mappings.filter((x) => x.source === m.source && x.id !== m.id).length : 0;
      const on = toggle({ on: m.enabled, text: 'Off', onText: 'On', label: 'This modulation is on', onChange: (v) => patch({ enabled: v }) });
      const source = menu({ label: 'Source', options: () => sourceChoices(live()), value: m.source, onChange: (v) => patch({ source: v }) });
      const target = menu({
        label: 'Slider',
        options: targetChoices,
        value: `${m.fx}:${m.key}`,
        onChange: (v) => {
          const [fx, key] = v.split(':');
          patch({ fx, key });
        },
      });
      const amount = bar({ label: 'Amount', min: -1, max: 1, step: 0.01, value: m.amount, reset: 0.5, onInput: (v) => patch({ amount: v }) });
      const smooth = bar({ label: 'Smoothing', min: 0, max: 2, step: 0.01, value: m.smooth, reset: 0.08, unit: ' s', onInput: (v) => patch({ smooth: v }) });
      const offset = bar({ label: 'Offset', min: -1, max: 1, step: 0.01, value: m.offset, reset: 0, onInput: (v) => patch({ offset: v }) });
      const invert = toggle({ on: m.invert, text: 'Off', onText: 'On', label: 'Invert', onChange: (v) => patch({ invert: v }) });
      const mode = menu({ label: 'How it is applied', options: [{ value: 'add', label: 'Added to the dialled value' }, { value: 'set', label: 'Replaces the value' }], value: m.mode, onChange: (v) => patch({ mode: v }) });
      const extra = el('div', { class: 'mod-grid', hidden: !moreOpen.has(m.id) }, [
        el('span', { class: 'caps', text: 'Offset' }), offset.node,
        el('span', { class: 'caps', text: 'Invert' }), invert.node,
        el('span', { class: 'caps', text: 'Applied' }), mode.node,
      ]);
      const more = el('button', { class: 'mod-more', 'aria-expanded': String(moreOpen.has(m.id)), text: moreOpen.has(m.id) ? 'Less' : 'More', onclick: () => {
        if (moreOpen.has(m.id)) moreOpen.delete(m.id);
        else moreOpen.add(m.id);
        extra.hidden = !moreOpen.has(m.id);
        more.textContent = moreOpen.has(m.id) ? 'Less' : 'More';
        more.setAttribute('aria-expanded', String(moreOpen.has(m.id)));
      } });
      const node = el('div', { class: `mod${m.id === highlight ? ' open' : ''}${m.enabled ? '' : ' off'}`, 'data-id': m.id }, [
        el('div', { class: 'mod-head' }, [
          title,
          on.node,
          el('button', { class: 'icon', text: '✕', title: 'Remove this modulation', 'aria-label': `Remove: ${sourceName(m.source)} → ${targetLabel(m)}`, onclick: () => mutateScene((scene) => {
            scene.mappings = scene.mappings.filter((x) => x.id !== m.id);
          }) }),
        ]),
        scope ? scope.node : el('div', { class: 'mod-meter reach', title: 'What reaches the slider now' }, [fill]),
        el('div', { class: 'mod-route' }, [source.node, el('span', { 'aria-hidden': 'true', text: '→' }), target.node]),
        lfoRows && others ? el('div', { class: 'lfo-shared dim small', text: `${sourceName(m.source)} is shared: it also moves ${others} other slider${others === 1 ? '' : 's'} in this preset.` }) : null,
        el('div', { class: 'mod-grid' }, [
          ...(lfoRows ? [el('span', { class: 'caps', text: 'Shape' }), lfoRows.shape, el('span', { class: 'caps', text: 'Rate' }), lfoRows.rate] : []),
          el('span', { class: 'caps', text: 'Amount' }), amount.node,
          el('span', { class: 'caps', text: 'Smoothing' }), smooth.node,
        ]),
        extra,
        more,
      ]);
      boxes.set(m.id, { node, fill, title, scope, lfoIndex, level: 0, bars: { amount, smooth, offset } });
      mapList.append(node);
    }
  }
  const SOURCES_INDEX = Object.fromEntries(SOURCES.map((s) => [s.id, true]));

  // What a mapping makes of its source before the amount: the engine's
  // own arithmetic (engine/modulation.js), without the smoothing.
  const shapedBy = (m, bipolar) => (v) => (m.invert ? (bipolar ? -v : 1 - v) : v) + m.offset;

  // The meter in a box whose source is not an LFO: what reaches the slider
  // now. Added to the dialled value it goes either way from the middle;
  // replacing the value it runs from the slider's low end (or, with a
  // negative amount, back from its high end).
  let metersAt = 0;
  function showBoxMeters(values) {
    const now = performance.now();
    const dt = metersAt ? Math.min(1, (now - metersAt) / 1000) : 0;
    metersAt = now;
    for (const [id, box] of boxes) {
      if (box.scope) continue;
      const m = store.state.mappings.find((x) => x.id === id);
      if (!m) continue;
      const bipolar = describeSource(m.source).bipolar;
      const v = shapedBy(m, bipolar)(values[m.source] ?? 0);
      box.level = m.smooth > 0 && dt > 0 ? box.level + (v - box.level) * (1 - Math.exp(-dt / m.smooth)) : v;
      if (m.mode === 'set') {
        const unit = Math.max(0, Math.min(1, bipolar ? box.level * 0.5 + 0.5 : box.level)) * Math.abs(m.amount);
        box.fill.parentNode.classList.remove('bipolar');
        box.fill.style.left = m.amount >= 0 ? '0' : `${(1 - unit) * 100}%`;
        box.fill.style.width = `${unit * 100}%`;
      } else {
        const reach = Math.max(-1, Math.min(1, box.level * m.amount));
        box.fill.parentNode.classList.add('bipolar');
        box.fill.style.left = `${reach < 0 ? 50 + reach * 50 : 50}%`;
        box.fill.style.width = `${Math.abs(reach) * 50}%`;
      }
    }
  }

  // The pictures of the LFOs, in the boxes and on the LFOs tab: redrawn
  // every frame while either can be seen, from what the engine last said.
  let lfoSnaps = null;
  let lfoSnapsAt = 0;
  let scopeLoop = 0;
  function drawScopes() {
    scopeLoop = 0;
    if (!lfoSnaps) return;
    const since = Math.min(0.5, (performance.now() - lfoSnapsAt) / 1000);
    const lfos = store.state.lfos;
    let seen = false;
    for (const [id, box] of boxes) {
      if (!box.scope || !box.node.offsetParent) continue;
      const m = store.state.mappings.find((x) => x.id === id);
      const lfo = lfos[box.lfoIndex];
      if (!m || !lfo) continue;
      seen = true;
      box.scope.draw({ shape: lfo.shape, snap: lfoSnaps[box.lfoIndex], since, amount: m.amount, shaped: shapedBy(m, true) });
    }
    for (const view of lfoPictures) {
      if (!view.scope.node.offsetParent || !lfos[view.index]) continue;
      seen = true;
      view.scope.draw({ shape: lfos[view.index].shape, snap: lfoSnaps[view.index], since });
    }
    if (seen && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) scopeLoop = requestAnimationFrame(drawScopes);
  }

  // ------------------------------------------------------------- actions --
  // Two lists (mock-up W1, design/midi-per-show/): the triggers, the same in
  // every show, and the MIDI controls, which are the live show's own.
  const actionList = el('div', { id: 'trigger-list' });
  const midiList = el('div', { id: 'midi-list' });
  const midiShow = el('span', { class: 'of-show', id: 'midi-list-show' });
  const midiNote = el('div', { class: 'dim small', id: 'midi-list-note' });
  const isMidi = (b) => b.source.startsWith('midi.');

  const setActions = (list) => store.dispatch({ op: 'set', key: 'actions', value: list });

  function buildActions() {
    actionList.replaceChildren();
    midiList.replaceChildren();
    for (const b of store.state.actions) {
      const update = (patch) => setActions(store.state.actions.map((x) => (x.id === b.id ? { ...x, ...patch } : x)));
      // (In the MIDI list a control is named without "MIDI ·" before it, so
      // that its number is never cut off.)
      const src = menu({ label: 'What fires it', options: () => sourceChoices(b).map((o) => (isMidi(b) && o.group === 'MIDI' ? { ...o, label: o.item } : o)), value: b.source, onChange: (v) => update({ source: v }) });
      const act = menu({
        label: 'What it does',
        options: () => {
          const list = Object.entries(actionOptions()).map(([value, label]) => ({ value, label }));
          if (!list.some((o) => o.value === b.action)) list.push({ value: b.action, label: describeAction(b.action) });
          return list;
        },
        value: b.action,
        onChange: (v) => update({ action: v }),
      });
      // (A switch of the app's own, in its place whether or not it applies,
      // so the rows line up.)
      const hold = toggle({ on: b.hold, text: 'Hold', label: 'Hold: on only while the trigger is held', onChange: (on) => update({ hold: on }) });
      const holdLabel = hold.node;
      holdLabel.classList.add('hold');
      holdLabel.title = 'On only while the trigger is held';
      holdLabel.style.visibility = TOGGLE_ACTIONS[b.action] ? 'visible' : 'hidden';
      (isMidi(b) ? midiList : actionList).append(
        el('div', { class: 'binding' }, [
          src.node,
          act.node,
          holdLabel,
          el('button', { class: 'icon', text: '✕', title: 'Remove', onclick: () => setActions(store.state.actions.filter((x) => x.id !== b.id)) }),
        ]),
      );
    }
    if (!actionList.children.length) actionList.append(el('div', { class: 'dim small', text: 'No triggers. Any source rising past half fires its action.' }));
    const count = midiList.children.length;
    midiShow.textContent = ui.presets?.live.name ?? '';
    midiNote.textContent = `${count ? 'Choosing another show swaps this list.' : 'None in this show.'} MIDI map, top right, is the quickest way to add one; its Set up menu gives the standard layout or a copy of another show's.`;
  }

  // ---------------------------------------------------------------- LFOs --
  // An LFO's own settings: its shape as a row of small pictures, and its
  // rate, which is in Hz or, with Sync on, a length in bars and beats
  // locked to the tempo (syncBar). They are shown in every box the LFO
  // moves a slider from and on the LFOs tab, so each set is told when
  // another changes the LFO.
  let lfoViews = [];
  let lfoPictures = [];
  function lfoControls(i) {
    const lfo = store.state.lfos[i];
    const patch = (p) => store.patchItem('lfos', lfo.id, p);
    const shape = choice({ label: `LFO ${i + 1} shape`, cls: 'shape', options: SHAPE_ICONS, value: lfo.shape, onChange: (v) => patch({ shape: v }) });
    const rate = syncBar({
      label: `LFO ${i + 1} rate`,
      free: { label: `LFO ${i + 1} rate in Hz`, min: 0.01, max: 10, step: 0.01, value: lfo.rate, reset: 1, unit: ' Hz', onInput: (v) => patch({ rate: v }) },
      lengths: SYNC_LENGTHS,
      nameOf: syncName,
      sync: lfo.sync ?? 0,
      onSync: (v) => patch({ sync: v }),
    });
    lfoViews.push({ index: i, node: rate.node, shape, rate });
    return { shape: shape.node, rate: rate.node };
  }
  function syncLfoViews() {
    lfoViews = lfoViews.filter((v) => v.node.isConnected);
    for (const v of lfoViews) {
      const lfo = store.state.lfos[v.index];
      if (!lfo) continue;
      v.shape.set(lfo.shape);
      v.rate.set({ sync: lfo.sync ?? 0, value: lfo.rate });
    }
  }

  // Their own tab: for each LFO its picture and its settings.
  const lfoHost = el('div', { class: 'lfo-list' });

  function buildLfos() {
    lfoPictures = [];
    lfoHost.replaceChildren();
    lfoViews = lfoViews.filter((v) => v.node.isConnected);
    lfoHost.append(
      ...store.state.lfos.map((lfo, i) => {
        const rows = lfoControls(i);
        const scope = lfoScope({ label: `LFO ${i + 1}: its shape, and where it is` });
        lfoPictures.push({ index: i, scope });
        return el('div', { class: 'lfo' }, [
          el('div', { class: 'lfo-head' }, [el('span', { class: 'lfo-name', text: `LFO ${i + 1}` }), scope.node]),
          el('div', { class: 'mod-grid' }, [
            el('span', { class: 'caps', text: 'shape' }), rows.shape,
            el('span', { class: 'caps', text: 'rate' }), rows.rate,
          ]),
        ]);
      }),
    );
  }

  // -------------------------------------------------------------- meters --
  const meters = el('div', { class: 'meters' });
  const meterBars = new Map();

  function addMeter(id) {
    const s = describeSource(id);
    const fill = el('i');
    const bar = el('div', { class: `bar${s.bipolar ? ' bipolar' : ''}` }, [fill]);
    let title = meters.querySelector(`[data-group="${s.group}"]`);
    if (!title) {
      title = el('div', { class: 'group-title', 'data-group': s.group, text: s.group });
      meters.append(title);
    }
    // Keep each group together.
    let after = title;
    while (after.nextElementSibling && !after.nextElementSibling.classList.contains('group-title')) after = after.nextElementSibling;
    after.after(el('div', { class: 'meter', title: id }, [el('span', { text: s.label }), bar]));
    meterBars.set(id, { fill, bipolar: s.bipolar });
  }
  for (const s of SOURCES) if (!s.lazy) addMeter(s.id);

  bus.on('sources', (m) => {
    let grew = false;
    for (const [id, value] of Object.entries(m.values)) {
      let meter = meterBars.get(id);
      if (!meter) {
        // New at run time: a MIDI control (joins the source lists) or a
        // vision source whose feature was just switched on.
        if (!SOURCES_INDEX[id]) {
          dynamic.add(id);
          grew = true;
        }
        addMeter(id);
        meter = meterBars.get(id);
      }
      if (meter.bipolar) {
        const v = Math.max(-1, Math.min(1, value));
        meter.fill.style.left = `${v < 0 ? 50 + v * 50 : 50}%`;
        meter.fill.style.width = `${Math.abs(v) * 50}%`;
      } else {
        meter.fill.style.left = '0';
        meter.fill.style.width = `${Math.max(0, Math.min(1, value)) * 100}%`;
      }
    }
    showBoxMeters(m.values);
    if (m.lfos) {
      lfoSnaps = m.lfos;
      lfoSnapsAt = performance.now();
      if (!scopeLoop) drawScopes();
    }
    // (The source lists are asked for afresh each time a menu opens.)
    if (grew) buildActions();
  });

  // -------------------------------------------------------------- layout --
  store.subscribe((op, state, remote) => {
    if (op.op === 'scene' || op.op === 'replace') {
      buildMappings();
      buildLfos();
    }
    if (op.op === 'replace' || (op.op === 'set' && op.key === 'actions')) buildActions();
    if (op.op === 'item' && op.list === 'mappings') {
      // A bar being dragged here must not be rebuilt under the pointer.
      const dragged = op.patch && Object.keys(op.patch).every((k) => k === 'amount' || k === 'offset' || k === 'smooth');
      if (!dragged || remote) buildMappings();
    }
    // (Not rebuilt: a bar being dragged in one place must stay under the
    // pointer while the other places follow it.)
    if (op.op === 'item' && op.list === 'lfos') syncLfoViews();
  });

  roots.edit.append(
    el('div', { id: 'mappings-panel' }, [
      mapList,
      mapNote,
      el('button', { class: 'primary add-mod', text: '+ Add modulation', onclick: () => addMapping() }),
    ]),
  );
  roots.lfos.append(lfoHost);
  roots.setup.append(
    el('div', { class: 'panel', id: 'actions-panel' }, [
      el('h2', { text: 'Triggers and MIDI controls' }),
      el('div', { class: 'bind-head' }, [el('b', { text: 'Triggers' }), el('span', { class: 'dim', text: 'the same in every show: phone buttons, gestures, beats' })]),
      actionList,
      el('div', { class: 'row' }, [el('button', { text: 'Add trigger', onclick: () => setActions([...store.state.actions, makeActionBinding('phone.shake', 'blink')]) })]),
      el('div', { class: 'bind-head midi' }, [el('b', { text: 'MIDI controls' }), midiShow, el('span', { class: 'dim', text: "this show's own" })]),
      midiList,
      midiNote,
    ]),
    el('div', { class: 'panel', id: 'sources-panel' }, [el('h2', { text: 'Sources' }), meters]),
  );
  ui.presets?.onChange(buildActions);
  buildMappings();
  buildActions();
  buildLfos();
}
