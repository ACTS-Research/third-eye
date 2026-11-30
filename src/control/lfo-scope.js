// A small picture of an LFO (mock-up D1, design/sync/): its shape drawn
// faintly at full height, and on it, brightly, what reaches the slider it
// moves (the shape through the mapping's invert, offset and amount). A dot
// rides along where the LFO is now.
//
// Two cycles are drawn. For the shapes that repeat, the dot crosses both.
// Random steps and Drift cannot be drawn ahead of time, so for them the
// left half is the cycle just finished and the right half the one in
// progress, and the dot crosses the right half only.
//
// The engine says where each LFO is about fifteen times a second
// (`lfoSnapshot` in engine/modulation.js); between those the dot is moved
// on at the LFO's own speed.

import { lfoValue } from '../shared/sources.js';
import { el } from '../shared/util.js';

const W = 200;
const H = 44;
const PAD = 4;
const NS = 'http://www.w3.org/2000/svg';
const clamp = (v) => Math.min(1, Math.max(-1, v));
const unknown = (shape) => shape === 'random' || shape === 'drift';

// One cycle as [phase, value] points, with both ends of every jump.
function cycle(shape, st) {
  if (shape === 'triangle') return [[0, -1], [0.5, 1], [1, -1]];
  if (shape === 'saw') return [[0, -1], [1, 1]];
  if (shape === 'square') return [[0, 1], [0.5, 1], [0.5, -1], [1, -1]];
  if (shape === 'random') return [[0, st.hold], [1, st.hold]];
  const out = [];
  for (let i = 0; i <= 32; i++) out.push([i / 32, lfoValue(shape, i / 32, st)]);
  return out;
}

// `shaped(v)`: what the mapping makes of the LFO's value before the amount
// (invert, offset). `amount`: -1..1, or null to draw the shape alone.
export function lfoScope({ label = 'What the LFO is doing' } = {}) {
  const line = (cls) => {
    const p = document.createElementNS(NS, 'polyline');
    p.setAttribute('class', cls);
    p.setAttribute('fill', 'none');
    p.setAttribute('vector-effect', 'non-scaling-stroke');
    return p;
  };
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const zero = line('zero');
  zero.setAttribute('points', `0,${H / 2} ${W},${H / 2}`);
  const ghost = line('ghost');
  const live = line('live');
  svg.append(zero, ghost, live);
  const dot = el('i', { class: 'dot' });
  const node = el('div', { class: 'lfo-scope', role: 'img', 'aria-label': label }, [svg, dot]);
  const y = (v) => H / 2 - clamp(v) * (H / 2 - PAD);
  let drawn = '';
  let before = null; // the level Drift left from, the cycle before this one
  let lastFrom = null;

  return {
    node,
    // snap: { phase, turn, cps, from, hold } as the engine last gave it;
    // `since`: seconds since then.
    draw({ shape, snap, since = 0, amount = null, shaped = (v) => v }) {
      if (!snap) return;
      if (lastFrom !== null && snap.from !== lastFrom) before = lastFrom;
      lastFrom = snap.from;
      // Where it is now: on from what the engine said, at its own speed.
      const run = snap.phase + Math.max(0, since) * snap.cps;
      const phase = run - Math.floor(run);
      const turn = (snap.turn + Math.floor(run)) & 1;
      const st = { from: snap.from, hold: snap.hold };
      const past = { from: before ?? snap.from, hold: snap.from };
      const first = unknown(shape) ? cycle(shape, past) : cycle(shape, st);
      const key = `${shape}|${amount}|${shaped(1)}|${shaped(0)}|${unknown(shape) ? `${past.from}|${st.from}|${st.hold}` : ''}`;
      if (key !== drawn) {
        drawn = key;
        const pts = [...first.map(([p, v]) => [p / 2, v]), ...cycle(shape, st).map(([p, v]) => [0.5 + p / 2, v])];
        const path = (f) => pts.map(([x, v]) => `${(x * W).toFixed(1)},${y(f(v)).toFixed(1)}`).join(' ');
        if (amount === null) {
          ghost.setAttribute('points', '');
          live.setAttribute('points', path((v) => v));
        } else {
          ghost.setAttribute('points', path((v) => v));
          live.setAttribute('points', path((v) => shaped(v) * amount));
        }
      }
      const x = unknown(shape) ? 0.5 + phase / 2 : (turn + phase) / 2;
      const v = lfoValue(shape, phase, st);
      dot.style.left = `${(x * 100).toFixed(2)}%`;
      dot.style.top = `${((y(amount === null ? v : shaped(v) * amount) / H) * 100).toFixed(2)}%`;
    },
  };
}
