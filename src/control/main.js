// /control: the operator's page. It edits the shared state and shows what
// the engine reports back. While an output window is open the engine runs
// there and this page never touches video, so reloading it mid-show is
// harmless; with no output window this page hosts the engine itself
// (host.js) and the monitor is the live picture.
//
// Three screens: Perform (the show), Edit (one preset), Setup (everything
// you do once before the show).

import { PALETTES, applyDim, applyPalette, currentDim, restorePalette } from '../shared/palette.js';
import { DIM_MIN } from '../shared/look.js';
import './control.css';
import { createBus } from '../shared/bus.js';
import { installKeys } from '../shared/keys.js';
import { enableOffline } from '../shared/offline.js';
import { applyPreset } from '../shared/presets.js';
import { Store } from '../shared/store.js';
import { el, readJSON, writeJSON } from '../shared/util.js';
import { mountChain } from './chain.js';
import { mountEdit } from './edit.js';
import { mountBlink } from './blink-panel.js';
import { installHost } from './host.js';
import { mountCheckPanel } from './check-panel.js';
import { mountInputPanel } from './input-panel.js';
import { mountIoPanel } from './io-panel.js';
import { mountLibraryPanel } from './library-panel.js';
import { installMidiMap } from './midi-map.js';
import { mountModPanel } from './mod-panel.js';
import { mountOfflinePair } from './offline-pair.js';
import { mountOutputPanel } from './output-panel.js';
import { mountPerform } from './perform.js';
import { mountPhonePanel } from './phone-panel.js';
import { createPresetModel } from './preset-model.js';
import { createShowBackup } from './show-backup.js';
import { mountRecordPanel } from './record-panel.js';
import { mountShortcuts } from './shortcuts.js';
import { mountStatus } from './status.js';
import { mountVisionPanel } from './vision-panel.js';

restorePalette();

const bus = createBus({ loopback: true });
const store = new Store(bus);
const views = {
  perform: document.getElementById('view-perform'),
  edit: document.getElementById('view-edit'),
  setup: document.getElementById('view-setup'),
};

// Shared context handed to every panel.
const ui = {
  bus,
  store,
  view: 'perform',
  status: null,
  statusAt: -Infinity,
  statusListeners: new Set(),
  viewListeners: new Set(),
  paletteListeners: new Set(),
  hostListeners: new Set(),
  // Called when the engine's host changes (this page, an output window…).
  onHost(fn) {
    this.hostListeners.add(fn);
  },
  onStatus(fn) {
    this.statusListeners.add(fn);
  },
  // The tempo now, as far as this page knows it: a followed clock's, a
  // stopped clock's held one, or the show's own.
  bpmNow() {
    const clock = this.status?.clock;
    return (clock?.alive && clock.bpm) || clock?.held || store.state.tempo.bpm;
  },
  onView(fn) {
    this.viewListeners.add(fn);
  },
  onPalette(fn) {
    this.paletteListeners.add(fn);
  },
  // Where each screen shows the picture: { perform, edit } elements.
  monitors: {},
  // True while status keeps arriving from the engine, wherever it runs.
  get engineAlive() {
    return performance.now() - this.statusAt < 1500;
  },
  setView(name) {
    if (!views[name]) return;
    this.view = name;
    for (const [key, node] of Object.entries(views)) node.hidden = key !== name;
    for (const b of document.querySelectorAll('#views button')) b.setAttribute('aria-pressed', String(b.dataset.view === name));
    for (const fn of this.viewListeners) fn(name);
    this.midiMap?.refresh();
  },
  // Opens Setup on one panel and flashes it, for alerts that point there.
  goToPanel(id) {
    const panel = document.getElementById(id);
    if (!panel) return;
    this.setView(panel.closest('[id^="view-"]')?.id.replace('view-', '') ?? 'setup');
    panel.classList.remove('collapsed');
    panel.scrollIntoView({ block: 'center' });
    panel.classList.remove('flash');
    void panel.offsetWidth; // restart the animation
    panel.classList.add('flash');
  },
  // Picks up a new version: the output reloads in place (it stays on its
  // display but leaves fullscreen), then this page reloads.
  reloadBoth() {
    bus.send('output', { cmd: 'reload' });
    setTimeout(() => location.reload(), 250);
  },
  // Opens the edit screen on a preset, loading it first if it is not live.
  editPreset(index) {
    if (this.presets.list[index] && this.presets.current !== index) applyPreset(store, index, 0);
    this.setView('edit');
  },
};
ui.presets = createPresetModel(ui);
// The live show, kept in a folder the operator chose (show-backup.js).
ui.backup = createShowBackup(ui.presets);

