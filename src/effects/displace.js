export default {
  id: 'displace',
  name: 'Pixel Displacement',
  params: {
    source: { options: { Noise: 0, 'Own brightness': 1, 'Own colour': 2 }, default: 0 },
    amount: { min: 0, max: 1, default: 0.04, step: 0.001, curve: 2.5 },
    scale: { min: 0.5, max: 80, default: 5, step: 0.1, curve: 2 },
    // How fast the noise drifts (it `run`s: see Kaleidoscope's spin). Not
    // offered to the tempo: a drift has no cycle for a bar to mean.
    speed: { min: 0, max: 8, default: 0.5, step: 0.01, curve: 2, run: true },
    angle: { min: -1, max: 1, default: 0, step: 0.005 },
  },
  frag: /* glsl */ `
vec4 effect(vec2 uv) {
  // d is the direction each pixel is pushed, roughly -1..1 per axis.
  vec2 d;
  if (source < 0.5) {
    vec2 q = uv * vec2(ASPECT, 1.0) * scale;
    d = vec2(noise2(q + speedRun), noise2(q + 37.0 - speedRun)) * 2.0 - 1.0;
  } else if (source < 1.5) {
    d = vec2(luma(texture(uTex, uv).rgb) * 2.0 - 1.0, 0.0);
  } else {
    d = texture(uTex, uv).rg * 2.0 - 1.0;
  }
  d = rot2(angle * PI) * d;
  d.x /= ASPECT;
  return texture(uTex, mirrorUv(uv + d * amount));
}
`,
};
