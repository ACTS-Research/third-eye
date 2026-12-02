// The render pipeline:
//   input texture -> source stage (fit) -> effects chain -> final pass -> screen
//
// A Runner renders one chain. During a preset crossfade two runners are alive
// and the final pass blends their outputs.

import { EFFECT_BY_ID } from '../effects/index.js';
import { DRIVE, driveOf } from '../effects/drive.js';
import { FOOTER, HEADER } from '../effects/common.glsl.js';
import { Program, Target, createTexture, drawFullscreen } from './gl.js';
import { GREY_FRAG, MOTION_FRAG, MotionMap, STATS_FRAG } from './motion.js';
import { COPY_FRAG, FINAL_FRAG, MIX_FRAG, PATTERN_FRAG, SOURCE_FRAG } from './shaders.js';

// Monitor image sent to /control (read back asynchronously, ~10 per second).
const PREVIEW_W = 480;
const PREVIEW_H = 270;
const MASK_MODES = { all: 0, person: 1, background: 2 };
// The small views of inputs A and B on the perform screen: one strip, A in
// its left half and B in its right, read back like the monitor image.
export const THUMB_W = 96;
export const THUMB_H = 54;

// A picture read back from the GPU without waiting for it: start() after
// drawing into the target, poll() on a later frame.
class Readback {
  constructor(gl, w, h) {
    this.gl = gl;
    this.w = w;
    this.h = h;
    this.target = new Target(gl, w, h);
    this.pbo = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, w * h * 4, gl.STREAM_READ);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.sync = null;
  }

  // (The tests read the picture straight from here.)
  get fbo() {
    return this.target.fbo;
  }

  get busy() {
    return !!this.sync;
  }

  // Reads the bound target (this one) into the buffer.
  start() {
    const gl = this.gl;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
    gl.readPixels(0, 0, this.w, this.h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
  }

  // { width, height, pixels } once the GPU has finished, otherwise null.
  poll() {
    const gl = this.gl;
    if (!this.sync) return null;
    const status = gl.clientWaitSync(this.sync, 0, 0);
    if (status === gl.TIMEOUT_EXPIRED) return null;
    gl.deleteSync(this.sync);
    this.sync = null;
    if (status === gl.WAIT_FAILED) return null;
    const pixels = new Uint8Array(this.w * this.h * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pixels);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    return { width: this.w, height: this.h, pixels };
  }
}

function effectSource(def) {
  // (A slider that runs has a second uniform: how far it has gone.)
  const uniforms = Object.entries(def.params)
    .map(([key, spec]) => `uniform float ${key};${spec.run ? `\nuniform float ${key}Run;` : ''}`)
    .join('\n');
  return `${HEADER}\n${uniforms}\n${def.frag}\n${FOOTER}`;
}

// Ring buffer of past frames in a 2D array texture (one layer per frame).
// With a reach in seconds a frame is stored only as often as that reach
// needs (never more than once a drawn frame), and `span` says how many
// layers, back from the newest, cover it.
class History {
  constructor(gl, spec, w, h) {
    this.gl = gl;
    this.frames = spec.frames ?? 60;
    this.maxWidth = spec.maxWidth ?? 960;
    this.head = 0;
    this.span = this.frames;
    // Seconds until the next frame is due, and the time between stored
    // frames as it has really been.
    this.due = 0;
    this.gap = 1 / 60;
    this.lastAt = 0;
    this.fbo = gl.createFramebuffer();
    this.tex = null;
    this.resize(w, h);
  }

