// An LFO's own settings and picture, in the boxes of the Modulation tab and
// on the LFOs tab (mock-ups S1, R1, D1, D2 and I1, design/sync/): the Sync
// switch and its one bar (Hz, or a row of lengths with one lit), 8 and 16
// bars, every place that shows the same LFO following the others, the
// waveform with what reaches the slider drawn on it and a dot that moves,
// and for a source that is not an LFO the meter of what reaches the slider.
//   node tests/lfo-sync.mjs        (SHOTS=<folder> saves pictures there)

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
  const lfo = (i) => mac((n) => window.thirdEye.store.state.lfos[n], i);
  const shot = async (name) => {
    if (shots) await control.screenshot({ path: `${shots}/${name}.png` });
  };
  // One effect, two sliders moved by LFO 2 and one by the beat.
  const setUp = () => mac(() => {
    const { store, ui } = window.thirdEye;
    const s = store.state;
    const scene = structuredClone({ chain: s.chain, mappings: s.mappings, lfos: s.lfos, macros: s.macros ?? [], blink: s.blink });
    scene.chain = [{ uid: 'fx1', type: 'thermal', bypass: false, mix: 1, target: 'all', params: {} }];
    const map = (id, source, key, extra) => ({ id, source, fx: 'fx1', key, amount: 0.5, offset: 0, smooth: 0, invert: false, mode: 'add', enabled: true, ...extra });
    scene.mappings = [map('m1', 'lfo.2', 'contrast'), map('m2', 'lfo.2', 'cycle'), map('m3', 'tempo.phase', 'mix')];
    store.setScene(scene);
    ui.setView('edit');
    ui.setEditTab('mods');
  });
  await setUp();
  const box = (id) => control.locator(`.mod[data-id="${id}"]`);
  await box('m1').waitFor();

  console.log('the box of a slider an LFO moves');
  check('it has the LFO drawn, not a meter', (await box('m1').locator('.lfo-scope').count()) === 1 && (await box('m1').locator('.mod-meter').count()) === 0);
  check('it says the LFO is shared, and with how many', (await box('m1').locator('.lfo-shared').textContent()) === 'LFO 2 is shared: it also moves 1 other slider in this preset.', await box('m1').locator('.lfo-shared').textContent());
  check('the LFO\'s shape is there: six pictures', (await box('m1').locator('.choice.shape button').count()) === 6 && (await box('m1').locator('.choice.shape button[aria-checked=true]').getAttribute('title')) === 'Sine');
  const sync = (id) => box(id).locator('.sync-switch');
  const steps = (id) => box(id).locator('input.bar.steps');
  const said = (id) => box(id).locator('.sync-steps .bar-value');
  const hz = (id) => box(id).locator('.sync-bar .bar-field:not(.sync-steps)');
  check('and its rate: a Sync switch (off) with the metronome and the word, and the bar in Hz', (await sync('m1').getAttribute('aria-pressed')) === 'false' && (await sync('m1').locator('svg path').count()) === 1 && (await sync('m1').textContent()) === 'Sync' && (await hz('m1').isVisible()) && (await steps('m1').isHidden()) && (await hz('m1').locator('.bar-value').inputValue()) === '0.25 Hz', await hz('m1').locator('.bar-value').inputValue());
  check('a slider moved by the beat has neither: a meter, and no LFO rows', (await box('m3').locator('.mod-meter.reach').count()) === 1 && (await box('m3').locator('.lfo-scope, .sync-bar, .choice.shape, .lfo-shared').count()) === 0);
  await shot('sync-1-free');

  console.log('Sync');
  await sync('m1').click();
  check('Sync on locks the LFO to one bar', (await settle(async () => (await lfo(1)).sync === 4, 'synced')) && (await sync('m1').getAttribute('aria-pressed')) === 'true');
  check('the bar is now a row of lengths, and says which', (await steps('m1').isVisible()) && (await hz('m1').isHidden()) && (await said('m1').inputValue()) === '1 bar' && (await steps('m1').getAttribute('aria-valuetext')) === '1 bar' && (await steps('m1').getAttribute('max')) === '8', await said('m1').inputValue());
  check('the other box this LFO is in follows', await settle(async () => (await sync('m2').getAttribute('aria-pressed')) === 'true' && (await said('m2').inputValue()) === '1 bar', 'other box'));
  // One block lit: where the ink runs from and to in the bar's background.
  const lit = (id) => steps(id).evaluate((n) => {
    const m = n.style.background.match(/transparent ([\d.]+)%, var\(--ink\) [\d.]+%, var\(--ink\) ([\d.]+)%/);
    return m ? [Number(m[1]), Number(m[2])] : null;
  });
  const span = await lit('m1');
  check('one block is lit, the fifth of nine, not everything up to it', !!span && Math.abs(span[0] - 400 / 9) < 0.1 && Math.abs(span[1] - 500 / 9) < 0.1, JSON.stringify(span));
  const press = async (id, share) => {
    const r = await steps(id).boundingBox();
    await control.mouse.click(r.x + r.width * share, r.y + r.height / 2);
  };
  await press('m1', 0.02);
  check('the left end is the slowest: 16 bars', (await settle(async () => (await lfo(1)).sync === 64, '16 bars')) && (await said('m1').inputValue()) === '16 bars', await said('m1').inputValue());
  await press('m1', 0.98);
  check('the right end is the fastest: a quarter of a beat', (await settle(async () => (await lfo(1)).sync === 0.25, 'quarter')) && (await said('m1').inputValue()) === '1/4 beat', await said('m1').inputValue());
  await press('m1', 1.5 / 9);
  check('a click picks the block it lands in', (await settle(async () => (await lfo(1)).sync === 32, '8 bars')) && (await said('m1').inputValue()) === '8 bars', await said('m1').inputValue());
  {
    const r = await steps('m1').boundingBox();
    await control.mouse.move(r.x + r.width * 0.2, r.y + r.height / 2);
    await control.mouse.down();
    await control.mouse.move(r.x + r.width * (6.5 / 9), r.y + r.height / 2, { steps: 5 });
    await control.mouse.up();
  }
  check('a drag along it goes block by block', (await settle(async () => (await lfo(1)).sync === 1, 'dragged')) && (await said('m1').inputValue()) === '1 beat', await said('m1').inputValue());
  await steps('m1').focus();
  await control.keyboard.press('ArrowLeft');
  check('the arrow keys move it one block', await settle(async () => (await lfo(1)).sync === 2 && (await said('m1').inputValue()) === '2 beats', 'arrow'), await said('m1').inputValue());
  await shot('sync-2-synced');
  await sync('m1').click();
  check('Sync off: the rate in Hz again, as it was', (await settle(async () => (await lfo(1)).sync === 0, 'free')) && (await hz('m1').isVisible()) && (await steps('m1').isHidden()) && (await hz('m1').locator('.bar-value').inputValue()) === '0.25 Hz' && (await lfo(1)).rate === 0.25);
  await sync('m1').click();
  check('and on again: the length it had', await settle(async () => (await lfo(1)).sync === 2 && (await said('m1').inputValue()) === '2 beats', 'back'), await said('m1').inputValue());
  check('a locked LFO keeps the tempo\'s time: one cycle every two beats', await settle(() => mac(() => {
    const { engine } = window.thirdEye;
    // (As of the frame the LFO was last worked out in.)
    const beats = engine.tempo.beats(engine.tempo.frameAt) / 2;
    const d = Math.abs(engine.mod.lfoState[1].phase - (beats - Math.floor(beats)));
    return Math.min(d, 1 - d) < 0.08;
  }), 'in time'));

  console.log('the picture of the LFO');
  const scope = (id) => box(id).locator('.lfo-scope');
  const points = (id, cls) => scope(id).locator(`polyline.${cls}`).evaluate((n) => (n.getAttribute('points') || '').split(' ').filter(Boolean).map((p) => p.split(',').map(Number)));
  const told = await mac(() => new Promise((resolve) => window.thirdEye.bus.on('sources', (m) => resolve(m.lfos ?? null))));
  check('the engine says where each LFO is in its cycle', Array.isArray(told) && told.length === 4 && told.every((l) => l.phase >= 0 && l.phase < 1 && l.cps > 0 && (l.turn === 0 || l.turn === 1)) && Math.abs(told[1].cps - 1) < 0.01, JSON.stringify(told?.[1]));
  const ghost = await points('m1', 'ghost');
  const live = await points('m1', 'live');
  const reach = (list) => Math.max(...list.map((p) => Math.abs(p[1] - 22)));
  check('the shape is drawn faint at full height, and what reaches the slider on it, half as high', ghost.length > 40 && live.length === ghost.length && Math.abs(reach(ghost) - 18) < 0.2 && Math.abs(reach(live) - 9) < 0.2, `${reach(ghost)} ${reach(live)}`);
  const dotAt = () => scope('m1').locator('.dot').evaluate((n) => parseFloat(n.style.left));
  const seen = new Set();
  for (let i = 0; i < 12; i++) {
    seen.add(Math.round(await dotAt()));
    await new Promise((r) => setTimeout(r, 120));
  }
  check('a dot rides along it', seen.size > 4, [...seen].join(' '));
  await mac(() => window.thirdEye.store.patchItem('mappings', 'm1', { amount: -1 }));
  const flipped = await settle(async () => {
    const now = await points('m1', 'live');
    const g = await points('m1', 'ghost');
    return now.length === g.length && now.every((p, i) => Math.abs(p[1] - 22 + (g[i][1] - 22)) < 0.2);
  }, 'flipped');
  check('a negative amount turns it over', flipped);
  await mac(() => window.thirdEye.store.patchItem('mappings', 'm1', { amount: 0 }));
  check('no amount, and it is flat: nothing reaches the slider', await settle(async () => reach(await points('m1', 'live')) < 0.1, 'flat'));
  await mac(() => window.thirdEye.store.patchItem('mappings', 'm1', { amount: 0.5, offset: 1 }));
  check('an offset lifts it: all of it above the middle', await settle(async () => {
    const now = await points('m1', 'live');
    return Math.max(...now.map((p) => p[1])) <= 22.1;
  }, 'lifted'));
  await mac(() => window.thirdEye.store.patchItem('mappings', 'm1', { offset: 0 }));
  await box('m1').locator('.choice.shape button[data-value="square"]').click();
  check('choosing a shape here changes the LFO, the picture, and the other box', (await settle(async () => (await lfo(1)).shape === 'square' && (await points('m1', 'ghost')).length === 8, 'square')) && (await box('m2').locator('.choice.shape button[aria-checked=true]').getAttribute('title')) === 'Square', String((await points('m1', 'ghost')).length));
  await box('m1').locator('.choice.shape button[data-value="random"]').click();
  check('Random steps cannot be drawn ahead: the dot keeps to the right half, the cycle in progress', (await settle(async () => (await lfo(1)).shape === 'random', 'random')) && (await settle(async () => (await dotAt()) >= 50, 'right half')), String(await dotAt()));
  await shot('sync-3-random');
  await box('m1').locator('.choice.shape button[data-value="saw"]').click();

  console.log('the meter of a source that is not an LFO');
  const fill = () => box('m3').locator('.mod-meter i').evaluate((n) => ({ left: parseFloat(n.style.left), width: parseFloat(n.style.width), bipolar: n.parentNode.classList.contains('bipolar') }));
  check('added to the dialled value: from the middle, as far as the amount lets it', await settle(async () => {
    const f = await fill();
    return f.bipolar && f.left === 50 && f.width > 1 && f.width <= 25.01;
  }, 'reach'), JSON.stringify(await fill()));
  await mac(() => window.thirdEye.store.patchItem('mappings', 'm3', { amount: -0.5 }));
  check('a negative amount: to the left of the middle', await settle(async () => {
    const f = await fill();
    return f.bipolar && f.left < 50 && f.left >= 24.99 && Math.abs(f.left + f.width - 50) < 0.01;
  }, 'left'), JSON.stringify(await fill()));
  await mac(() => window.thirdEye.store.patchItem('mappings', 'm3', { amount: 0.5, mode: 'set' }));
  check('replacing the value: from the slider\'s low end', await settle(async () => {
    const f = await fill();
    return !f.bipolar && f.left === 0 && f.width > 1 && f.width <= 50.01;
  }, 'set'), JSON.stringify(await fill()));

  console.log('the LFOs tab, to match');
  await mac(() => window.thirdEye.ui.setEditTab('lfos'));
  const row = (i) => control.locator('#lfo-panel .lfo').nth(i);
  check('each LFO has its picture, its shape and its rate with Sync; the old row of note values is gone', (await control.locator('#lfo-panel .lfo').count()) === 4 && (await control.locator('#lfo-panel .lfo-scope').count()) === 4 && (await control.locator('#lfo-panel .sync-bar').count()) === 4 && (await control.locator('#lfo-panel .choice.shape').count()) === 4 && (await control.locator('#lfo-panel .choice.sync, #lfo-panel .mod-meter').count()) === 0);
  check('LFO 2 is as the box left it', (await row(1).locator('.sync-switch').getAttribute('aria-pressed')) === 'true' && (await row(1).locator('.sync-steps .bar-value').inputValue()) === '2 beats' && (await row(1).locator('.choice.shape button[aria-checked=true]').getAttribute('title')) === 'Ramp up');
  check('its picture is the shape alone, at full height, with the dot moving', (await row(1).locator('polyline.ghost').getAttribute('points')) === '' && (await settle(async () => {
    const a = await row(1).locator('.dot').evaluate((n) => n.style.left);
    await new Promise((r) => setTimeout(r, 200));
    return a !== (await row(1).locator('.dot').evaluate((n) => n.style.left));
  }, 'tab dot')));
  await row(0).locator('.sync-switch').click();
  check('Sync works here too', await settle(async () => (await lfo(0)).sync === 4 && (await row(0).locator('.sync-steps .bar-value').inputValue()) === '1 bar', 'tab sync'));
  await row(1).locator('.sync-switch').click();
  await mac(() => window.thirdEye.ui.setEditTab('mods'));
  check('and what is changed here shows in the boxes', await settle(async () => (await sync('m1').getAttribute('aria-pressed')) === 'false' && (await hz('m1').isVisible()), 'boxes follow'));
  await sync('m1').click();
  await press('m1', 0.02);
  await settle(async () => (await lfo(1)).sync === 64, '16 bars again');
  await shot('sync-4-tab');

  console.log('room, and a reload');
  const fits = () => mac(() => [...document.querySelectorAll('.mod, #lfo-panel .lfo')].filter((n) => n.offsetParent).every((n) => {
    const r = n.getBoundingClientRect();
    return n.scrollWidth <= n.clientWidth + 1 && [...n.querySelectorAll('.sync-bar *, .lfo-scope, .choice.shape')].every((c) => !c.offsetParent || c.getBoundingClientRect().right <= r.right + 0.5);
  }));
  check('nothing runs out of its box at 1440', await fits());
  await control.setViewportSize({ width: 1000, height: 800 });
  check('nor in a narrow window', await settle(fits, 'narrow'));
  await shot('sync-5-narrow');
  await control.setViewportSize({ width: 1440, height: 1000 });
  await new Promise((r) => setTimeout(r, 600));
  await control.reload();
  await waitFor(() => control.evaluate(() => window.thirdEye?.ui?.status?.renderFps > 0), { label: 'engine after a reload', timeout: 20000 });
  await mac(() => {
    window.thirdEye.ui.setView('edit');
    window.thirdEye.ui.setEditTab('mods');
  });
  check('16 bars is kept through a reload', (await settle(async () => (await lfo(1)).sync === 64, 'kept')) && (await said('m1').inputValue()) === '16 bars', JSON.stringify(await lfo(1)));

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
