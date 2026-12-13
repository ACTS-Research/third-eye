// A pairing server that is slow to answer, or never answers, while a phone
// is paired and its picture is arriving. Nothing about the phone's link
// depends on that server once it is up, so the picture and the controls must
// carry on, however long a new registration takes; and when the server is
// back both ends must be able to find each other through it again.
// (tests/phone.mjs stops the server outright: that is refused at once and
// never met this.)
//   node tests/slow-signal.mjs

import { benignError, check, failureCount, launch, openSession, sleep, startPeerServer, startSilentServer, startSite, stopPeerServer, waitFor } from './lib.mjs';

const site = await startSite();
let peerServer = await startPeerServer();
let silent = null;
const browser = await launch();
const errors = [];
const settle = (fn, label, timeout = 15000) => waitFor(fn, { label, timeout }).then(() => true, () => false);

try {
  const { control, output, phone } = await openSession(browser, site, peerServer, errors);
  const mac = (fn, arg) => output.evaluate(fn, arg);
  const frames = () => mac(() => window.thirdEye.engine.inputs.feeds.phone.frames);
  const room = () => control.evaluate(() => window.thirdEye.store.state.net.room);
  // The link as it stands: the same call and data link as at the start?
  const macLink = () => mac(() => {
    const l = window.thirdEye.engine.link;
    return { sameCall: !!l.call && l.call === window.__call, sameConn: !!l.conn && l.conn === window.__conn, media: l.call?.peerConnection?.connectionState ?? 'none', signal: l.signal, heardAgo: Math.round(performance.now() - l.lastHeardAt) };
  });
  const phoneLink = () => phone.evaluate(() => {
    const l = window.thirdEyePhone.link;
    return { sameCall: !!l.call && l.call === window.__call, sameConn: !!l.conn && l.conn === window.__conn, ...l.state };
  });
  // Watches the picture for `ms`: the longest wait for a new frame, and
  // whether the Mac ever lost the call it had.
  const watchPicture = async (ms) => {
    const until = Date.now() + ms;
    let last = await frames();
    let lastAt = Date.now();
    let longest = 0;
    let lostAt = null;
    const began = Date.now();
    while (Date.now() < until) {
      await sleep(200);
      const n = await frames();
      const now = Date.now();
      if (n > last) {
        last = n;
        lastAt = now;
      }
      longest = Math.max(longest, now - lastAt);
      if (lostAt === null && !(await macLink()).sameCall) lostAt = now - began;
    }
    return { longest, lostAt };
  };
  const goSilent = async () => {
    await stopPeerServer(peerServer);
    peerServer = null;
    silent = await startSilentServer();
    await waitFor(async () => (await macLink()).signal !== 'open', { label: 'the Mac notices its line to the pairing server is gone', timeout: 20000 });
  };
  const comeBack = async () => {
    await silent.close();
    silent = null;
    peerServer = await startPeerServer();
  };

  await waitFor(async () => (await frames()) > 10, { label: 'picture arriving', timeout: 30000 });
  await mac(() => {
    window.__call = window.thirdEye.engine.link.call;
    window.__conn = window.thirdEye.engine.link.conn;
  });
  await phone.evaluate(() => {
    window.__call = window.thirdEyePhone.link.call;
    window.__conn = window.thirdEyePhone.link.conn;
  });
  const firstRoom = await room();
  const hostId = `third-eye-cam-${firstRoom.toLowerCase()}-host`;
  // The page must be older than the Mac's deadline for a registration
  // (15 s): the fault was a retry being timed from when the page started.
  console.log('paired; letting the session grow older than the registration deadline');
  await sleep(17000);
  const steady = await watchPicture(3000);
  check('the picture arrives steadily before anything is touched', steady.lostAt === null && steady.longest < 1500, `longest wait for a frame ${steady.longest} ms`);

  console.log('a pairing server that says nothing for a few seconds');
  await goSilent();
  let seen = await watchPicture(5000);
  let m = await macLink();
  check('the Mac keeps the video call it had', seen.lostAt === null && m.sameCall && m.media === 'connected', seen.lostAt === null ? JSON.stringify(m) : `closed ${seen.lostAt} ms after the pairing server went silent`);
  check('the picture keeps arriving', seen.longest < 1500, `longest wait for a frame ${seen.longest} ms`);
  check('the control link is the same one, and the phone is still heard on it', m.sameConn && m.heardAgo < 3000, JSON.stringify(m));
  await comeBack();
  check('when the server answers again the Mac registers, on the call it had', (await settle(async () => (await macLink()).signal === 'open', 'registered', 30000)) && (await macLink()).sameCall, JSON.stringify(await macLink()));
  check('and so does the phone', await settle(async () => (await phoneLink()).signal === 'open', 'phone registered', 30000), JSON.stringify(await phoneLink()));

  console.log('a pairing server that says nothing for longer than the deadline');
  await goSilent();
  seen = await watchPicture(28000);
  m = await macLink();
  let p = await phoneLink();
  check('the Mac keeps the video call it had, past its deadline', seen.lostAt === null && m.sameCall && m.media === 'connected', seen.lostAt === null ? JSON.stringify(m) : `closed ${seen.lostAt} ms after the pairing server went silent`);
  check('the picture keeps arriving', seen.longest < 1500, `longest wait for a frame ${seen.longest} ms`);
  check('the phone keeps its call and its control link, and says it is live', p.sameCall && p.sameConn && p.data === 'open' && !p.silent && p.media === 'connected', JSON.stringify(p));
  await phone.evaluate(() => window.thirdEyePhone.link.send({ t: 'preview', on: true }));
  check('a message from the phone still reaches the Mac', await settle(() => mac(() => window.thirdEye.engine.link.wantsPreview === true), 'message', 5000));
  await phone.evaluate(() => window.thirdEyePhone.link.send({ t: 'preview', on: false }));
  const tries = (id) => silent.attempts.filter((a) => a.id === id).length;
  const phoneId = await phone.evaluate(() => window.thirdEyePhone.link.peer?._lastServerId ?? '');
  check('meanwhile the Mac gave up on the attempt that got no answer and tried again', tries(hostId) >= 2, `${tries(hostId)} attempts`);
  check('and so did the phone', !!phoneId && tries(phoneId) >= 2, `${tries(phoneId)} attempts`);
  check('the room code is the one it was', (await room()) === firstRoom, await room());

  console.log('the server comes back');
  await comeBack();
  check('the Mac registers again by itself', await settle(async () => (await macLink()).signal === 'open', 'registered', 40000), JSON.stringify(await macLink()));
  check('the phone registers again by itself', await settle(async () => (await phoneLink()).signal === 'open', 'phone registered', 40000), JSON.stringify(await phoneLink()));
  m = await macLink();
  check('still on the call and the control link it had all along', m.sameCall && m.sameConn && (await room()) === firstRoom, JSON.stringify(m));

  console.log('and pairing through it works again');
  // A video call that really does die: the two ends must find each other
  // through the pairing server, which proves both are registered for real.
  const before = await frames();
  await phone.evaluate(() => window.thirdEyePhone.link.call.peerConnection.close());
  check('a call that dies is made again by itself', await settle(async () => {
    const l = await mac(() => {
      const k = window.thirdEye.engine.link;
      return { fresh: !!k.call && k.call !== window.__call, media: k.call?.peerConnection?.connectionState };
    });
    return l.fresh && l.media === 'connected';
  }, 'new call', 30000));
  check('and the picture arrives on it', await settle(async () => (await frames()) > before + 10, 'frames on the new call', 20000));

  const real = errors.filter((e) => !benignError(e));
  check('no unexpected console errors', real.length === 0, real.slice(0, 3).join(' | '));
} catch (err) {
  check('the suite ran to the end', false, err.stack ?? String(err));
} finally {
  await browser.close();
  await site.close();
  if (silent) await silent.close();
  if (peerServer) await stopPeerServer(peerServer);
}
console.log(failureCount() ? `\n${failureCount()} check(s) failed` : '\nall checks passed');
process.exit(failureCount() ? 1 : 0);