  resize(w, h) {
    const gl = this.gl;
    const scale = Math.min(1, this.maxWidth / w);
    const tw = Math.max(16, Math.round(w * scale));
    const th = Math.max(16, Math.round(h * scale));
    if (this.tex && tw === this.w && th === this.h) return;
    if (this.tex) gl.deleteTexture(this.tex);
    this.w = tw;
    this.h = th;
    this.head = 0;
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, tw, th, this.frames);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    this.filled = false;
  }

  // Stores `tex` as the newest frame, when one is due. `now` in ms.
  push(tex, copyProgram, now, reach) {
    if (reach > 0 && this.filled) {
      const dt = this.lastAt ? Math.min(0.25, (now - this.lastAt) / 1000) : 0;
      this.lastAt = now;
      this.due -= dt;
      if (this.due > 0) return;
      const every = reach / this.frames;
      this.due = Math.max(0, this.due + every);
      if (this.pushedAt) this.gap += (Math.min(0.25, (now - this.pushedAt) / 1000) - this.gap) * 0.1;
      this.pushedAt = now;
      this.span = Math.max(2, Math.min(this.frames, Math.round(reach / Math.max(every, this.gap))));
    } else if (reach > 0) {
      this.lastAt = now;
      this.pushedAt = now;
    }
    this.store(tex, copyProgram);
  }

  store(tex, copyProgram) {
    const gl = this.gl;
    copyProgram.use().tex('uTex', 0, tex);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.w, this.h);
    // First frame: fill every layer so the past is never black.
    const count = this.filled ? 1 : this.frames;
    for (let i = 0; i < count; i++) {
      this.head = (this.head + 1) % this.frames;
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.tex, 0, this.head);
      drawFullscreen(gl);
    }
    this.filled = true;
  }

  dispose() {
    this.gl.deleteFramebuffer(this.fbo);
    this.gl.deleteTexture(this.tex);
  }
}

