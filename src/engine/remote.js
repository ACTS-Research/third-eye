// Host side of the phone link. The page hosting the engine registers with the
// signaling server under an id derived from the room code and waits. The phone calls in with
// its camera (a PeerJS media connection) and opens a data connection.
//
// A watchdog owns all recovery: whatever breaks, the next tick repairs it.
// Existing peer-to-peer connections are never torn down just because the
// signaling server went away, or is slow to answer: while a phone is linked
// only the line to that server is retried (see tick()).

//
// There is a second way in that needs no signaling server: a direct link,
// whose handshake travels by QR code (makeOffer / acceptAnswer; see
// src/shared/direct.js) or, between two windows of this browser, over a link
// that already exists (an introduction). A direct link fills the same two
// slots, `conn` and `call`, as a PeerJS one, so everything else is unaware.

import { Peer } from 'peerjs';
import { DirectCall, DirectConn, MAIN_CHANNEL, buildAnswer, packOffer, randomId, restrictCodecs, slimOffer, unpackAnswer } from '../shared/direct.js';
import { hostPeerId, peerOptions } from '../shared/net.js';
import { preferCodec } from '../shared/sdp.js';
import { RETURN_KBPS } from './return-feed.js';

const TICK_MS = 1000;
const PHONE_TIMEOUT_MS = 4000;
const CONNECT_TIMEOUT_MS = 15000;
// How long after a start "room code taken" is put down to the window that
// just handed over, and simply tried again.
const HANDOVER_MS = 4000;
// How long a room code may read as taken before a new one is made. A
// registration left behind by a reload or a dropped network is cleared by
// the pairing server within a minute; a phone on the old code then finds
// this Mac again by itself, which it never could on a new code.
const ROOM_TAKEN_MS = 75000;
// A phone that is paired keeps its place: another phone that dials the same
// room code is turned away until the paired one has been silent this long.
// (Phones are told apart by an id each keeps in its own storage and sends
// as it connects; the paired phone itself may redial at any time.)
const HOLD_PLACE_MS = 30000;

// A phone whose request keeps arriving through the pairing server while no
// link to it opens: after this long it is taken for a network that keeps
// devices apart, and forgotten this long after the last request.
const KNOCK_BLOCKED_MS = 8000;
const KNOCK_FORGET_MS = 25000;

export class PhoneLink {
  constructor(feed, getNet, onMessage) {
    this.feed = feed;
    this.getNet = getNet;
    this.onMessage = onMessage;
    this.peer = null;
    this.call = null;
    this.conn = null;
    this.signal = 'connecting';
    this.error = '';
    this.openedAt = 0;
    // When the attempt to register that is under way began: a first one
    // (open()) or a reconnect of the same peer. Each has its own deadline.
    this.triedAt = 0;
    this.lastReconnectAt = 0;
    this.lastHeardAt = 0;
    this.phoneInfo = null;
    this.device = ''; // the id of the phone that is paired
    this.turnedAway = 0; // other phones refused, for the status and the tests
    this.holdMs = HOLD_PLACE_MS;
    // True while the phone is deliberately not sending (camera restart, page
    // hidden): frames that still trickle in are ignored so the last good
    // one stays up.
    this.hold = false;
    this.stats = {};
    this.prevStats = null;
    this.key = '';
    this.onData = null; // a data connection arrived (not yet open)
    this.onOpenData = null;
    // A direct link being set up: offered, perhaps answered, not yet in use.
    this.pending = null;
    this.direct = false; // the link in use is a direct one
    this.lostDirect = false; // ...and it broke: only a new handshake brings it back
    this.takenWaitMs = ROOM_TAKEN_MS;
    // Nothing is registered until resume(): the engine decides when.
    this.stopped = true;
    setInterval(() => this.tick(), TICK_MS);
  }