// Tell the engine someone is watching, so it sends the monitor and the meters.
bus.send('control-alive');
bus.on('hello', () => bus.send('control-alive'));
// Keep panels ticking so they notice when the engine goes quiet.
setInterval(() => {
  bus.send('control-alive');
  if (!ui.engineAlive) for (const fn of ui.statusListeners) fn(null);
}, 1000);

installMidiMap(ui);

// Setup: three columns of panels.
const column = () => views.setup.appendChild(el('div', { class: 'col' }));
const [setupA, setupB, setupC] = [column(), column(), column()];
mountOutputPanel(setupA, ui);
mountCheckPanel(setupA, ui);
mountInputPanel(setupA, ui);
mountStatus(setupA, ui);
mountPhonePanel(setupB, ui);
mountIoPanel(setupB, ui);
mountVisionPanel(setupB, ui);

mountEdit(views.edit, ui);
mountModPanel({ edit: ui.editCols.mods, lfos: ui.editCols.lfos, setup: setupC }, ui);
mountChain(ui.editCols, ui);
mountBlink(ui.blinkRoots.pane, ui.blinkRoots.band, ui);
mountLibraryPanel(setupC, ui);
mountRecordPanel(setupC, ui);
mountShortcuts(setupC, ui);
ui.refreshSlots();

mountPerform(views.perform, ui);
mountOfflinePair(ui);

// Decides whether this page or an output window hosts the engine, and
// delivers its status to the panels above.
installHost(ui);

// Screen switching.
for (const b of document.querySelectorAll('#views button')) b.addEventListener('click', () => ui.setView(b.dataset.view));
ui.setView('perform');

