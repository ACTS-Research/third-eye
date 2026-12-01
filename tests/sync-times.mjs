// Lengths of time locked to the tempo (mock-ups T1 and B1, design/sync2/):
// a preset's fade and a step's fade (the small field with the metronome,
// giving way to a menu of lengths), the default fade, Blink's attack and
// release, and the Time effect's reach (the Sync switch and a bar that
// fills by length, with a line saying what it comes to and lengths out of
// reach at the tempo hatched and held). And that the engine keeps to them.
//   node tests/sync-times.mjs        (SHOTS=<folder> saves pictures there)

import { exportShow, parseShowFile } from '../src/shared/presets.js';
import { benignError, check, failureCount, launch, startPeerServer, startSite, stopPeerServer, waitFor, watch } from './lib.mjs';

const site = await startSite();
const peerServer = await startPeerServer();
const browser = await launch();
const errors = [];
const settle = (fn, label, timeout = 10000) => waitFor(fn, { label, timeout }).then(() => true, () => false);
const shots = process.env.SHOTS;

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const control = await context.newPage();
  watch(control, 'control', errors);
  await control.goto(`${site.url}/control/`);
  await control.evaluate((sig) => window.thirdEye.store.merge('net', { signal: sig }), peerServer.signalUrl);
  await waitFor(() => control.evaluate(() => window.thirdEye.ui.status?.renderFps > 0), { label: 'local engine', timeout: 20000 });

  const mac = (fn, arg) => control.evaluate(fn, arg);
  const shot = async (name) => {
    if (shots) await control.screenshot({ path: `${shots}/${name}.png` });
  };
  const preset = (i) => mac((n) => {
    const p = window.thirdEye.ui.presets.list[n];
    return { fade: p.fade, fadeBeats: p.fadeBeats ?? null };
  }, i);
  // The length, in ms, of the crossfade the engine was last asked for (a
  // short one can be over before this slow browser looks at it in flight).
  await mac(() => {
    const { pipeline } = window.thirdEye.engine;
    const setChain = pipeline.setChain.bind(pipeline);
    window.__fades = [];
    pipeline.setChain = (chain, seconds, now) => {
      window.__fades.push(Math.round(seconds * 1000));
      return setChain(chain, seconds, now);
    };
  });
  const fading = () => mac(() => window.__fades.at(-1) ?? null);
  const load = (i) => mac((n) => window.thirdEye.ui.presets && document.querySelectorAll('.tile .load[data-midi^="preset:"]')[n].click(), i);
  const setTempo = (bpm) => mac((b) => window.thirdEye.store.merge('tempo', { bpm: b }), bpm);

  console.log('a preset\'s own fade');
  await mac(() => window.thirdEye.ui.editPreset(0));
  const head = control.locator('.edit-head .sync-field');
  await head.waitFor();
  const metronome = head.locator('.sync-switch');
  check('the field is in seconds, with the metronome alone beside it', (await control.locator('#preset-fade').isVisible()) && (await head.locator('.sync-unit').textContent()) === 's' && (await metronome.getAttribute('aria-pressed')) === 'false' && (await metronome.locator('svg path').count()) === 1 && (await metronome.textContent()) === '' && (await head.locator('.menu').isHidden()));
  await control.locator('#preset-fade').fill('3.5');
  check('a typed time is the preset\'s fade', await settle(async () => (await preset(0)).fade === 3.5 && (await preset(0)).fadeBeats === null, 'typed'), JSON.stringify(await preset(0)));
  await metronome.click();
  check('the metronome locks it to the tempo: one bar to begin with, and the field gives way to a menu', (await settle(async () => (await preset(0)).fadeBeats === 4, 'locked')) && (await metronome.getAttribute('aria-pressed')) === 'true' && (await control.locator('#preset-fade').isHidden()) && (await head.locator('.sync-unit').isHidden()) && (await head.locator('.menu .menu-text').textContent()) === '1 bar', await head.locator('.menu').textContent());
  await head.locator('.menu').click();
  check('the menu is the lengths, half a beat to eight bars', (await control.locator('.menu-list .menu-item').allTextContents()).join('|') === '1/2 beat|1 beat|2 beats|1 bar|2 bars|4 bars|8 bars', (await control.locator('.menu-list .menu-item').allTextContents()).join('|'));
  await control.locator('.menu-list .menu-item', { hasText: '2 bars' }).click();
  check('choosing one sets it, and the seconds are kept for later', await settle(async () => (await preset(0)).fadeBeats === 8 && (await preset(0)).fade === 3.5, 'two bars'), JSON.stringify(await preset(0)));
  await mac(() => window.thirdEye.ui.setView('perform'));
  check('the tile says so', (await control.locator('.tile .load[data-midi="preset:0"]').getAttribute('title')).startsWith('Load with a 2 bars fade.'), await control.locator('.tile .load[data-midi="preset:0"]').getAttribute('title'));
  await load(1);
  await load(0);
  check('it loads with a fade of two bars at the tempo: 4 s at 120', await settle(async () => (await fading()) === 4000, 'two bars at 120'), String(await fading()));
  await setTempo(96);
  await load(1);
  await load(0);
  check('and 5 s at 96', await settle(async () => (await fading()) === 5000, 'two bars at 96'), String(await fading()));
  await setTempo(120);
  await mac(() => window.thirdEye.ui.editPreset(0));
  await metronome.click();
  check('the metronome off: the seconds it had', (await settle(async () => (await preset(0)).fadeBeats === null && (await preset(0)).fade === 3.5, 'unlocked')) && (await control.locator('#preset-fade').inputValue()) === '3.5' && (await head.locator('.menu').isHidden()));
  await metronome.click();
  check('and on again: the length it had', await settle(async () => (await preset(0)).fadeBeats === 8, 'relocked'));
  await shot('times-1-preset');

  console.log('a step\'s own fade');
  await mac(() => {
    const { ui } = window.thirdEye;
    ui.presets.addStep(0);
    ui.presets.addStep(1);
    ui.setView('perform');
  });
  const step = (i) => mac((n) => {
    const s = window.thirdEye.ui.presets.order.steps[n];
    return { fade: s.fade, fadeBeats: s.fadeBeats ?? null };
  }, i);
  await control.locator('.note-edit').first().click();
  const dialog = control.locator('#step-dialog');
  await dialog.waitFor();
  const stepSwitch = dialog.locator('.sync-switch');
  check('blank, it shows the preset\'s own: two bars', (await control.locator('#step-fade').inputValue()) === '' && (await control.locator('#step-fade').getAttribute('placeholder')) === '2 bars' && (await stepSwitch.getAttribute('aria-pressed')) === 'false', await control.locator('#step-fade').getAttribute('placeholder'));
  await stepSwitch.click();
  check('the metronome gives the step a length of its own', await settle(async () => (await step(0)).fadeBeats === 4, 'step locked'), JSON.stringify(await step(0)));
  await dialog.locator('.menu').click();
  await control.locator('.menu-list .menu-item', { hasText: '1 beat' }).click();
  check('the menu opens over the pop-up and a length can be chosen', await settle(async () => (await step(0)).fadeBeats === 1, 'step one beat'), JSON.stringify(await step(0)));
  await control.keyboard.press('Escape');
  await settle(() => dialog.isHidden(), 'closed');
  check('the step\'s tile says its own', (await control.locator('.load[data-midi="step:0"]').getAttribute('title')).startsWith('Load with a 1 beat fade.'), await control.locator('.load[data-midi="step:0"]').getAttribute('title'));
  await control.locator('.load[data-midi="step:1"]').click();
  await control.locator('.load[data-midi="step:0"]').click();
  check('and loads with it: half a second at 120', await settle(async () => (await fading()) === 500, 'one beat'), String(await fading()));
  await control.locator('.note-edit').first().click();
  await stepSwitch.click();
  check('the metronome off, and blank again: the preset\'s own', (await settle(async () => (await step(0)).fadeBeats === null && (await step(0)).fade === null, 'step unlocked')) && (await control.locator('#step-fade').getAttribute('placeholder')) === '2 bars');
  await control.locator('#step-fade').fill('1.5');
  await control.locator('#step-fade').blur();
  check('seconds can still be typed', await settle(async () => (await step(0)).fade === 1.5, 'step seconds'), JSON.stringify(await step(0)));
  await control.keyboard.press('Escape');

  console.log('the default fade');
  await mac(() => window.thirdEye.ui.setView('setup'));
  const def = control.locator('#library-panel .sync-bar');
  await def.scrollIntoViewIfNeeded();
  const lit = (bar) => bar.locator('input.bar.steps').evaluate((n) => {
    const m = n.style.background.match(/linear-gradient\(90deg, transparent ([\d.]+)%, var\(--ink\) [\d.]+%, var\(--ink\) ([\d.]+)%, transparent/);
    return m ? [Number(m[1]), Number(m[2])] : null;
  });
  await def.locator('.sync-switch').click();
  check('Sync locks it to one bar, and says what that comes to', (await settle(() => mac(() => window.thirdEye.store.state.globals.fadeBeats === 4), 'default locked')) && (await def.locator('.sync-steps .bar-value').inputValue()) === '1 bar' && (await def.locator('.sync-note').textContent()) === '= 2.00 s at 120', await def.locator('.sync-note').textContent());
  const span = await lit(def);
  check('the bar fills as far as the length: four of seven', !!span && span[0] === 0 && Math.abs(span[1] - 400 / 7) < 0.1, JSON.stringify(span));
  // (The strip is showing the running order now: a step for a preset with
  // no fade of its own.)
  await mac(() => {
    window.thirdEye.ui.presets.addStep(2);
    window.thirdEye.ui.setView('perform');
  });
  const third = control.locator('.load[data-midi="step:2"]');
  await third.waitFor();
  check('a preset with no fade of its own says the default', (await third.getAttribute('title')).startsWith('Load with a 1 bar fade.'), await third.getAttribute('title'));
  await third.click();
  check('and loads with it: 2 s at 120', await settle(async () => (await fading()) === 2000, 'default fade'), String(await fading()));
  await shot('times-2-perform');

  console.log('Blink');
  await mac(() => {
    const { store, ui } = window.thirdEye;
    const s = store.state;
    const scene = structuredClone({ chain: s.chain, mappings: [], lfos: s.lfos, macros: [], blink: s.blink });
    scene.chain = [{ uid: 'fx1', type: 'delay', bypass: false, mix: 1, target: 'all', params: {} }];
    scene.blink = { attack: 0, release: 0.33, scatter: 0, hold: false, jumps: [{ fx: 'fx1', key: 'spread', to: -1 }] };
    store.setScene(scene);
    ui.setView('edit');
    ui.setEditTab('blink');
  });
  const row = (key) => control.locator(`#blink-panel .param[data-key="${key}"]`);
  await row('attack').locator('.sync-switch').waitFor();
  check('attack and release each have Sync and a bar in seconds', (await row('attack').locator('.sync-switch').getAttribute('aria-pressed')) === 'false' && (await row('release').locator('.sync-switch').getAttribute('aria-pressed')) === 'false' && (await row('release').locator('.bar-field:not(.sync-steps) .bar-value').inputValue()) === '0.33 s');
  await row('attack').locator('.sync-switch').click();
  await row('release').locator('.sync-switch').click();
  const blink = () => mac(() => window.thirdEye.store.state.blink);
  check('Sync locks them: attack to half a beat, release to two beats', await settle(async () => (await blink()).attackBeats === 0.5 && (await blink()).releaseBeats === 2, 'blink locked'), JSON.stringify(await blink()));
  check('and each says what that comes to', (await row('attack').locator('.sync-note').textContent()) === '= 0.25 s at 120' && (await row('release').locator('.sync-note').textContent()) === '= 1.00 s at 120', `${await row('attack').locator('.sync-note').textContent()} | ${await row('release').locator('.sync-note').textContent()}`);
  {
    const r = await row('attack').locator('input.bar.steps').boundingBox();
    await control.mouse.click(r.x + r.width * (4.5 / 7), r.y + r.height / 2);
  }
  check('a click on the bar picks a length: attack over one bar', await settle(async () => (await blink()).attackBeats === 4, 'attack one bar'), JSON.stringify(await blink()));
  // The envelope, as the engine runs it: how long from the press to the top.
  const rise = await mac(() => new Promise((resolve) => {
    const { engine, store } = window.thirdEye;
    const began = performance.now();
    store.emit('blink');
    const look = () => {
      const { level, phase } = engine.blinkJump;
      if (phase !== 'attack' && phase !== 'idle') resolve({ ms: performance.now() - began, level });
      else if (performance.now() - began > 8000) resolve(null);
      else setTimeout(look, 20);
    };
    setTimeout(look, 60);
  }));
  check('a blink rises over one bar: about 2 s at 120', !!rise && rise.ms > 1700 && rise.ms < 2700, JSON.stringify(rise));
  await setTempo(240);
  check('the line follows the tempo', await settle(async () => (await row('attack').locator('.sync-note').textContent()) === '= 1.00 s at 240', 'note follows'), await row('attack').locator('.sync-note').textContent());
  await setTempo(30);
  check('a length the control cannot reach at this tempo is held, and it says so', await settle(async () => (await row('attack').locator('.sync-note').textContent()) === '1 bar is 8.0 s at 30: held at 5.0 s, the most this can do.', 'held'), await row('attack').locator('.sync-note').textContent());
  check('and its block is hatched', await row('attack').locator('input.bar.steps').evaluate((n) => n.style.background.includes('repeating-linear-gradient(135deg')));
  await setTempo(120);
  await shot('times-3-blink');

  console.log('the Time effect\'s reach');
  await mac(() => window.thirdEye.ui.setEditTab('params'));
  const reach = control.locator('.param[data-key="reach"]');
  await reach.locator('.sync-switch').waitFor();
  const reachNow = () => mac(() => window.thirdEye.engine.pipeline.cur.instances.get('fx1')?.values.reach);
  check('Reach has Sync; the other sliders do not', (await reach.locator('.sync-switch').count()) === 1 && (await control.locator('.param[data-key="delay"] .sync-switch, .param[data-key="spread"] .sync-switch, .param[data-key="mix"] .sync-switch').count()) === 0);
  check('it keeps its Fader and Mod buttons', (await reach.locator('.pin-toggle').count()) === 1 && (await reach.locator('.mod-toggle').count()) === 1);
  await reach.locator('.sync-switch').click();
  check('Sync locks it to one bar: the effect reaches back 2 s at 120', (await settle(() => mac(() => window.thirdEye.store.state.chain[0].sync?.reach === 4), 'reach locked')) && (await settle(async () => (await reachNow()) === 2, 'reach 2 s')) && (await reach.locator('.sync-note').textContent()) === '= 2.00 s at 120', `${await reachNow()} ${await reach.locator('.sync-note').textContent()}`);
  await setTempo(60);
  check('and 4 s at 60: it follows the tempo', await settle(async () => (await reachNow()) === 4, 'reach 4 s'), String(await reachNow()));
  {
    const r = await reach.locator('input.bar.steps').boundingBox();
    await control.mouse.click(r.x + r.width * 0.95, r.y + r.height / 2);
  }
  check('four bars at 60 is 16 s, more than Time can hold: held at 8 s, and said', (await settle(() => mac(() => window.thirdEye.store.state.chain[0].sync?.reach === 16), 'four bars')) && (await settle(async () => (await reachNow()) === 8, 'held at 8')) && (await reach.locator('.sync-note').textContent()) === '4 bars is 16.0 s at 60: held at 8.0 s, the most this can do.', `${await reachNow()} ${await reach.locator('.sync-note').textContent()}`);
  await setTempo(120);
  check('at 120 four bars is 8 s and fits', await settle(async () => (await reach.locator('.sync-note').textContent()) === '= 8.00 s at 120' && (await reachNow()) === 8, 'fits again'), await reach.locator('.sync-note').textContent());
  check('one beat at 120 is half a second, under what Time can do: its block is hatched', await reach.locator('input.bar.steps').evaluate((n) => n.style.background.includes('repeating-linear-gradient(135deg')));
  await shot('times-4-reach');
  await reach.locator('.sync-switch').click();
  check('Sync off: the slider\'s own seconds again', (await settle(() => mac(() => !window.thirdEye.store.state.chain[0].sync?.reach), 'reach free')) && (await settle(async () => (await reachNow()) === 1, 'reach 1 s')) && (await reach.locator('.bar-field:not(.sync-steps)').isVisible()));
  await reach.locator('.sync-switch').click();

  console.log('room, files and a reload');
  const fits = () => mac(() => [...document.querySelectorAll('.param, .edit-head')].filter((n) => n.offsetParent).every((n) => {
    const r = n.getBoundingClientRect();
    return [...n.querySelectorAll('.sync-bar *, .sync-field *')].every((c) => !c.offsetParent || c.getBoundingClientRect().right <= r.right + 0.5);
  }));
  check('nothing runs out of its row at 1440', await fits());
  await control.setViewportSize({ width: 1000, height: 800 });
  check('nor in a narrow window', await settle(fits, 'narrow'));
  await control.setViewportSize({ width: 1440, height: 1000 });
  // (Saved as /control saves it, then written and read as a show file.)
  await new Promise((r) => setTimeout(r, 400));
  const stored = await mac(() => ({ presets: localStorage.getItem('thirdeye.presets.v1'), shows: localStorage.getItem('thirdeye.shows.v1') }));
  const list = JSON.parse(stored.presets);
  const shows = JSON.parse(stored.shows);
  const live = shows.shows.find((x) => x.id === shows.live);
  const back = parseShowFile(exportShow(live, list));
  check('a show file carries the lengths', back.presets.some((p) => p.fadeBeats === 8) && back.steps.length === 3 && back.presets.every((p) => p.scene), JSON.stringify(back.presets.map((p) => p.fadeBeats)));
  const withStep = parseShowFile(exportShow({ ...live, steps: live.steps.map((x, i) => (i ? x : { ...x, fadeBeats: 2 })) }, list));
  check('a step\'s too', withStep.steps[0].fadeBeats === 2 && withStep.steps[1].fadeBeats === null, JSON.stringify(withStep.steps.map((x) => x.fadeBeats)));
  await new Promise((r) => setTimeout(r, 600));
  await control.reload();
  await waitFor(() => control.evaluate(() => window.thirdEye?.ui?.status?.renderFps > 0), { label: 'engine after a reload', timeout: 20000 });
  check('all of it is kept through a reload', await settle(() => mac(() => {
    const { store, ui } = window.thirdEye;
    return ui.presets.list[0].fadeBeats === 8 && store.state.globals.fadeBeats === 4 && store.state.blink.attackBeats === 4 && store.state.blink.releaseBeats === 2 && store.state.chain[0]?.sync?.reach === 16;
  }), 'kept'), JSON.stringify(await mac(() => ({ p: window.thirdEye.ui.presets.list[0].fadeBeats, g: window.thirdEye.store.state.globals.fadeBeats, b: window.thirdEye.store.state.blink, c: window.thirdEye.store.state.chain[0]?.sync }))));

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
