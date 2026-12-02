// The sliders that move the picture by themselves (mock-ups M1 and M3,
// design/sync3/): Kaleidoscope's spin, Thermal's cycle, Noise's speed and
// Displacement's speed. Each keeps where it has got to, so its speed can be
// changed while it runs and nothing jumps; spin and cycle lock to the
// tempo's pace, either way, with "still" in the middle of the bar; Noise
// locks to the beat itself; Displacement stays free.
//   node tests/sync-moves.mjs        (SHOTS=<folder> saves pictures there)

import { benignError, check, failureCount, launch, startPeerServer, startSite, stopPeerServer, waitFor, watch } from './lib.mjs';

const site = await startSite();
const peerServer = await startPeerServer();
const browser = await launch();
const errors = [];
const settle = (fn, label, timeout = 10000) => waitFor(fn, { label, timeout }).then(() => true, () => false);
const shots = process.env.SHOTS;
const TAU = Math.PI * 2;

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const control = await context.newPage();
  watch(control, 'control', errors);
  await control.goto(`${site.url}/control/`);
  await control.evaluate((sig) => window.thirdEye.store.merge('net', { signal: sig }), peerServer.signalUrl);
  await waitFor(() => control.evaluate(() => window.thirdEye.ui.status?.renderFps > 0), { label: 'local engine', timeout: 20000 });

  const mac = (fn, arg) => control.evaluate(fn, arg);
  await mac(() => window.thirdEye.store.merge('input', { kind: 'pattern' }));
  const shot = async (name) => {
    if (shots) await control.screenshot({ path: `${shots}/${name}.png` });
  };
  // One effect in the chain, open on the Parameters tab.
  const only = (type, params = {}) => mac(({ type, params }) => {
    const { store, ui } = window.thirdEye;
    const s = store.state;
    const scene = structuredClone({ chain: s.chain, mappings: [], lfos: s.lfos, macros: [], blink: s.blink });
    scene.chain = [{ uid: `fx-${type}`, type, bypass: false, mix: 1, target: 'all', params }];
    store.setScene(scene);
    ui.setView('edit');
    ui.setEditTab('params');
  }, { type, params });
  const inst = (type) => mac((t) => {
    const i = window.thirdEye.engine.pipeline.cur.instances.get(`fx-${t}`);
    return i ? { values: { ...i.values }, runs: { ...i.runs }, locked: { ...i.locked } } : null;
  }, type);
  const item = () => mac(() => window.thirdEye.store.state.chain[0]);
  // (Frames have been drawn with this effect's code, and none failed.)
  const drawn = async () => {
    const from = await mac(() => window.thirdEye.engine.pipeline.cur.instances.values().next().value?.ranAt ?? 0);
    return (await settle(() => mac((f) => (window.thirdEye.engine.pipeline.cur.instances.values().next().value?.ranAt ?? 0) > f, from), 'frames')) && !(await mac(() => window.thirdEye.engine.renderErrorLogged));
  };
  const set = (key, value) => mac(({ key, value }) => window.thirdEye.store.setParam(window.thirdEye.store.state.chain[0].uid, key, value), { key, value });
  const setTempo = (bpm) => mac((b) => window.thirdEye.store.merge('tempo', { bpm: b }), bpm);
  const row = (key) => control.locator(`.param[data-key="${key}"]`);
  const says = (key) => row(key).locator('.sync-steps .bar-value').inputValue();
  const note = (key) => row(key).locator('.sync-note').textContent();
  const press = async (key, share) => {
    const r = await row(key).locator('input.bar.steps').boundingBox();
    await control.mouse.click(r.x + r.width * share, r.y + r.height / 2);
  };
  // How far a slider goes in about a second, the short way round its wrap.
  const gone = async (type, key, wrap, ms = 1200) => {
    const a = await mac(({ t, k }) => ({ run: window.thirdEye.engine.pipeline.cur.instances.get(`fx-${t}`).runs[k], at: performance.now() }), { t: type, k: key });
    await new Promise((r) => setTimeout(r, ms));
    const b = await mac(({ t, k }) => ({ run: window.thirdEye.engine.pipeline.cur.instances.get(`fx-${t}`).runs[k], at: performance.now() }), { t: type, k: key });
    let d = b.run - a.run;
    if (wrap) d = ((d + wrap / 2) % wrap + wrap) % wrap - wrap / 2;
    return { moved: d, seconds: (b.at - a.at) / 1000 };
  };

  console.log('Kaleidoscope: spin');
  await only('kaleido', { spin: 0 });
  await row('spin').locator('.sync-switch').waitFor();
  await settle(async () => !!(await inst('kaleido')), 'instance');
  check('the picture is drawn with the new code: nothing raised a render error', await drawn());
  const still = await gone('kaleido', 'spin', TAU);
  check('with spin at nothing it stays where it is', Math.abs(still.moved) < 1e-6, JSON.stringify(still));
  await set('spin', 1);
  await new Promise((r) => setTimeout(r, 300));
  const turning = await gone('kaleido', 'spin', TAU);
  check('at 1 it goes about a radian a second', Math.abs(turning.moved / turning.seconds - 1) < 0.3, JSON.stringify(turning));
  const before = (await inst('kaleido')).runs.spin;
  await set('spin', 0);
  await new Promise((r) => setTimeout(r, 700));
  const after = (await inst('kaleido')).runs.spin;
  const stopped = await gone('kaleido', 'spin', TAU);
  let slid = after - before;
  slid = ((slid + Math.PI) % TAU + TAU) % TAU - Math.PI;
  check('stopped, it stays where it had got to: it does not go back to the start or jump', Math.abs(stopped.moved) < 1e-6 && slid > -0.01 && slid < 0.6 && after > 0.2, `${before.toFixed(3)} → ${after.toFixed(3)}`);
  check('spin has the metronome alone, off, and keeps its Fader and Mod buttons', (await row('spin').locator('.sync-switch').getAttribute('aria-pressed')) === 'false' && (await row('spin').locator('.sync-switch').textContent()) === '' && (await row('spin').locator('.pin-toggle').count()) === 1 && (await row('spin').locator('.mod-toggle').count()) === 1);
  check('the sliders that are not speeds have none', (await control.locator('.param[data-key="angle"] .sync-switch, .param[data-key="zoom"] .sync-switch, .param[data-key="segments"] .sync-switch').count()) === 0);
  await row('spin').locator('.sync-switch').click();
  check('Sync locks it: one turn every 8 bars, clockwise, to begin with', (await settle(async () => (await item()).sync?.spin === 32, 'locked')) && (await says('spin')) === '↻ 8 bars' && (await note('spin')) === 'one turn every 8 bars: 16.0 s at 120', `${await says('spin')} | ${await note('spin')}`);
  check('the bar is nine blocks, still in the middle', (await row('spin').locator('input.bar.steps').getAttribute('max')) === '8' && (await row('spin').locator('input.bar.steps').inputValue()) === '6');
  check('the engine turns it at that pace: a whole turn in 16 s', await settle(async () => Math.abs((await inst('kaleido')).values.spin - TAU / 16) < 1e-6, 'pace'), String((await inst('kaleido')).values.spin));
  const paced = await gone('kaleido', 'spin', TAU);
  check('and it does turn', Math.abs(paced.moved / paced.seconds - TAU / 16) < 0.12, JSON.stringify(paced));
  await press('spin', 0.02);
  check('the left end is the fastest the other way: 2 bars, anticlockwise', (await settle(async () => (await item()).sync?.spin === -8, 'other way')) && (await says('spin')) === '↺ 2 bars' && (await settle(async () => Math.abs((await inst('kaleido')).values.spin + TAU / 4) < 1e-6, 'pace back')), `${await says('spin')} ${(await inst('kaleido')).values.spin}`);
  await press('spin', 0.5);
  check('the middle is still', (await settle(async () => (await item()).sync?.spin === 'still', 'still')) && (await says('spin')) === 'still' && (await note('spin')) === 'still' && (await settle(async () => (await inst('kaleido')).values.spin === 0, 'no speed')));
  await press('spin', 0.98);
  await settle(async () => (await item()).sync?.spin === 8, 'fastest');
  await setTempo(60);
  check('it follows the tempo: half as fast at 60, and says so', (await settle(async () => Math.abs((await inst('kaleido')).values.spin - TAU / 8) < 1e-6, 'slower')) && (await settle(async () => (await note('spin')) === 'one turn every 2 bars: 8.0 s at 60', 'note')), `${(await inst('kaleido')).values.spin} | ${await note('spin')}`);
  await setTempo(120);
  await shot('moves-1-spin');
  await row('spin').locator('.sync-switch').click();
  check('Sync off: its own speed again, from where it is', (await settle(async () => !(await item()).sync?.spin, 'free')) && (await settle(async () => (await inst('kaleido')).values.spin === 0, 'own speed')) && (await row('spin').locator('.bar-field:not(.sync-steps)').isVisible()));
  await row('spin').locator('.sync-switch').click();

  console.log('Thermal: cycle');
  await only('thermal', { cycle: 0 });
  await row('cycle').locator('.sync-switch').waitFor();
  await settle(async () => !!(await inst('thermal')), 'instance');
  check('the picture is drawn: no render error', await drawn());
  await row('cycle').locator('.sync-switch').click();
  check('Sync: through the colours and back every 4 bars to begin with', (await settle(async () => (await item()).sync?.cycle === 16, 'locked')) && (await says('cycle')) === '→ 4 bars' && (await note('cycle')) === 'through the colours and back every 4 bars: 8.0 s at 120' && (await settle(async () => Math.abs((await inst('thermal')).values.cycle - 0.25) < 1e-6, 'pace')), `${await says('cycle')} | ${await note('cycle')} | ${(await inst('thermal')).values.cycle}`);
  await press('cycle', 0.02);
  check('the other way, one bar', (await settle(async () => (await item()).sync?.cycle === -4, 'other way')) && (await says('cycle')) === '← 1 bar' && (await settle(async () => Math.abs((await inst('thermal')).values.cycle + 1) < 1e-6, 'pace back')), await says('cycle'));
  // (Under half a second: it wraps every 2, and a whole second would be half way round.)
  const scrolled = await gone('thermal', 'cycle', 2, 450);
  check('and the colours do run', Math.abs(scrolled.moved / scrolled.seconds + 1) < 0.45, JSON.stringify(scrolled));

  console.log('Noise: speed');
  await only('noise', { speed: 0.5 });
  await row('speed').locator('.sync-switch').waitFor();
  await settle(async () => !!(await inst('noise')), 'instance');
  check('the picture is drawn: no render error', await drawn());
  const free = await gone('noise', 'speed', 4093);
  check('free, the static changes 60 × speed² times a second: 15 at a half', Math.abs(free.moved / free.seconds - 15) < 4, JSON.stringify(free));
  await row('speed').locator('.sync-switch').click();
  check('Sync: new static every beat to begin with, on the beat', (await settle(async () => (await item()).sync?.speed === 1, 'locked')) && (await says('speed')) === '1 beat' && (await note('speed')) === 'new static every 1 beat, on the beat', `${await says('speed')} | ${await note('speed')}`);
  check('the bar is five lengths, the slowest first, one lit', (await row('speed').locator('input.bar.steps').getAttribute('max')) === '4' && (await row('speed').locator('input.bar.steps').inputValue()) === '2');
  const onBeat = () => mac(() => {
    const { engine } = window.thirdEye;
    const i = engine.pipeline.cur.instances.get('fx-noise');
    const beats = engine.tempo.beats(engine.tempo.frameAt);
    return { run: i.runs.speed, beats: ((beats % 4093) + 4093) % 4093, per: window.thirdEye.store.state.chain[0].sync.speed };
  });
  check('the engine counts it in beats: it changes as each beat begins', await settle(async () => {
    const x = await onBeat();
    return Math.abs(x.run - x.beats / x.per) < 0.05;
  }, 'on the beat'), JSON.stringify(await onBeat()));
  await press('speed', 0.98);
  check('the right end is the fastest: every quarter of a beat', (await settle(async () => (await item()).sync?.speed === 0.25, 'quarter')) && (await says('speed')) === '1/4 beat' && (await settle(async () => {
    const x = await onBeat();
    return x.per === 0.25 && Math.abs(x.run - (x.beats / 0.25) % 4093) < 0.2;
  }, 'quarter beats')), await says('speed'));
  await shot('moves-2-noise');
  await new Promise((r) => setTimeout(r, 600));
  await control.reload();
  await waitFor(() => control.evaluate(() => window.thirdEye?.ui?.status?.renderFps > 0), { label: 'engine after a reload', timeout: 20000 });
  check('what is locked is kept through a reload', await settle(async () => (await item())?.sync?.speed === 0.25, 'kept'), JSON.stringify((await item())?.sync));

  console.log('Pixel Displacement: speed');
  await only('displace', { speed: 2 });
  await row('speed').waitFor();
  await settle(async () => !!(await inst('displace')), 'instance');
  check('the picture is drawn: no render error', await drawn());
  check('its speed is not offered to the tempo: a drift has no cycle', (await row('speed').locator('.sync-switch').count()) === 0);
  const drift = await gone('displace', 'speed', 0);
  check('but it keeps its place like the others: 2 a second at 2', Math.abs(drift.moved / drift.seconds - 2) < 0.5, JSON.stringify(drift));

  console.log('room');
  await only('kaleido', { spin: 0.05 });
  await row('spin').locator('.sync-switch').waitFor();
  await row('spin').locator('.sync-switch').click();
  await press('spin', 0.3);
  const fits = () => mac(() => [...document.querySelectorAll('.param')].filter((n) => n.offsetParent).every((n) => {
    const r = n.getBoundingClientRect();
    const figure = n.querySelector('.sync-steps .bar-value');
    return [...n.querySelectorAll('.sync-bar *')].every((c) => !c.offsetParent || c.getBoundingClientRect().right <= r.right + 0.5) && (!figure || !figure.offsetParent || figure.scrollWidth <= figure.clientWidth + 1);
  }));
  check('the row has room, the longest figure included ("↺ 16 bars")', (await settle(async () => (await says('spin')) === '↺ 8 bars', 'eight')) && (await press('spin', 0.38), await settle(async () => (await says('spin')) === '↺ 16 bars', 'sixteen')) && (await fits()), await says('spin'));
  await control.setViewportSize({ width: 1000, height: 800 });
  check('and in a narrow window', await settle(fits, 'narrow'));
  await shot('moves-3-narrow');

  const real = errors.filter((e) => !benignError(e));
  check('no errors in the window', real.length === 0, real.slice(0, 3).join(' | '));
} catch (err) {
  console.log(`  FAIL ${err.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  await stopPeerServer(peerServer);
  await site.close();
}

console.log(failureCount() ? `\n${failureCount()} check(s) failed` : '\nall checks passed');
process.exit(failureCount() || process.exitCode ? 1 : 0);