  open() {
    // Only the signaling side starts over: a direct link does not depend on
    // it and must outlive every retry.
    this.destroy({ keepDirect: true });
    const net = this.getNet();
    // A new room code is a fresh start: nobody holds a place under it yet.
    if (this.key && this.key.split('|')[0] !== net.room) this.device = '';
    this.key = `${net.room}|${net.signal}`;
    // After a failed attempt keep saying "unreachable" while retrying, rather
    // than flipping back to "connecting" every few seconds.
    // A taken room code stays reported as exactly that while retrying.
    if (!this.taken) {
      this.signal = this.failures ? 'disconnected' : 'connecting';
      if (!this.failures) this.error = '';
    }
    this.openedAt = performance.now();
    this.triedAt = this.openedAt;

    let peer;
    try {
      peer = new Peer(hostPeerId(net.room), peerOptions(net.signal));
    } catch (err) {
      this.signal = 'error';
      this.error = String(err.message ?? err);
      return;
    }
    this.peer = peer;
    peer.on('open', () => {
      if (peer !== this.peer) return;
      this.signal = 'open';
      this.error = '';
      this.failures = 0;
      this.taken = false;
    });
    peer.on('disconnected', () => {
      if (peer === this.peer && !this.taken) {
        this.signal = 'disconnected';
        this.failures = (this.failures ?? 0) + 1;
      }
    });
    peer.on('error', (err) => {
      if (peer !== this.peer) return;
      if (err.type === 'unavailable-id') {
        if (performance.now() - this.resumedAt < HANDOVER_MS) {
          this.handoverRetry = true;
          return;
        }
        const now = performance.now();
        if (!this.taken) this.takenSince = now;
        this.taken = true;
        // No other window in this browser holds it (only one hosts the
        // engine), so it is a registration left behind (which clears by
        // itself) or another computer (which does not).
        if (now - this.takenSince > this.takenWaitMs) {
          this.taken = false;
          this.onRoomTaken?.();
          return;
        }
        this.signal = 'error';
        this.error = 'This room code is still registered from before, or is in use on another computer. Trying again for about a minute; if it stays taken a new room code is made and the phone must scan it.';
      } else if (err.type !== 'peer-unavailable') {
        this.error = err.type ?? String(err);
      }
    });
    peer.on('call', (call) => {
      if (peer === this.peer) this.acceptCall(call);
    });
    peer.on('connection', (conn) => {
      if (peer === this.peer) this.acceptData(conn);
    });
  }

  destroy({ keepDirect = false } = {}) {
    const { peer } = this;
    this.peer = null;
    // Closed by hand first: PeerJS skips every other connection of a peer
    // when it is destroyed, which would leave the video call open and still
    // decoding in a window that no longer shows it.
    for (const key of ['call', 'conn']) {
      const c = this[key];
      if (!c || (keepDirect && c.direct)) continue;
      this[key] = null;
      this.closeLink(c);
    }
    if (!keepDirect) {
      this.dropPending();
      this.direct = false;
      // Shut down on purpose (the engine stopping, the second phone
      // switched off): the place is no longer held for anyone.
      this.device = '';
    }
    try {
      peer?.destroy();
    } catch {
      /* already gone */
    }
  }

  closeLink(c) {
    const pc = c?.peerConnection;
    try {
      c?.close();
    } catch {
      /* already closed */
    }
    try {
      pc?.close();
    } catch {
      /* already closed */
    }
  }

  // Releases the room code and stays away until resume().
  shutdown() {
    this.stopped = true;
    this.destroy();
    this.signal = 'connecting';
    this.error = '';
    this.phoneInfo = null;
    this.hold = false;
    this.lostDirect = false;
    this.stats = {};
    this.prevStats = null;
  }

  // Registers (again) under the room code. A code another window of this
  // browser held until a moment ago can still read as taken for an instant,
  // so the first attempts after a start retry quickly and do not count
  // towards moving to a new code.
  resume() {
    if (!this.stopped) return;
    this.stopped = false;
    this.taken = false;
    this.failures = 0;
    this.resumedAt = performance.now();
    // A direct link made while this engine was stopped (an introduction) is
    // ready to use the moment it starts.
    const spare = this.pending?.main.readyState === 'open' ? this.pending : null;
    this.open();
    if (spare) this.adopt(spare);
  }

  // ------------------------------------------------------ direct links ---

  // First half of a direct handshake. Returns the offer to hand to the phone
  // (by QR code, or through an introduction).
  async makeOffer(codec) {
    this.dropPending();
    const pc = new RTCPeerConnection({ iceServers: [] });
    const main = pc.createDataChannel(MAIN_CHANNEL.label, MAIN_CHANNEL.options);
    const video = pc.addTransceiver('video', { direction: 'recvonly' });
    restrictCodecs(video, codec);
    const p = { id: randomId(), pc, main, video, slim: '', state: 'offered', madeAt: performance.now() };
    this.pending = p;
    // A stopped engine keeps the link in reserve; resume() takes it up.
    main.onopen = () => {
      if (this.pending === p && !this.stopped) this.adopt(p);
    };
    // The phone can answer an introduction over a link held in reserve.
    main.onmessage = (e) => {
      if (this.pending !== p) return;
      try {
        this.onMessage?.(JSON.parse(e.data));
      } catch {
        /* not ours */
      }
    };
    await pc.setLocalDescription(await pc.createOffer());
    p.slim = slimOffer(pc.localDescription.sdp);
    return { id: p.id, offer: await packOffer(p.id, p.slim) };
  }

