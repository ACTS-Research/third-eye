// Writes the three "entry row" boards from one source. Usage: node gen-row.mjs <out folder>
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const out = process.argv[2];
const METRO = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M8.5 20.5L10.6 3.5h2.8l2.1 17ZM6.5 20.5h11M12 15.5L18.5 6.5"></path></svg>';
const LABEL = 'letter-spacing: 0.12em; font-size: 12px';
// One time field: seconds typed, or (the metronome) a menu of lengths.
const field = (k, label, title, up, w = 64) => `
        <div style="display: flex; align-items: center; gap: 6px">
          <label for="${k}" style="${LABEL}">${label}</label>
          <sc-if value="{{${k}.free}}" hint-placeholder-val="{{ true }}">
            <input id="${k}" type="number" min="0" max="30" step="0.1" value="{{${k}.secs}}" placeholder="{{${k}.hint}}" onChange="{{${k}.setSecs}}" title="${title}" style="width: ${w}px; height: 31px; box-sizing: border-box; padding: 6px 8px; border: 1px solid #7ce3ff; background: transparent; color: #7ce3ff; font-size: 13px">
            <span>s</span>
          </sc-if>
          <sc-if value="{{${k}.synced}}" hint-placeholder-val="{{ false }}">
            <div style="position: relative; display: flex">
              <button id="${k}" onClick="{{${k}.toggleMenu}}" aria-expanded="{{${k}.open}}" title="${title}" style="display: flex; justify-content: space-between; gap: 8px; width: 104px; height: 31px; box-sizing: border-box; padding: 6px 8px; border: 1px solid #7ce3ff; background: transparent; color: #7ce3ff; font-size: 13px"><span>{{${k}.lenName}}</span><span aria-hidden="true">▾</span></button>
              <sc-if value="{{${k}.open}}" hint-placeholder-val="{{ false }}">
                <div style="position: absolute; z-index: 5; ${up ? 'bottom: 100%; margin-bottom: 4px' : 'top: 100%; margin-top: 4px'}; left: 0; width: 132px; border: 1px solid #7ce3ff; background: #02060a; display: flex; flex-direction: column">
                  <sc-for list="{{${k}.choices}}" as="c" hint-placeholder-count="6">
                    <button onClick="{{c.pick}}" style="{{c.style}}">{{c.label}}</button>
                  </sc-for>
                </div>
              </sc-if>
            </div>
          </sc-if>
          <button onClick="{{${k}.toggleSync}}" aria-pressed="{{${k}.synced}}" aria-label="${label}: sync to the tempo" title="Sync: lock to the tempo" style="{{${k}.icon}}">${METRO}</button>
        </div>`;
const segs = (list, n) => `<sc-for list="{{${list}}}" as="c" hint-placeholder-count="${n}"><button onClick="{{c.pick}}" aria-pressed="{{c.on}}" title="{{c.title}}" style="{{c.style}}">{{c.label}}</button></sc-for>`;