// The body for effects "driven by" it: the segmentation mask, softened and
// eased, so a model that gives a new mask only a few times a second (or
// skips one) does not make the picture step or flicker. Kept in the mask's
// own space; bodyAt() in common.glsl.js lines it up with the picture.
const BODY_SIZE = 256;
// Seconds for the body to come most of the way to a new mask.
const BODY_EASE_S = 0.15;
const BODY_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uMask;
uniform sampler2D uWas;
uniform float uHave;   // 0 while there is no fresh mask: ease to nobody
uniform float uK;
void main() {
  vec2 e = vec2(1.5 / ${BODY_SIZE}.0);
  float m = texture(uMask, vUv).r * 0.4
    + (texture(uMask, vUv + vec2(e.x, 0.0)).r + texture(uMask, vUv - vec2(e.x, 0.0)).r
     + texture(uMask, vUv + vec2(0.0, e.y)).r + texture(uMask, vUv - vec2(0.0, e.y)).r) * 0.15;
  float now = smoothstep(0.3, 0.7, m) * uHave;
  outColor = vec4(vec3(mix(texture(uWas, vUv).r, now, uK)), 1.0);
}
`;

class BodyMap {
  constructor(gl) {
    this.gl = gl;
    this.program = new Program(gl, BODY_FRAG, 'body');
    this.t = [new Target(gl, BODY_SIZE, BODY_SIZE), new Target(gl, BODY_SIZE, BODY_SIZE)];
    this.cur = 0;
    this.at = 0;
  }

  get tex() {
    return this.t[this.cur].tex;
  }

  update(maskTex, now) {
    if (!this.at) for (const t of this.t) t.clear();
    const dt = this.at ? Math.min(0.25, (now - this.at) / 1000) : 0;
    this.at = now;
    const next = this.t[1 - this.cur];
    next.bind();
    this.program.use().tex('uMask', 0, maskTex ?? this.t[this.cur].tex).tex('uWas', 1, this.t[this.cur].tex)
      .f('uHave', maskTex ? 1 : 0).f('uK', 1 - Math.exp(-dt / BODY_EASE_S));
    drawFullscreen(this.gl);
    this.cur = 1 - this.cur;
  }

  // Nobody reads it: the next reader starts from nobody.
  idle() {
    this.at = 0;
  }
}

// The blurred copy is never wider than this: it is only read through its
// smaller sizes, and a narrow one is quick to make.
const MIP_WIDTH = 640;
function mipSize(w, h) {
  const scale = Math.min(1, MIP_WIDTH / w);
  return [Math.max(16, Math.round(w * scale)), Math.max(16, Math.round(h * scale))];
}

class EffectInstance {
  constructor(pipe, def) {
    this.pipe = pipe;
    this.def = def;
    this.program = pipe.programFor(def);
    this.values = { mix: 1 };
    for (const [key, spec] of Object.entries(def.params)) this.values[key] = spec.default;
    // Sliders that are speeds (`run` in their spec): how far each has
    // gone, added to every frame from its value now. `locked` (filled by
    // modulation.js) holds a place given outright, for a slider locked to
    // the beat itself.
    this.runs = {};
    this.locked = {};
    for (const [key, spec] of Object.entries(def.params)) if (spec.run) this.runs[key] = 0;
    this.ranAt = 0;
    this.own = null;
    this.cur = 0;
    if (def.uses?.prev) {
      const { gl, width, height } = pipe;
      this.own = [new Target(gl, width, height), new Target(gl, width, height)];
    }
    this.history = def.uses?.history ? new History(pipe.gl, def.uses.history, pipe.width, pipe.height) : null;
    // A copy of the incoming image with mip levels, for effects that blur.
    this.mips = null;
    if (def.uses?.mips) {
      const { gl, width, height } = pipe;
      this.mips = new Target(gl, ...mipSize(width, height));
      gl.bindTexture(gl.TEXTURE_2D, this.mips.tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    }
  }

  resize(w, h) {
    if (this.own) for (const t of this.own) t.resize(w, h);
    this.history?.resize(w, h);
    this.mips?.resize(...mipSize(w, h));
  }

  // Renders into `scratch` (or this effect's own buffer) and returns the
  // texture holding the result.
  render(ctx, inTex, scratch, item) {
    const gl = this.pipe.gl;
    if (this.history) this.history.push(inTex, this.pipe.copyProgram, ctx.now, this.def.params.reach ? this.values.reach : 0);
    if (this.mips) {
      this.mips.bind();
      this.pipe.copyProgram.use().tex('uTex', 0, inTex);
      drawFullscreen(gl);
      gl.bindTexture(gl.TEXTURE_2D, this.mips.tex);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
    const p = this.program.use();
    if (this.mips) p.tex('uTexMip', 5, this.mips.tex);
    if (this.history) {
      p.tex('uHistory', 2, this.history.tex, gl.TEXTURE_2D_ARRAY);
      p.f('uHistoryHead', this.history.head).f('uHistoryCount', this.history.frames).f('uHistorySpan', this.history.span);
    }
    let dst = scratch;
    if (this.own) {
      dst = this.own[1 - this.cur];
      p.tex('uPrev', 1, this.own[this.cur].tex);
      this.cur = 1 - this.cur;
    }
    dst.bind();
    p.tex('uTex', 0, inTex);
    const drive = this.def.uses?.drive;
    if (this.def.uses?.inputB) p.tex('uTexB', 4, ctx.texB);
    else if (drive) p.tex('uTexB', 4, ctx.texB ?? this.pipe.black);
    if (this.def.uses?.motion || drive) p.tex('uMotion', 6, ctx.motionTex).tex('uMotionB', 7, ctx.motionTexB);
    if (drive) p.tex('uBody', 8, ctx.bodyTex);
    p.tex('uMask', 3, ctx.maskTex);
    p.i('uMaskMode', MASK_MODES[item.target] ?? 0);
    p.v4('uMaskFit', ctx.maskFit[0], ctx.maskFit[1], ctx.maskFit[2], ctx.maskFit[3]);
    // (bLevel eases input B out of the mix while its source has dropped.)
    p.f('uMix', this.def.uses?.inputB ? this.values.mix * (ctx.bLevel ?? 1) : this.values.mix);
    p.v2('uResolution', dst.w, dst.h);
    p.f('uTime', ctx.time);
    p.v3('uPhone', ctx.phone[0], ctx.phone[1], ctx.phone[2]);
    for (const key in this.def.params) p.f(key, this.values[key]);
    const dt = this.ranAt ? Math.min(0.25, Math.max(0, (ctx.now - this.ranAt) / 1000)) : 0;
    this.ranAt = ctx.now;
    for (const key in this.runs) {
      const spec = this.def.params[key];
      const place = this.locked[key];
      if (place !== undefined && place !== null) this.runs[key] = place;
      else this.runs[key] += dt * (typeof spec.run === 'function' ? spec.run(this.values[key]) : this.values[key]);
      // (Kept small where the picture repeats, so it stays exact for hours.)
      if (spec.wrap) this.runs[key] = ((this.runs[key] % spec.wrap) + spec.wrap) % spec.wrap;
      p.f(`${key}Run`, this.runs[key]);
    }
    drawFullscreen(gl);
    return dst.tex;
  }

  dispose() {
    if (this.own) for (const t of this.own) t.dispose();
    this.history?.dispose();
    this.mips?.dispose();
  }
}

class Runner {
  constructor(pipe) {
    this.pipe = pipe;
    this.items = [];
    this.instances = new Map();
    const { gl, width, height } = pipe;
    this.a = new Target(gl, width, height);
    this.b = new Target(gl, width, height);
    this.out = null;
  }

  // Keeps instances (and their feedback buffers) for effects that survive.
  setItems(items) {
    const keep = new Set();
    for (const item of items) {
      const def = EFFECT_BY_ID[item.type];
      if (!def) continue;
      keep.add(item.uid);
      const existing = this.instances.get(item.uid);
      if (existing && existing.def === def) continue;
      existing?.dispose();
      try {
        this.instances.set(item.uid, new EffectInstance(this.pipe, def));
      } catch (err) {
        console.error(err);
        this.instances.delete(item.uid);
      }
    }
    for (const [uid, inst] of this.instances) {
      if (!keep.has(uid)) {
        inst.dispose();
        this.instances.delete(uid);
      }
    }
    this.items = items;
  }

  resize(w, h) {
    this.a.resize(w, h);
    this.b.resize(w, h);
    for (const inst of this.instances.values()) inst.resize(w, h);
  }

  // `resolve(item, inst)` fills inst.values (base value + modulation). When it
  // is null the previous values are reused (a scene that is fading out).
  render(ctx, srcTex, resolve) {
    let tex = srcTex;
    for (const item of this.items) {
      const inst = this.instances.get(item.uid);
      if (!inst) continue;
      if (resolve) resolve(item, inst);
      if (item.bypass || inst.values.mix <= 0) continue;
      // An effect that mixes input B in passes A through while B is off.
      if (inst.def.uses?.inputB && (!ctx.texB || ctx.bLevel === 0)) continue;
      const scratch = tex === this.a.tex ? this.b : this.a;
      tex = inst.render(ctx, tex, scratch, item);
    }
    this.out = tex;
    return tex;
  }

  // Whether an effect that will be drawn reads the motion map.
  usesMotion() {
    for (const item of this.items) {
      if (!item.bypass && this.instances.get(item.uid)?.def.uses?.motion) return true;
    }
    return this.drivenBy(DRIVE.MOTION);
  }

  // Whether an effect that will be drawn is "driven by" this (drive.js).
  drivenBy(kind) {
    for (const item of this.items) {
      const inst = this.instances.get(item.uid);
      if (!item.bypass && inst?.def.uses?.drive && driveOf(inst.values) === kind) return true;
    }
    return false;
  }

  dispose() {
    for (const inst of this.instances.values()) inst.dispose();
    this.instances.clear();
    this.a.dispose();
    this.b.dispose();
  }
}

export class Pipeline {
  constructor(gl, inputs) {
    this.gl = gl;
    this.inputs = inputs;
    this.width = 16;
    this.height = 16;
    this.programs = new Map();

    gl.bindVertexArray(gl.createVertexArray());
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);

    this.sourceProgram = new Program(gl, SOURCE_FRAG, 'source');
    this.patternProgram = new Program(gl, PATTERN_FRAG, 'pattern');
    this.copyProgram = new Program(gl, COPY_FRAG, 'copy');
    this.finalProgram = new Program(gl, FINAL_FRAG, 'final');
    this.mixProgram = new Program(gl, MIX_FRAG, 'mix');

    this.src = new Target(gl, this.width, this.height);
    this.srcDirty = true;
    // Input B, fitted like A. Only drawn while B is on.
    this.srcB = new Target(gl, this.width, this.height);
    this.srcBDirty = true;
    this.patternTime = 0;
    // The stand-by picture, and input A with it faded in over the top:
    // only drawn while input A's source has dropped (ctx.standby).
    this.sby = new Target(gl, this.width, this.height);
    this.srcOut = new Target(gl, this.width, this.height);
    this.thumbs = new Readback(gl, THUMB_W * 2, THUMB_H);

    // 1x1 white stand-in until a segmentation mask exists.
    this.noMask = createTexture(gl, 1, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255, 255]));

    // The motion maps of inputs A and B, and a stand-in that says "nothing
    // is moving". Each map is only refreshed while something reads it.
    const motionPrograms = { grey: new Program(gl, GREY_FRAG, 'motion grey'), motion: new Program(gl, MOTION_FRAG, 'motion map'), stats: new Program(gl, STATS_FRAG, 'motion stats') };
    this.motionA = new MotionMap(gl, motionPrograms, Readback);
    this.motionB = new MotionMap(gl, motionPrograms, Readback);
    this.noMotion = createTexture(gl, 1, 1);
    // Input B for an effect driven by it while B is off, and the body with
    // nobody in it.
    this.black = createTexture(gl, 1, 1);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    this.body = new BodyMap(gl);
    this.wantsBody = false;
    gl.bindTexture(gl.TEXTURE_2D, this.noMotion);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 128, 128]));

    this.cur = new Runner(this);
    this.prev = null;
    this.fade = null;

    this.preview = new Readback(gl, PREVIEW_W, PREVIEW_H);

    // Compile every effect up front so adding one mid-show never hitches.
    for (const def of Object.values(EFFECT_BY_ID)) {
      try {
        this.programFor(def);
      } catch (err) {
        console.error(err);
      }
    }
  }

  // Mean brightness (0..1) of the newest input frame, or null when the input
  // is not video. Reads back a 16x9 copy, so only use it while measuring.
  inputBrightness() {
    const gl = this.gl;
    if (this.inputs.kind === 'pattern' || !this.inputs.hasFrame) return null;
    this.probe ??= new Target(gl, 16, 9);
    this.probePixels ??= new Uint8Array(16 * 9 * 4);
    this.probe.bind();
    this.copyProgram.use().tex('uTex', 0, this.inputs.tex);
    drawFullscreen(gl);
    gl.readPixels(0, 0, 16, 9, gl.RGBA, gl.UNSIGNED_BYTE, this.probePixels);
    let sum = 0;
    for (let i = 0; i < this.probePixels.length; i += 4) sum += this.probePixels[i] * 0.2126 + this.probePixels[i + 1] * 0.7152 + this.probePixels[i + 2] * 0.0722;
    return sum / (16 * 9 * 255);
  }

  programFor(def) {
    let program = this.programs.get(def.id);
    if (!program) {
      program = new Program(this.gl, effectSource(def), `effect:${def.id}`);
      this.programs.set(def.id, program);
    }
    return program;
  }

  resize(w, h) {
    if (w === this.width && h === this.height) return;
    this.width = w;
    this.height = h;
    this.src.resize(w, h);
    this.srcDirty = true;
    this.srcB.resize(w, h);
    this.srcBDirty = true;
    this.sby.resize(w, h);
    this.srcOut.resize(w, h);
    this.motionA.resize(w, h);
    this.motionB.resize(w, h);
    this.cur.resize(w, h);
    this.prev?.resize(w, h);
  }

  // fade > 0 starts a crossfade from the running chain to the new one.
  setChain(items, fadeSeconds, now) {
    if (fadeSeconds > 0) {
      this.prev?.dispose();
      this.prev = this.cur;
      this.cur = new Runner(this);
      this.cur.setItems(items);
      this.fade = { start: now, duration: fadeSeconds * 1000 };
    } else {
      this.cur.setItems(items);
    }
  }

  fitScale(fit, slot = this.inputs) {
    const [iw, ih] = slot.size();
    if (!iw || !ih) return [1, 1];
    const r = this.width / this.height / (iw / ih);
    if (fit === 'stretch') return [1, 1];
    if (fit === 'contain') return [Math.max(1, r), Math.max(1, 1 / r)];
    return [Math.min(1, r), Math.min(1, 1 / r)];
  }

  // Draws one input (A, or B with `second`) into its working buffer. True
  // when the buffer has a new picture.
  updateSource(ctx, input, frozen, second = false) {
    const gl = this.gl;
    const slot = second ? this.inputs.b : this.inputs;
    const target = second ? this.srcB : this.src;
    const dirtyKey = second ? 'srcBDirty' : 'srcDirty';
    if (slot.kind === 'pattern') {
      if (!frozen) this.patternTime = ctx.time;
      if (frozen && !this[dirtyKey]) return false;
      target.bind();
      this.patternProgram.use().f('uTime', this.patternTime).v2('uResolution', this.width, this.height);
      drawFullscreen(gl);
      this[dirtyKey] = false;
      return true;
    }
    const uploaded = frozen ? false : slot.update();
    if (!(uploaded || this[dirtyKey]) || !slot.hasFrame) return false;
    const [sx, sy] = this.fitScale(input.fit, slot);
    target.bind();
    this.sourceProgram.use().tex('uTex', 0, slot.tex).v2('uFit', sx, sy).f('uMirror', input.mirror ? 1 : 0).f('uTurn', slot.quarter);
    drawFullscreen(gl);
    this[dirtyKey] = false;
    return true;
  }

  // What the chain starts from: input A, or while its source has dropped
  // (ctx.standby = { to, level }) input A's last frame with the stand-by
  // picture faded in over it. `to` is 'black', 'b', or a source by name.
  chainSource(ctx) {
    const gl = this.gl;
    const sb = ctx.standby;
    if (!sb || sb.level <= 0) return this.src.tex;
    const { inputs } = this;
    let tex = null;
    if (sb.to === 'b' || (sb.to === inputs.b.kind && sb.to)) tex = ctx.texB;
    else if (sb.to === 'pattern') {
      this.sby.bind();
      this.patternProgram.use().f('uTime', ctx.time).v2('uResolution', this.width, this.height);
      drawFullscreen(gl);
      tex = this.sby.tex;
    } else if (sb.to !== 'black' && sb.to !== inputs.kind) {
      const slot = inputs.standby;
      if (slot.kind !== sb.to) {
        slot.setKind(sb.to);
        slot.hasFrame = false;
      }
      slot.update();
      if (slot.hasFrame) {
        const [sx, sy] = this.fitScale(ctx.input.fit, slot);
        this.sby.bind();
        this.sourceProgram.use().tex('uTex', 0, slot.tex).v2('uFit', sx, sy).f('uMirror', ctx.input.mirror ? 1 : 0).f('uTurn', slot.quarter);
        drawFullscreen(gl);
        tex = this.sby.tex;
      }
    }
    // Nothing to stand by with (black was asked for, or that source has no
    // picture either): black.
    if (!tex) {
      this.sby.clear();
      tex = this.sby.tex;
    }
    this.srcOut.bind();
    this.mixProgram.use().tex('uA', 0, this.src.tex).tex('uB', 1, tex).f('uT', sb.level);
    drawFullscreen(gl);
    return this.srcOut.tex;
  }

  // Whether input B has a picture to mix in.
  hasB() {
    const b = this.inputs.b;
    return b.kind === 'pattern' || (!!b.kind && b.hasFrame);
  }

  // ctx: { time, now, phone, maskTex, maskFit, blink, master, bypassAll,
  //        frozen, input, resolve, canvasWidth, canvasHeight, wantPreview,
  //        motion }
  render(ctx) {
    const gl = this.gl;
    ctx.maskTex = ctx.maskTex ?? this.noMask;

    const newA = this.updateSource(ctx, ctx.input, ctx.frozen);
    const newB = this.inputs.b.kind ? this.updateSource(ctx, ctx.input, ctx.frozen, true) : false;
    ctx.texB = this.hasB() ? this.srcB.tex : null;

    // The motion maps, for the effects that read them (ctx.motion asks for
    // them on behalf of the modulation sources: { a, b }).
    const fx = !ctx.bypassAll && (this.cur.usesMotion() || !!this.prev?.usesMotion());
    const hasA = this.inputs.kind === 'pattern' || this.inputs.hasFrame;
    ctx.motionTex = this.noMotion;
    ctx.motionTexB = this.noMotion;
    if ((fx || ctx.motion?.a) && hasA) {
      this.motionA.update(this.src.tex, newA, ctx.now);
      ctx.motionTex = this.motionA.tex;
      if (ctx.motion?.a) this.motionA.readStats();
    }
    if ((fx || ctx.motion?.b) && ctx.texB) {
      this.motionB.update(this.srcB.tex, newB, ctx.now);
      ctx.motionTexB = this.motionB.tex;
      if (ctx.motion?.b) this.motionB.readStats();
    }

    // The body, for effects driven by it: the engine reads wantsBody to
    // switch segmentation on.
    this.wantsBody = !ctx.bypassAll && (this.cur.drivenBy(DRIVE.BODY) || !!this.prev?.drivenBy(DRIVE.BODY));
    ctx.bodyTex = this.black;
    if (this.wantsBody) {
      this.body.update(ctx.maskFit?.[3] > 0.5 ? ctx.maskTex : null, ctx.now);
      ctx.bodyTex = this.body.tex;
    } else this.body.idle();

    let fadeT = 1;
    if (this.fade) {
      fadeT = (ctx.now - this.fade.start) / this.fade.duration;
      if (fadeT >= 1) {
        fadeT = 1;
        this.fade = null;
        this.prev?.dispose();
        this.prev = null;
      }
    }

    const start = this.chainSource(ctx);
    let outA = start;
    let outB = start;
    if (!ctx.bypassAll) {
      outA = this.cur.render(ctx, start, ctx.resolve);
      if (this.prev) outB = this.prev.render(ctx, start, null);
    }
    if (!this.prev) outB = outA;

    const p = this.finalProgram.use();
    p.tex('uA', 0, outA).tex('uB', 1, outB);
    p.f('uFade', fadeT * fadeT * (3 - 2 * fadeT));
    p.f('uBlink', ctx.blink).f('uMaster', ctx.master).f('uTime', ctx.time).f('uFlash', ctx.flash ?? 0);
    p.v2('uResolution', this.width, this.height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, ctx.canvasWidth, ctx.canvasHeight);
    drawFullscreen(gl);

    if (ctx.wantPreview && !this.preview.busy) {
      this.preview.target.bind();
      drawFullscreen(gl);
      this.preview.start();
    }

    if (ctx.wantThumbs && !this.thumbs.busy) {
      this.thumbs.target.clear();
      this.drawThumb(ctx, 0, ctx.peek?.a || this.inputs.kind);
      this.drawThumb(ctx, THUMB_W, ctx.peek?.b || this.inputs.b.kind);
      this.thumbs.start();
    }
  }

  // One half of the strip of small views: the source `kind` as input A or B
  // is showing it, or, for a source neither is showing (the perform
  // screen's rollover), looked at through the spare slot. Left black when
  // that source has no picture.
  drawThumb(ctx, x, kind) {
    const gl = this.gl;
    const { inputs } = this;
    if (!kind) return;
    gl.viewport(x, 0, THUMB_W, THUMB_H);
    let tex = null;
    if (kind === inputs.kind) tex = inputs.kind === 'pattern' || inputs.hasFrame ? this.src.tex : null;
    else if (kind === inputs.b.kind) tex = ctx.texB;
    else if (kind === 'pattern') {
      this.patternProgram.use().f('uTime', ctx.time).v2('uResolution', this.width, this.height);
      drawFullscreen(gl);
      return;
    } else {
      const peek = inputs.peek;
      if (peek.kind !== kind) {
        peek.setKind(kind);
        peek.hasFrame = false;
      }
      // Whatever frame the feed has now: the "new frame" flag is not this
      // slot's to wait for.
      peek.force = true;
      if (!peek.feed?.ready || !peek.update()) return;
      const [sx, sy] = this.fitScale(ctx.input.fit, peek);
      this.sourceProgram.use().tex('uTex', 0, peek.tex).v2('uFit', sx, sy).f('uMirror', ctx.input.mirror ? 1 : 0).f('uTurn', peek.quarter);
      drawFullscreen(gl);
      return;
    }
    if (!tex) return;
    this.copyProgram.use().tex('uTex', 0, tex);
    drawFullscreen(gl);
  }

  // Non-blocking readback of the preview started in render(). Returns
  // { width, height, pixels } once the GPU has finished, otherwise null.
  pollPreview() {
    return this.preview.poll();
  }

  // The averaged motion map of input A ('a') or B, for the modulation sources.
  pollMotion(which) {
    return (which === 'b' ? this.motionB : this.motionA).stats.poll();
  }

  // The same for the strip of small input views.
  pollThumbs() {
    return this.thumbs.poll();
  }
}