  // Second half: the phone's token. The link comes up by itself after this.
  async acceptAnswer(token) {
    const answer = unpackAnswer(token);
    const p = this.pending;
    if (!p || p.id !== answer.id) {
      const err = new Error('That code belongs to an earlier attempt. Scan the code on the Mac again with the phone.');
      err.stale = true;
      throw err;
    }
    if (p.state !== 'offered') return; // the same code read twice
    p.state = 'answered';
    await p.pc.setRemoteDescription({ type: 'answer', sdp: buildAnswer(p.slim, answer) });
  }

  dropPending() {
    const p = this.pending;
    this.pending = null;
    try {
      p?.pc.close();
    } catch {
      /* already closed */
    }
  }

  // Whether a link is waiting in reserve, connected and unused.
  get spareReady() {
    return this.pending?.main.readyState === 'open';
  }

  // Whether this window can reach the phone on a direct link, in use or in
  // reserve, and so introduce another window to it.
  get canIntroduce() {
    return this.stopped ? this.spareReady : this.direct && !!this.conn?.open;
  }

  // Introductions. A direct link cannot be rebuilt through a server, so
  // before the picture moves to another window of this browser, that window
  // makes its own link to the phone: its offer travels here over the bus
  // and on to the phone over a link this window has; the phone's answer
  // comes back the same way. Returns false if this window has no such link.
  relay(msg) {
    if (!this.canIntroduce) return false;
    if (this.stopped) this.pending.main.send(JSON.stringify(msg));
    else this.conn.send(msg);
    return true;
  }

  // Puts a finished direct link to use, in place of whatever was there.
  adopt(p) {
    this.pending = null;
    for (const key of ['call', 'conn']) {
      const old = this[key];
      this[key] = null;
      this.closeLink(old);
    }
    this.direct = true;
    this.lostDirect = false;
    const conn = new DirectConn(p.pc, p.main);
    const call = new DirectCall(p.pc);
    this.acceptData(conn);
    this.watchCall(call);
    call.emit('stream', new MediaStream([p.video.receiver.track]));
    conn.emit('open');
  }

  // Called when the room code or signaling server changes.
  refresh() {
    const net = this.getNet();
    if (this.key !== `${net.room}|${net.signal}`) {
      this.taken = false;
      this.failures = 0;
      this.open();
    }
  }

  // The phone's call is answered with the small copy of the finished
  // picture (return-feed.js), which stays silent until the phone asks to
  // see it.
  // Whether a connection from `device` must wait: another phone is paired
  // here and has been heard from lately. A page that sends no id (an older
  // copy of the phone page) is never turned away.
  holdsAgainst(device) {
    // (Not "while its link is open": a reload, a redial or a short drop
    // closes the link for a moment, and a phone waiting on the same code
    // must not get in through that gap.)
    return !!device && !!this.device && device !== this.device && performance.now() - this.lastHeardAt < this.holdMs;
  }

  acceptCall(call) {
    if (this.holdsAgainst(call.metadata?.device)) {
      try {
        call.close();
      } catch {
        /* never answered */
      }
      return;
    }
    this.watchCall(call);
    call.answer(this.getReturnStream?.() ?? undefined, { sdpTransform: (sdp) => preferCodec(sdp, this.getCodec?.()) });
    const pc = call.peerConnection;
    pc?.addEventListener('connectionstatechange', () => {
      if (pc.connectionState === 'connected') this.tuneReturn(pc);
    });
  }

  // Keeps what goes back to the phone small: it shares the air with the
  // camera picture coming the other way, which matters more.
  async tuneReturn(pc) {
    const sender = pc.getSenders().find((s) => s.track?.kind === 'video');
    if (!sender) return;
    try {
      const params = sender.getParameters();
      if (!params.encodings?.length) params.encodings = [{}];
      params.encodings[0].maxBitrate = RETURN_KBPS * 1000;
      params.encodings[0].maxFramerate = 15;
      await sender.setParameters(params);
    } catch (err) {
      console.warn('[phone] could not tune the return picture', err);
    }
  }