// Palette: one dot in the top bar; clicking it opens the choices.
const paletteHost = document.getElementById('palette');
const paletteDot = el('button', { class: 'tool', title: 'Colour and dimmer', 'aria-label': 'Colour palette', 'aria-haspopup': 'menu' });
// A half-filled disc: appearance, and a hint of the dimmer. (Not a dot,
// which beside the record ring would read as a second light.)
paletteDot.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><circle cx="10" cy="10" r="8.2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10 1.8 A8.2 8.2 0 0 1 10 18.2 Z" fill="currentColor"/></svg>';
const paletteMenu = el('div', { id: 'palette-menu', role: 'menu', hidden: true });
paletteHost.append(paletteDot);
document.body.append(paletteMenu);
// Dimmer: a strip under the palettes that works as a sideways fader. Left
// end is 25 % of the light, right end full. Double-click for full.
const dimFill = el('div', { class: 'fill' });
const dimText = () => [el('span', { text: 'Dim' }), el('span', { class: 'value' })];
const dimBack = el('div', { class: 'label' }, dimText());
const dimFront = el('div', { class: 'label on' }, dimText());
const dimmer = el('div', {
  id: 'dimmer',
  role: 'slider',
  tabindex: '0',
  'aria-label': 'Dim the control page and the phone',
  'aria-valuemin': String(DIM_MIN),
  'aria-valuemax': '100',
  title: 'Drag to dim this page and the phone. Double-click for full brightness.',
}, [dimFill, dimBack, dimFront]);
function drawDim(dim) {
  const frac = `${((dim - DIM_MIN) / (100 - DIM_MIN)) * 100}%`;
  dimFill.style.width = frac;
  dimFront.style.clipPath = `inset(0 calc(100% - ${frac}) 0 0)`;
  for (const v of dimmer.querySelectorAll('.value')) v.textContent = `${dim}%`;
  dimmer.setAttribute('aria-valuenow', String(dim));
}
function setDim(value, done = false) {
  drawDim(applyDim(value));
  ui.lookChanged?.();
  if (done) for (const fn of ui.paletteListeners) fn();
}
const dimAt = (e) => {
  const r = dimmer.getBoundingClientRect();
  return DIM_MIN + Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (100 - DIM_MIN);
};
dimmer.addEventListener('pointerdown', (e) => {
  dimmer.setPointerCapture(e.pointerId);
  setDim(dimAt(e));
});
dimmer.addEventListener('pointermove', (e) => {
  if (dimmer.hasPointerCapture(e.pointerId)) setDim(dimAt(e));
});
dimmer.addEventListener('pointerup', (e) => setDim(dimAt(e), true));
dimmer.addEventListener('dblclick', () => setDim(100, true));
dimmer.addEventListener('keydown', (e) => {
  const step = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5 }[e.key];
  if (step) {
    e.preventDefault();
    setDim(currentDim() + step, true);
  } else if (e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    setDim(e.key === 'Home' ? DIM_MIN : 100, true);
  }
});
function drawPalette(active) {
  paletteMenu.replaceChildren(
    ...Object.entries(PALETTES).map(([key, p]) =>
      el('button', {
        role: 'menuitemradio',
        'aria-checked': String(key === active),
        'aria-label': `Palette: ${p.label}`,
        onclick: () => {
          drawPalette(applyPalette(key));
          paletteMenu.hidden = true;
          for (const fn of ui.paletteListeners) fn(key);
        },
      }, [el('i', { style: `background:${p.ink}` }), p.label]),
    ),
    dimmer,
  );
}
paletteDot.addEventListener('click', () => {
  const r = paletteDot.getBoundingClientRect();
  paletteMenu.style.top = `${r.bottom + 10}px`;
  paletteMenu.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
  paletteMenu.hidden = !paletteMenu.hidden;
});
document.addEventListener('pointerdown', (e) => {
  if (!paletteMenu.hidden && !paletteMenu.contains(e.target) && e.target !== paletteDot) paletteMenu.hidden = true;
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') paletteMenu.hidden = true;
});
drawPalette(restorePalette());
drawDim(currentDim());

installKeys(store, {
  e: () => ui.setView(ui.view === 'edit' ? 'perform' : 'edit'),
  m: () => ui.midiMap.toggle(),
});

// A focused button would swallow Space (freeze); drop focus after clicks.
document.addEventListener('click', (e) => {
  const button = e.target.closest?.('button');
  if (button) button.blur();
});

// Click a panel title to fold it; the choice is remembered.
const FOLD_KEY = 'thirdeye.folded';
// A browser that has never chosen starts with only what a first visit
// needs open: the check before the show and the phone's code.
const OPEN_AT_FIRST = ['check-panel', 'phone-panel'];
const folded = new Set(readJSON(FOLD_KEY, null) ?? [...document.querySelectorAll('#view-setup .panel[id]')].map((p) => p.id).filter((id) => !OPEN_AT_FIRST.includes(id)));
for (const id of folded) document.getElementById(id)?.classList.add('collapsed');
document.addEventListener('click', (e) => {
  const title = e.target.closest?.('.panel > h2');
  if (!title || e.target.closest('button')) return;
  const panel = title.parentElement;
  panel.classList.toggle('collapsed');
  if (!panel.id) return;
  if (panel.classList.contains('collapsed')) folded.add(panel.id);
  else folded.delete(panel.id);
  writeJSON(FOLD_KEY, [...folded]);
});

// Offline reload: say on the setup screen whether it is in place.
enableOffline(() => ui.setAlert?.('update', 'A newer version of the app has been downloaded. Reloading exits fullscreen.', 'warn', ui.alertTo.reload)).then((state) => {
  ui.offline = state;
  if (ui.statusRows?.offline) ui.statusRows.offline.textContent = state === 'ready' ? 'ready: pages reload without internet' : state;
});

// Debug / test handle. `engine` is set once this page has hosted it.
window.thirdEye = {
  store,
  bus,
  ui,
  get engine() {
    return ui.host.engine;
  },
};