const page = (variant, title) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${title}</title>
<script src="./support.js"></script>
</head>
<body>
<x-dc>
<helmet>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Big+Shoulders+Display:wght@500;700;800&amp;family=JetBrains+Mono:wght@400;500;700&amp;display=swap" rel="stylesheet">
<style>
body{margin:0;background:#02060a}
button,input{font-family:'JetBrains Mono',monospace}
button{cursor:pointer}
input::placeholder{color:#64b7ce}
</style>
</helmet>
<div style="width: 1440px; height: 560px; position: relative; overflow: hidden; background: #02060a; color: #7ce3ff; font-family: 'JetBrains Mono', monospace; font-size: 13px; box-sizing: border-box; display: flex; flex-direction: column">
  <div style="display: flex; align-items: center; gap: 12px; padding: 10px 14px; border-bottom: 1px solid #2c515d; flex-wrap: wrap; row-gap: 10px">
    <b style="font: 800 40px/0.9 'Big Shoulders Display', sans-serif; min-width: 28px">3</b>
    <span style="width: 360px; box-sizing: border-box; padding: 7px 10px; border: 1px solid #7ce3ff; font: 700 26px/1 'Big Shoulders Display', sans-serif; letter-spacing: 0.04em">KALEIDO</span>
    <div style="display: flex; gap: 6px">
      <button style="height: 31px; padding: 0 10px; border: 1px solid #2c515d; background: transparent; color: #7ce3ff; ${LABEL}">DUPLICATE</button>
      <button style="height: 31px; min-width: 104px; padding: 0 10px; border: 1px solid #2c515d; background: transparent; color: #7ce3ff; opacity: 0.45; ${LABEL}">REVERT</button>
      <button style="height: 31px; padding: 0 10px; border: 1px solid #2c515d; background: transparent; color: #7ce3ff; ${LABEL}">DELETE PRESET</button>
    </div>
    <div style="{{entryBox}}">
      <sc-if value="{{isRow}}" hint-placeholder-val="{{ false }}">
        <span style="${LABEL}; color: #64b7ce; width: 44px">ENTRY</span>
      </sc-if>${field('pw', 'WAIT', 'How long it waits, running unseen, before it starts to come in', false)}${field('pf', 'FADE IN', 'How long it takes to come in. 0 is a cut', false)}
      <sc-if value="{{isRow}}" hint-placeholder-val="{{ false }}">
        <div style="display: flex; align-items: center; gap: 6px">
          <span style="${LABEL}">CURVE</span>
          <div style="display: flex; gap: 4px">${segs('pCurve', 2)}</div>
        </div>
        <div style="display: flex; align-items: center; gap: 6px">
          <span style="${LABEL}">FADES</span>
          <div style="display: flex; gap: 4px">${segs('pStyle', 2)}</div>
        </div>
        <div role="img" aria-label="{{graphLabel}}" title="The entry drawn: the wait, then the fade" style="margin-left: auto; width: 170px; height: 31px; box-sizing: border-box; border: 1px solid #2c515d">
          <svg width="168" height="29" viewBox="0 0 168 29" aria-hidden="true"><polyline points="{{graphOld}}" fill="none" stroke="#2c515d" stroke-width="1.6"></polyline><polyline points="{{graphNew}}" fill="none" stroke="#7ce3ff" stroke-width="1.6" stroke-linejoin="round"></polyline><circle cx="{{dotX}}" cy="{{dotY}}" r="{{dotR}}" fill="#7ce3ff"></circle></svg>
        </div>
      </sc-if>
      <sc-if value="{{isMore}}" hint-placeholder-val="{{ false }}">
        <div style="position: relative; display: flex">
          <button onClick="{{toggleMore}}" aria-expanded="{{moreOpen}}" title="The curve, and across or through black" style="{{moreStyle}}"><span>{{moreLabel}}</span><span aria-hidden="true">▾</span></button>
          <sc-if value="{{moreOpen}}" hint-placeholder-val="{{ false }}">
            <div style="position: absolute; z-index: 4; top: 100%; right: 0; margin-top: 4px; padding: 10px; border: 1px solid #7ce3ff; background: #02060a; display: flex; flex-direction: column; gap: 8px; width: 290px">
              <div style="display: flex; align-items: center; gap: 6px"><span style="${LABEL}; width: 56px">CURVE</span><div style="display: flex; gap: 4px">${segs('pCurve', 2)}</div></div>
              <div style="display: flex; align-items: center; gap: 6px"><span style="${LABEL}; width: 56px">FADES</span><div style="display: flex; gap: 4px">${segs('pStyle', 2)}</div></div>
            </div>
          </sc-if>
        </div>
      </sc-if>
      <sc-if value="{{isSwitch}}" hint-placeholder-val="{{ false }}">
        <div style="display: flex; gap: 6px">
          <button onClick="{{toggleStraight}}" aria-pressed="{{straight}}" aria-label="Straight" title="{{straightTitle}}" style="{{straightIcon}}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="{{curvePath}}"></path></svg></button>
          <button onClick="{{toggleBlack}}" aria-pressed="{{black}}" aria-label="Through black" title="{{blackTitle}}" style="{{blackIcon}}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="{{stylePath}}"></path></svg></button>
        </div>
      </sc-if>
    </div>
  </div>
  <div style="display: flex; gap: 28px; padding: 18px 14px; flex-grow: 1">
    <div style="flex-grow: 1; display: flex; flex-direction: column; gap: 12px; min-width: 0">
      <div style="display: flex; align-items: center; justify-content: space-between">
        <span style="font-size: 11px; letter-spacing: 0.1em; color: #64b7ce">TO TRY IT: A STAND-IN FOR THE PICTURE AND THREE TILES OF THE STRIP</span>
        <div style="display: flex; align-items: center; gap: 8px">
          <button style="{{tapStyle}}"><span>T</span><b style="font: 700 18px/1 'Big Shoulders Display', sans-serif">TAP</b></button>
          <span style="border: 1px solid #2c515d; padding: 5px 8px">120</span>
          <span>BPM</span>
        </div>
      </div>
      <div role="img" aria-label="The picture" style="position: relative; height: 190px; border: 1px solid #2c515d; overflow: hidden; background: #000">
        <span aria-hidden="true" style="{{pictureStyle}}"></span>
        <span style="position: absolute; left: 10px; bottom: 8px; padding: 2px 6px; background: #02060a; font-size: 12px; letter-spacing: 0.08em">{{pictureLine}}</span>
      </div>
      <div style="display: flex; align-items: stretch; gap: 8px">
        <sc-for list="{{tiles}}" as="s" hint-placeholder-count="3">
          <div style="{{s.box}}">
            <button onClick="{{s.load}}" aria-label="{{s.label}}" style="position: absolute; inset: 0; border: 0; background: transparent; color: inherit; text-align: left; padding: 8px 10px; display: flex; flex-direction: column; justify-content: space-between">
              <span style="display: flex; align-items: baseline; gap: 8px"><b style="font: 800 30px/1 'Big Shoulders Display', sans-serif">{{s.n}}</b><span style="font-size: 10px; letter-spacing: 0.1em">{{s.kind}}</span></span>
              <span style="display: flex; flex-direction: column; gap: 2px"><span style="font-size: 10px; letter-spacing: 0.1em; min-height: 12px">{{s.tag}}</span><span style="font-size: 12px; letter-spacing: 0.08em">{{s.name}}</span><span style="font-size: 10px">{{s.says}}</span></span>
            </button>
            <span aria-hidden="true" style="{{s.bar}}"></span>
          </div>
        </sc-for>
        <span role="status" style="flex-grow: 1; align-self: center; text-align: right; font-size: 12px; color: #64b7ce">{{status}}</span>
      </div>
    </div>
    <div style="width: 464px; flex-shrink: 0; display: flex; flex-direction: column; gap: 12px">
      <span style="font-size: 11px; letter-spacing: 0.1em; color: #64b7ce; line-height: 30px">THE STEP'S NOTE POP-UP, OPEN</span>
      <div role="group" aria-label="Step 4, Kaleido" style="box-sizing: border-box; width: 460px; padding: 16px; border: 2px solid #7ce3ff; background: #02060a; display: flex; flex-direction: column; gap: 10px">
        <b style="letter-spacing: 0.14em; margin-bottom: 2px">STEP 4 · KALEIDO</b>
        <div style="display: flex; align-items: center; gap: 8px">
          <label for="s-note" style="${LABEL}">NOTE</label>
          <input id="s-note" type="text" placeholder="What happens here" style="flex-grow: 1; height: 31px; box-sizing: border-box; padding: 6px 8px; border: 1px solid #2c515d; background: transparent; color: #7ce3ff; font-size: 13px">
        </div>
        <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap; row-gap: 10px">${field('sw', 'WAIT', 'This step\'s own wait. Blank uses the preset\'s', true, 96)}${field('sf', 'FADE IN', 'This step\'s own fade. Blank uses the preset\'s', true, 96)}
        </div>
        <sc-if value="{{isMore}}" hint-placeholder-val="{{ false }}">
          <div style="display: flex">
            <button onClick="{{toggleStepMore}}" aria-expanded="{{stepMoreOpen}}" title="The curve, and across or through black" style="{{stepMoreStyle}}"><span>{{stepMoreLabel}}</span><span aria-hidden="true">▾</span></button>
          </div>
        </sc-if>
        <sc-if value="{{stepRows}}" hint-placeholder-val="{{ true }}">
          <div style="display: flex; align-items: center; gap: 6px"><span style="${LABEL}; width: 56px">CURVE</span><div style="display: flex; gap: 4px">${segs('sCurve', 3)}</div></div>
          <div style="display: flex; align-items: center; gap: 6px"><span style="${LABEL}; width: 56px">FADES</span><div style="display: flex; gap: 4px">${segs('sStyle', 3)}</div></div>
        </sc-if>
        <span style="font-size: 12px; color: #64b7ce; line-height: 1.45">{{stepHint}}</span>
        <div style="display: flex; align-items: center; gap: 6px; margin-top: 2px">
          <button style="height: 31px; padding: 0 10px; border: 1px solid #2c515d; background: transparent; color: #7ce3ff; ${LABEL}">EDIT PRESET</button>
          <button style="height: 31px; padding: 0 10px; border: 1px solid #2c515d; background: transparent; color: #7ce3ff; ${LABEL}">REMOVE STEP</button>
          <span style="flex-grow: 1"></span>
          <button style="height: 31px; padding: 0 14px; border: 1px solid #7ce3ff; background: #7ce3ff; color: #00141c; font-weight: 700; ${LABEL}">DONE</button>
        </div>
      </div>
    </div>
  </div>
</div>
</x-dc>
<script type="text/x-dc" data-dc-script data-props='{"$preview":{"width":1440,"height":560}}'>
class Component extends DCLogic {
  constructor(props) {
    super(props);
    // 'row': all four on a line of their own, in words (V1).
    // 'more': wait and fade in the row, the other two behind More (V2).
    // 'switch': all four in the row, the last two as picture switches (V3).
    this.variant = '${variant}';
    this.state = {
      t: 0,
      zero: 0,
      // The preset's entry. waitSync: null (seconds), 'beat', 'bar' or a
      // number of beats; fadeBeats: null (seconds) or beats.
      p: { wait: 0, waitSync: null, fade: 2, fadeBeats: null, straight: false, black: false },
      // The step's own: blank and "preset" use the preset's.
      s: { wait: '', waitSync: null, fade: '', fadeBeats: null, curve: 'preset', style: 'black' },
      open: null, // which menu of lengths is open
      more: false,
      stepMore: false,
      cur: 'T', // the tile in, or on its way in: T tunnel, P the preset, S the step
      prev: 'T',
      base: [71, 19, 107], // what was on the screen when this load began
      t0: 0,
      plan: null,
      done: true,
    };
  }
  componentDidMount() {
    const now = performance.now();
    this.setState({ zero: now, t: now });
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const tick = () => {
      const t = performance.now();
      const s = this.state;
      if (!s.done && this.levels(t).b >= 1) this.setState({ done: true, base: this.colour(s.cur), t });
      else this.setState({ t });
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }
  componentWillUnmount() {
    cancelAnimationFrame(this.raf);
  }
  colour(key) {
    return key === 'T' ? [71, 19, 107] : [44, 143, 176];
  }
  waits() {
    return [['beat', 'Next beat'], ['bar', 'Next bar'], [1, '1 beat'], [2, '2 beats'], [4, '1 bar'], [8, '2 bars']];
  }
  fades() {
    return [[0.5, '1/2 beat'], [1, '1 beat'], [2, '2 beats'], [4, '1 bar'], [8, '2 bars'], [16, '4 bars'], [32, '8 bars']];
  }
  nameIn(list, v) {
    const hit = list.find((l) => l[0] === v);
    return hit ? hit[1] : '';
  }
  // The entry a tile loads with: the preset's, or the step's own where it has one.
  entryOf(key) {
    const p = this.state.p;
    const st = this.state.s;
    const own = key === 'S';
    const ownWait = own && (st.waitSync !== null || st.wait !== '');
    const ownFade = own && (st.fadeBeats !== null || st.fade !== '');
    return {
      wait: Math.min(30, Math.max(0, Number(ownWait ? st.wait : p.wait) || 0)),
      waitSync: ownWait ? st.waitSync : p.waitSync,
      fade: Math.min(30, Math.max(0, Number(ownFade ? st.fade : p.fade) || 0)),
      fadeBeats: ownFade ? st.fadeBeats : p.fadeBeats,
      straight: own && st.curve !== 'preset' ? st.curve === 'straight' : p.straight,
      black: own && st.style !== 'preset' ? st.style === 'black' : p.black,
    };
  }
  says(e) {
    const fade = e.fadeBeats !== null ? this.nameIn(this.fades(), e.fadeBeats) : e.fade > 0 ? e.fade + ' s' : 'cut';
    const wait = e.waitSync === 'beat' ? 'on the next beat' : e.waitSync === 'bar' ? 'on the next bar' : e.waitSync !== null ? 'after ' + this.nameIn(this.waits(), e.waitSync) : e.wait > 0 ? 'after ' + e.wait + ' s' : '';
    return [fade, wait, e.straight ? 'straight' : 'eased', e.black ? 'through black' : ''].filter(Boolean).join(' · ');
  }
  // In seconds, at 120: a beat is half a second.
  timesOf(e, t) {
    const beats = (t - this.state.zero) / 500;
    const wait = e.waitSync === 'beat' ? (Math.floor(beats) + 1 - beats) * 0.5 : e.waitSync === 'bar' ? ((Math.floor(beats / 4) + 1) * 4 - beats) * 0.5 : e.waitSync !== null ? e.waitSync * 0.5 : e.wait;
    return { wait, fade: e.fadeBeats !== null ? e.fadeBeats * 0.5 : e.fade, straight: e.straight, black: e.black };
  }
  // How much of the old picture is left (a) and of the new one is in (b).
  shape(pl, at) {
    const ease = (x) => (pl.straight ? x : x * x * (3 - 2 * x));
    const ramp = (from, len) => (len > 0 ? Math.min(1, Math.max(0, (at - from) / len)) : at >= from ? 1 : 0);
    if (pl.black) return { a: 1 - ease(ramp(pl.wait, pl.fade / 2)), b: ease(ramp(pl.wait + pl.fade / 2, pl.fade / 2)) };
    return { a: 1, b: ease(ramp(pl.wait, pl.fade)) };
  }
  levels(t) {
    const s = this.state;
    const pl = s.plan;
    if (s.done || !pl) return { a: 0, b: 1, waiting: 0, at: 0 };
    const at = (t - s.t0) / 1000;
    const lv = this.shape(pl, at);
    return { a: lv.a, b: lv.b, waiting: pl.wait > 0 && at < pl.wait ? 1 - at / pl.wait : 0, at };
  }
  screen(t) {
    const s = this.state;
    const to = this.colour(s.cur);
    const lv = this.levels(t);
    return s.base.map((v, k) => v * lv.a * (1 - lv.b) + to[k] * lv.b);
  }
  // A tile clicked.
  ask(key) {
    const s = this.state;
    const same = (key === 'T') === (s.cur === 'T');
    // (The one on its way in, clicked again: it is finished at once.)
    if (same) return this.setState({ cur: key, done: true, base: this.colour(key) });
    const t = performance.now();
    const plan = key === 'T' ? { wait: 0, fade: 1, straight: false, black: false } : this.timesOf(this.entryOf(key), t);
    this.setState({ base: this.screen(t), prev: s.cur, cur: key, t0: t, plan, done: false, t, open: null });
  }
  renderVals() {
    const INK = '#7ce3ff';
    const ON = '#00141c';
    const LINE = '#2c515d';
    const s = this.state;
    const v = this.variant;
    const WAITS = this.waits();
    const FADES = this.fades();
    const phase = ((s.t - s.zero) / 500) % 1;
    const lv = this.levels(s.t);
    const col = this.screen(s.t).map((x) => Math.round(x));
    const icon = (on) => 'display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; padding: 0; flex-shrink: 0; border: 1px solid ' + INK + '; background: ' + (on ? INK : 'transparent') + '; color: ' + (on ? ON : INK);
    const item = (on) => 'padding: 6px 8px; border: 0; text-align: left; font-size: 13px; background: ' + (on ? INK : 'transparent') + '; color: ' + (on ? ON : INK) + (on ? '; font-weight: 700' : '');
    const seg = (on) => 'height: 31px; padding: 0 9px; font-size: 12px; letter-spacing: 0.08em; white-space: nowrap; border: 1px solid ' + (on ? INK : LINE) + '; background: ' + (on ? INK : 'transparent') + '; color: ' + (on ? ON : INK) + (on ? '; font-weight: 700' : '');
    const setP = (patch) => this.setState({ p: Object.assign({}, s.p, patch), open: null });
    const setS = (patch) => this.setState({ s: Object.assign({}, s.s, patch), open: null });
    // One time field: the seconds, or a length when synced.
    const field = (id, from, set, kind, hint) => {
      const list = kind === 'wait' ? WAITS : FADES;
      const syncKey = kind === 'wait' ? 'waitSync' : 'fadeBeats';
      const synced = from[syncKey] !== null;
      return {
        free: !synced,
        synced,
        secs: from[kind],
        hint,
        setSecs: (e) => set({ [kind]: e.target.value }),
        lenName: this.nameIn(list, from[syncKey]),
        open: s.open === id,
        toggleMenu: () => this.setState({ open: s.open === id ? null : id }),
        choices: list.map((l) => ({ label: l[1], style: item(l[0] === from[syncKey]), pick: () => set({ [syncKey]: l[0] }) })),
        toggleSync: () => set({ [syncKey]: synced ? null : kind === 'wait' ? 'bar' : 4 }),
        icon: icon(synced),
      };
    };
    const pe = this.entryOf('P');
    const waitHint = pe.waitSync !== null ? this.nameIn(WAITS, pe.waitSync) : String(pe.wait);
    const fadeHint = pe.fadeBeats !== null ? this.nameIn(FADES, pe.fadeBeats) : String(pe.fade);
    const more = (s.p.straight ? 1 : 0) + (s.p.black ? 1 : 0);
    const stepMore = (s.s.curve !== 'preset' ? 1 : 0) + (s.s.style !== 'preset' ? 1 : 0);
    const moreBtn = (open) => 'display: flex; align-items: center; gap: 8px; height: 31px; padding: 0 10px; white-space: nowrap; font-size: 12px; letter-spacing: 0.12em; border: 1px solid ' + INK + '; background: ' + (open ? INK : 'transparent') + '; color: ' + (open ? ON : INK);
    // The entry drawn (V1): the wait flat, then the fade. Sync'd waits are drawn at their longest.
    const gp = this.timesOf(Object.assign({}, pe, { waitSync: null, wait: pe.waitSync === 'beat' ? 0.5 : pe.waitSync === 'bar' ? 2 : pe.waitSync !== null ? pe.waitSync * 0.5 : pe.wait }), s.t);
    const total = Math.max(0.25, gp.wait + gp.fade);
    const X = (time) => 6 + 156 * Math.min(1, time / total);
    const Y = (level) => 24 - 19 * level;
    const pts = (pick) => {
      const o = [];
      for (let i = 0; i <= 48; i++) {
        const at = (total * i) / 48;
        o.push(X(at).toFixed(1) + ',' + Y(pick(this.shape(gp, at))).toFixed(1));
      }
      return o.join(' ');
    };
    const playing = !s.done && s.cur === 'P' && s.plan;
    const dotAt = playing ? Math.min(total, lv.at * (total / Math.max(0.25, s.plan.wait + s.plan.fade))) : 0;
    const arriving = s.cur !== 'T';
    let status = 'Click KALEIDO, as a preset or as step 4, to see it come in.';
    if (!s.done && lv.waiting > 0) status = 'Waiting ' + (s.plan.wait * lv.waiting).toFixed(1) + ' s, running unseen. Click it again to bring it in now.';
    else if (!s.done) status = (arriving ? 'KALEIDO' : 'TUNNEL') + ' coming in · ' + Math.round(lv.b * 100) + '%. Click it again to finish.';
    else if (arriving) status = 'Click TUNNEL to go back, then try another setting.';
    const tile = (key, n, kind, name, says) => {
      const coming = !s.done && s.cur === key;
      const going = !s.done && s.prev === key && s.cur !== key;
      const live = s.done && s.cur === key;
      let bar = 'display: none';
      const solid = (share) => 'position: absolute; left: 0; bottom: 0; height: 6px; width: ' + (share * 100).toFixed(1) + '%; background: ' + INK;
      if (coming && lv.waiting > 0) bar = 'position: absolute; left: 0; bottom: 0; height: 6px; box-sizing: border-box; border: 1px solid ' + INK + '; width: ' + (lv.waiting * 100).toFixed(1) + '%';
      else if (coming) bar = solid(lv.b);
      else if (going) bar = solid(lv.a * (1 - lv.b));
      return {
        n,
        kind,
        name,
        says,
        label: 'Load ' + name + ', ' + kind,
        tag: coming ? (lv.waiting > 0 ? 'WAITING' : 'COMING IN') : going ? 'LEAVING' : '',
        box: 'position: relative; width: 200px; height: 118px; flex-shrink: 0; box-sizing: border-box; border: ' + (coming ? '2px dashed ' + INK : '1px solid ' + (live || going ? INK : LINE)) + '; background: ' + (live ? INK : 'transparent') + '; color: ' + (live ? ON : INK),
        load: () => this.ask(key),
        bar,
      };
    };
    return {
      isRow: v === 'row',
      isMore: v === 'more',
      isSwitch: v === 'switch',
      entryBox: v === 'row' ? 'display: flex; align-items: center; gap: 18px; flex-basis: 100%; padding-left: 40px; box-sizing: border-box' : 'display: flex; align-items: center; gap: 12px; flex-grow: 1',
      pw: field('pw', s.p, setP, 'wait', ''),
      pf: field('pf', s.p, setP, 'fade', ''),
      sw: field('sw', s.s, setS, 'wait', waitHint),
      sf: field('sf', s.s, setS, 'fade', fadeHint),
      pCurve: [['EASED', false, 'Slow at both ends, as every fade is today'], ['STRAIGHT', true, 'At an even rate from start to end']].map((c) => ({ label: c[0], on: s.p.straight === c[1], title: c[2], style: seg(s.p.straight === c[1]), pick: () => setP({ straight: c[1] }) })),
      pStyle: [['ACROSS', false, 'Over the picture that is there, as today'], ['THROUGH BLACK', true, 'The picture that is there goes out, then this one comes in']].map((c) => ({ label: c[0], on: s.p.black === c[1], title: c[2], style: seg(s.p.black === c[1]), pick: () => setP({ black: c[1] }) })),
      sCurve: [["PRESET'S", 'preset'], ['EASED', 'eased'], ['STRAIGHT', 'straight']].map((c) => ({ label: c[0], on: s.s.curve === c[1], title: '', style: seg(s.s.curve === c[1]), pick: () => setS({ curve: c[1] }) })),
      sStyle: [["PRESET'S", 'preset'], ['ACROSS', 'across'], ['THROUGH BLACK', 'black']].map((c) => ({ label: c[0], on: s.s.style === c[1], title: '', style: seg(s.s.style === c[1]), pick: () => setS({ style: c[1] }) })),
      graphLabel: 'The entry drawn: ' + this.says(pe),
      graphNew: pts((l) => l.b),
      graphOld: gp.black ? pts((l) => l.a) : '',
      dotX: X(dotAt).toFixed(1),
      dotY: Y(this.shape(gp, dotAt).b).toFixed(1),
      dotR: playing ? 3 : 0,
      toggleMore: () => this.setState({ more: !s.more, open: null }),
      moreOpen: s.more,
      moreLabel: more ? 'MORE · ' + more : 'MORE',
      moreStyle: moreBtn(s.more),
      toggleStepMore: () => this.setState({ stepMore: !s.stepMore, open: null }),
      stepMoreOpen: s.stepMore,
      stepMoreLabel: stepMore ? 'MORE · ' + stepMore : 'MORE',
      stepMoreStyle: moreBtn(s.stepMore),
      stepRows: v !== 'more' || s.stepMore,
      straight: s.p.straight,
      black: s.p.black,
      toggleStraight: () => setP({ straight: !s.p.straight }),
      toggleBlack: () => setP({ black: !s.p.black }),
      straightIcon: icon(s.p.straight),
      blackIcon: icon(s.p.black),
      straightTitle: s.p.straight ? 'Straight: at an even rate. Click for eased, as fades are today' : 'Eased: slow at both ends, as fades are today. Click for straight',
      blackTitle: s.p.black ? 'Through black: the picture that is there goes out, then this one comes in. Click for across' : 'Across the picture that is there, as today. Click for through black',
      curvePath: s.p.straight ? 'M4 19L20 5' : 'M4 19C13 19 11 5 20 5',
      stylePath: s.p.black ? 'M4 5L12 19L20 5' : 'M4 5L20 19M4 19L20 5',
      stepHint: "Blank, or Preset's: as KALEIDO comes in by itself (" + this.says(pe) + ').',
      tapStyle: 'display: flex; gap: 14px; align-items: center; padding: 5px 10px; border: 2px solid ' + INK + '; background: ' + (phase < 0.21 ? INK : 'transparent') + '; color: ' + (phase < 0.21 ? ON : INK),
      pictureStyle: 'position: absolute; inset: 0; background: rgb(' + col.join(',') + ')',
      pictureLine: !s.done ? (arriving ? '2 TUNNEL → 3 KALEIDO' : '3 KALEIDO → 2 TUNNEL') : arriving ? '3 KALEIDO' : '2 TUNNEL',
      status,
      tiles: [
        tile('T', 2, 'ALL PRESETS', 'TUNNEL', '1 s · eased'),
        tile('P', 3, 'ALL PRESETS', 'KALEIDO', this.says(pe)),
        tile('S', 4, 'MY SHOW · STEP', 'KALEIDO', this.says(this.entryOf('S'))),
      ],
    };
  }
}
</script>
</body>
</html>
`;
writeFileSync(join(out, 'Main.dc.html'), page('row', 'V1 The entry on a line of its own, all four in words'));
writeFileSync(join(out, 'More.dc.html'), page('more', 'V2 Wait and fade in the row, the rest behind More'));
writeFileSync(join(out, 'Switches.dc.html'), page('switch', 'V3 All four in the row, two as picture switches'));