  watchCall(call) {
    const old = this.call;
    this.call = call;
    this.prevStats = null;
    if (old && old !== call) old.close();
    call.on('stream', (stream) => {
      if (call !== this.call) return;
      this.hold = false;
      this.feed.setStream(stream);
      // Ask for the smallest jitter buffer the network allows: latency
      // matters more here than the odd dropped frame.
      for (const receiver of call.peerConnection?.getReceivers() ?? []) {
        try {
          receiver.jitterBufferTarget = 0;
          receiver.playoutDelayHint = 0;
        } catch {
          /* not supported */
        }
      }
    });
    call.on('close', () => {
      if (this.call === call) this.call = null;
    });
    call.on('error', (err) => console.warn('[phone] media error', err));
  }

  acceptData(conn) {
    const device = conn.metadata?.device ?? '';
    if (this.holdsAgainst(device)) {
      // Told why, then let go. The paired phone never notices.
      this.turnedAway++;
      conn.on('open', () => {
        try {
          conn.send({ t: 'busy', second: !!this.getNet().second && !this.isSecond });
        } catch {
          /* gone already */
        }
        setTimeout(() => this.closeLink(conn), 800);
      });
      conn.on('error', () => {});
      return;
    }
    // A phone knocking: its request has come through the pairing server.
    // If the link then never opens, the network is keeping the two apart
    // (status() says so after a few seconds of it).
    if (!conn.direct) {
      const now = performance.now();
      if (!this.knockSince || now - this.knockAt > KNOCK_FORGET_MS) this.knockSince = now;
      this.knockAt = now;
    }
    const old = this.conn;
    this.conn = conn;
    // (A direct link is made at the Mac, by the operator: it always may.)
    if (!conn.direct) this.device = device;
    // Whatever the last link was, this one says which kind is in use now.
    this.direct = !!conn.direct;
    if (!conn.direct) this.lostDirect = false;
    if (old && old !== conn) old.close();
    this.onData?.(conn);
    conn.on('open', () => {
      if (conn !== this.conn) return;
      this.hold = false;
      this.knockSince = 0;
      this.lastHeardAt = performance.now();
      this.onOpenData?.(conn);
    });
    conn.on('data', (msg) => {
      if (conn !== this.conn || !msg || typeof msg !== 'object') return;
      this.lastHeardAt = performance.now();
      if (msg.t === 'ping') {
        conn.send({ t: 'pong', ts: msg.ts });
      } else if (msg.t === 'hold') {
        this.hold = !!msg.on;
      } else if (msg.t === 'info') {
        this.phoneInfo = { ...this.phoneInfo, ...msg.info };
      } else {
        this.onMessage?.(msg);
      }
    });
    conn.on('close', () => {
      if (this.conn === conn) this.conn = null;
    });
    conn.on('error', (err) => console.warn('[phone] data error', err));
  }

  // A direct link has no server to rebuild it through: once its messages
  // stop, the video half goes with them and the operator is told.
  checkDirect() {
    const p = this.pending;
    if (p && ['failed', 'closed'].includes(p.pc.connectionState)) this.dropPending();
    if (!this.direct || this.conn) return;
    const call = this.call;
    this.call = null;
    this.closeLink(call);
    this.direct = false;
    this.lostDirect = !this.stopped;
  }

  send(msg) {
    if (this.conn?.open) this.conn.send(msg);
  }

  // A phone's link made through the pairing server is in use: its data
  // link open, or its video call connected. (A direct link is not counted:
  // open() leaves those alone already.)
  linked() {
    return (!!this.conn?.open && !this.conn.direct) || (!!this.call && !this.call.direct && this.call.peerConnection?.connectionState === 'connected');
  }

  tick() {
    this.checkDirect();
    if (this.stopped) return;
    const now = performance.now();
    const peer = this.peer;
    if (!peer || peer.destroyed) {
      if (now - this.openedAt > (this.handoverRetry ? 400 : 3000)) {
        this.handoverRetry = false;
        this.open();
      }
      return;
    }
    // Some networks swallow the connection without refusing it: no error ever
    // arrives. Give up on the attempt, say so, and start a fresh one. The
    // deadline runs from the start of this attempt (a reconnect has `open`
    // and `disconnected` both false until the server answers, just as a
    // first registration has).
    if (!peer.open && !peer.disconnected && now - this.triedAt > CONNECT_TIMEOUT_MS) {
      this.error = 'no answer';
      if (this.linked()) {
        // A phone is linked through this peer, and its picture does not
        // need the pairing server. Only the line to that server starts
        // over: open() would close the call and the data link, and with no
        // server to dial through they could not be made again.
        try {
          peer.disconnect(); // counted as a failure by the handler in open()
        } catch {
          /* reconnected below, or next tick */
        }
      } else {
        this.failures = (this.failures ?? 0) + 1;
        this.open();
        return;
      }
    }
    if (peer.disconnected && now - this.lastReconnectAt > 3000) {
      this.lastReconnectAt = now;
      this.triedAt = now;
      try {
        peer.reconnect();
      } catch {
        /* retried next tick */
      }
    }
    for (const key of ['call', 'conn']) {
      const state = this[key]?.peerConnection?.connectionState;
      if (state === 'failed' || state === 'closed') {
        try {
          this[key].close();
        } catch {
          /* already closed */
        }
        this[key] = null;
      }
    }
    this.pollStats();
  }

  async pollStats() {
    const pc = this.call?.peerConnection;
    if (!pc || pc.connectionState !== 'connected') {
      this.stats = {};
      this.prevStats = null;
      return;
    }
    let report;
    try {
      report = await pc.getStats();
    } catch {
      return;
    }
    let inbound = null;
    // The phone's sound, when it sends any (its "Send sound").
    let heard = null;
    let pair = null;
    const byId = new Map();
    report.forEach((s) => {
      byId.set(s.id, s);
      if (s.type === 'inbound-rtp' && s.kind === 'video') inbound = s;
      if (s.type === 'inbound-rtp' && s.kind === 'audio') heard = s;
      if (s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s;
    });
    const stats = {};
    if (inbound) {
      const prev = this.prevStats;
      if (prev && inbound.timestamp > prev.timestamp) {
        const dt = (inbound.timestamp - prev.timestamp) / 1000;
        stats.kbps = ((inbound.bytesReceived - prev.bytesReceived) * 8) / dt / 1000;
        const emitted = inbound.jitterBufferEmittedCount - prev.jitterBufferEmittedCount;
        if (emitted > 0) stats.jitterBufferMs = ((inbound.jitterBufferDelay - prev.jitterBufferDelay) / emitted) * 1000;
        const decoded = inbound.framesDecoded - prev.framesDecoded;
        if (decoded > 0) stats.decodeMs = ((inbound.totalDecodeTime - prev.totalDecodeTime) / decoded) * 1000;
      }
      this.prevStats = inbound;
      stats.framesDropped = inbound.framesDropped;
      stats.freezes = inbound.freezeCount;
      stats.codec = byId.get(inbound.codecId)?.mimeType?.replace('video/', '') ?? '';
      stats.decoder = inbound.decoderImplementation ?? '';
      stats.hardware = inbound.powerEfficientDecoder;
    }
    if (heard) {
      const prev = this.prevHeard;
      const codec = byId.get(heard.codecId);
      const sound = { codec: codec?.mimeType?.replace('audio/', '') ?? '', channels: codec?.channels ?? 0, level: heard.audioLevel ?? 0 };
      if (prev && prev.id === heard.id && heard.timestamp > prev.timestamp) {
        sound.kbps = ((heard.bytesReceived - prev.bytesReceived) * 8) / ((heard.timestamp - prev.timestamp) / 1000) / 1000;
        const emitted = heard.jitterBufferEmittedCount - prev.jitterBufferEmittedCount;
        if (emitted > 0) sound.heldMs = ((heard.jitterBufferDelay - prev.jitterBufferDelay) / emitted) * 1000;
      }
      this.prevHeard = heard;
      stats.sound = sound;
    } else this.prevHeard = null;
    if (pair) {
      stats.rttMs = (pair.currentRoundTripTime ?? 0) * 1000;
      const local = byId.get(pair.localCandidateId);
      const remote = byId.get(pair.remoteCandidateId);
      const types = [local?.candidateType, remote?.candidateType];
      stats.route = types.includes('relay') ? 'relayed' : types.every((t) => t === 'host') ? 'direct (LAN)' : 'direct';
    }
    this.stats = stats;
  }

  status(now) {
    const dataOpen = !!this.conn?.open;
    const alive = dataOpen && now - this.lastHeardAt < PHONE_TIMEOUT_MS;
    const mediaState = this.call?.peerConnection?.connectionState ?? 'none';
    return {
      signal: this.signal,
      error: this.error,
      notice: this.notice ?? '',
      phone: alive ? 'connected' : dataOpen ? 'silent' : 'none',
      // A phone has been trying for a while and cannot get through.
      blocked: !dataOpen && !!this.knockSince && now - this.knockSince > KNOCK_BLOCKED_MS && now - this.knockAt < KNOCK_FORGET_MS,
      turnedAway: this.turnedAway,
      direct: this.direct,
      lostDirect: this.lostDirect,
      media: mediaState,
      info: alive ? this.phoneInfo : null,
      ...this.stats,
    };
  }
}
