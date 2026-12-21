// The GPU preview: renders the photo with WebGL2 from the Base (sent once,
// half floats: /api/gpu/base) and a recipe of the settings (/api/gpu/recipe,
// render/gpu.go). The recipe is the state of the Go render's own pixOp —
// its matrices and its per-brightness functions sampled into tables — so
// this file executes the Go model step by step (render.go renderInto,
// pixOp.apply / applyMeasured, film.go grain, sppsharpen.go, sharpen),
// and the export stays the Go render. A colour film's 3-D table (colorfilm.go)
// is a 3-D texture fetched once per film. Colour blotches still asks for CPU.
"use strict";
const GPU = (() => {
  const N = 2048;          // render.GPULutN
  const FILM_N = 4096;     // render.filmToneN
  let gl = null, canvas = null, progs = null, quad = null;
  let base = null;         // {key, w, h, hdr, rgb, aux}
  let fbs = [];            // ping-pong targets {tex, fb}
  let halo = null;         // cached blurred halation map {key, src, r, tex, fb}
  let chroma = null;       // cached coarse chroma-smooth delta {key, src, cell, cw, ch, ctex, cfb, dtex, dfb}
  let luts = null, film = null, filmLen = 0, curveTex = null;
  const lutBuf = new Float32Array(17 * (N + 1));
  const curveBuf = new Float32Array(4 * 256);
  const localBuf = new Float32Array(64);
  const goctBuf = new Float32Array(18);
  const CF_CACHE_MAX = 16;
  const cfCache = new Map();   // colour film key -> {lut (3-D), curve, hdr}, LRU order

  const VS = `#version 300 es
in vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }`;
  const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
out vec4 o;
float enc(float x){ x = clamp(x, 0., 1.); return x <= 0.0031308 ? x * 12.92 : 1.055 * pow(x, 1. / 2.4) - 0.055; }
float dec(float x){ x = clamp(x, 0., 1.); return x <= 0.04045 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4); }
`;
  // Film grain, shared by the first pass (the 1:1 render and the unsharpened
  // path) and the output pass (task 58: at a reduced view the grain is laid
  // on after SPP and the Sharpness slider, with the export's retained gain).
  // render/film.go's lattice, Gaussian hash and density curve, verbatim.
  const GRAIN = `
uniform int uGrainN;
uniform vec2 uGrainOct[9];
uniform float uGrainRho, uGrainFine;
uniform uint uGrainSeed;
uniform bool uGrainMono, uGrainPost;
uniform float uGrainGain;
uint hash32(uint x){ x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16; return x; }
float unorm(uint h){ return float(h >> 8) * (1. / 16777216.); }
// The same value-noise lattice and Gaussian hash as render/film.go. cell is
// the clump's size in output pixels; a reduced view can keep a clump with
// cell < 1 (film.go buildGrain), and the bilinear sample below is the same
// one the CPU draws.
float grainLat(int x, int y, uint seed){
  uint h = hash32(uint(x) * 0x9e3779b1u ^ uint(y) * 0x85ebca77u ^ seed);
  return (2. * unorm(h) - 1.) * 1.7320508;
}
float grainSample(int px, int py, float cell, uint seed){
  float fx = (float(px) + 0.5) / cell, fy = (float(py) + 0.5) / cell;
  float ix = floor(fx), iy = floor(fy);
  int x0 = int(ix), y0 = int(iy);
  float tx = fx - ix, ty = fy - iy;
  float a = mix(grainLat(x0, y0, seed), grainLat(x0 + 1, y0, seed), tx);
  float b = mix(grainLat(x0, y0 + 1, seed), grainLat(x0 + 1, y0 + 1, seed), tx);
  return mix(a, b, ty) * 1.5;
}
float grainOctAt(int px, int py, float cell, int j, int c){
  return grainSample(px, py, cell, uGrainSeed ^ 0x5bf03635u ^ uint(j) * 0x9e3779b9u ^ uint(c) * 0x85ebca6bu);
}
float grainCommonAt(int px, int py, float cell, int j){
  return grainSample(px, py, cell, uGrainSeed ^ 0x1234567u ^ uint(j) * 0x9e3779b9u);
}
float grainGauss(uint i, uint seed){
  uint a = hash32(i * 0x9e3779b1u + seed), b = hash32(a ^ 0x85ebca6bu);
  float s = float(a & 0xffffu) + float(a >> 16) + float(b & 0xffffu) + float(b >> 16);
  return (s / 65535. - 2.) * 1.7320508;
}
float grainFineAt(uint i, int c){
  return grainGauss(i, uGrainSeed ^ 0x5bf03635u ^ uint(c) * 0x85ebca6bu);
}
float grain1(float v, float n){
  if (v <= 0.) return v;
  float u = min(1., enc(v)), amp = 4. * u * (1. - u);
  return v * exp(-2.302585 * amp * n);
}
vec3 filmGrainField(int px, int py, uint i){
  float sqi = sqrt(max(0., 1. - uGrainRho)), sqr = sqrt(max(0., uGrainRho));
  vec3 n = vec3(0.);
  for (int j = 0; j < 9; j++){
    if (j >= uGrainN) break;
    float cell = uGrainOct[j].x, amp = uGrainOct[j].y;
    if (uGrainMono){
      n += vec3(amp * grainCommonAt(px, py, cell, j));
    } else {
      float com = uGrainRho > 0. ? grainCommonAt(px, py, cell, j) : 0.;
      n += vec3(amp * (sqi * grainOctAt(px, py, cell, j, 0) + sqr * com),
                amp * (sqi * grainOctAt(px, py, cell, j, 1) + sqr * com),
                amp * (sqi * grainOctAt(px, py, cell, j, 2) + sqr * com));
    }
  }
  if (uGrainFine > 0.){
    if (uGrainMono){
      n += vec3(uGrainFine * grainGauss(i, uGrainSeed ^ 0x1234567u));
    } else {
      float com = uGrainRho > 0. ? grainGauss(i, uGrainSeed ^ 0x1234567u) : 0.;
      n += vec3(uGrainFine * (sqi * grainFineAt(i, 0) + sqr * com),
                uGrainFine * (sqi * grainFineAt(i, 1) + sqr * com),
                uGrainFine * (sqi * grainFineAt(i, 2) + sqr * com));
    }
  }
  return n;
}
vec3 filmGrainApply(vec3 c, vec3 n, float gain){
  return vec3(grain1(c.r, n.r * gain), grain1(c.g, n.g * gain), grain1(c.b, n.b * gain));
}
`;
  // SPP's monochrome grain (render/monograin.go), shared by the first pass
  // (1:1 and the unsharpened path) and the output pass (task 81: a reduced
  // view lays it on after SPP and the Sharpness slider, with the export's
  // retained sharpening gain). One coarse octave (cell 1 when the reduced
  // clump is below a pixel) and the per-pixel Gaussian.
  const MONO = `
uniform vec3 uMonoTone;
uniform int uSGN;
uniform vec2 uSGOct[2];
uniform float uSGSigma, uSGMean, uSGQ, uSGFine;
uniform uint uSGSeed;
uniform bool uSGPost;
uniform float uSGGain;
float monoGrainField(int px, int py, uint i){
  float n = 0.;
  for (int j = 0; j < 2; j++){
    if (j >= uSGN) break;
    n += uSGOct[j].y * grainSample(px, py, uSGOct[j].x, uSGSeed ^ 0x1234567u ^ uint(j) * 0x9e3779b9u);
  }
  n += uSGFine * grainGauss(i, uSGSeed ^ 0x1234567u);
  return n;
}
// render/monograin.go apply: the tone weight in the encoded domain.
vec3 monoGrainApplyLin(vec3 c, float n, float gain){
  float u = enc(c.r);
  float w = pow(max(0., 4. * u * (1. - u)), uSGQ);
  u = clamp(u + (uSGMean + uSGSigma * n * gain) * w / 255., 0., 1.);
  return vec3(dec(u));
}
// monograin.go add8: the sharpened value is already 8-bit and toned; recover
// the grey the weight is read on from channel 0, then add the same delta to
// all three so SPP's constant toning is preserved.
vec3 monoGrainApply8(vec3 v, float n, float gain){
  float u = v.r / 255. - uMonoTone.r;
  float w = pow(max(0., 4. * u * (1. - u)), uSGQ);
  float d = (uSGMean + uSGSigma * n * gain) * w / 255.;
  return floor(clamp(vec3(v.r / 255. + d, v.g / 255. + d, v.b / 255. + d), 0., 1.) * 255. + 0.5);
}
`;
  // Pass 1: one pixel through pixOp (+ grain), written as 8-bit values.
  const PIX = HEAD + GRAIN + MONO + `
uniform sampler2D uRGB, uAux, uLut, uFilm, uCFCurve, uLayerTex, uHalo, uCurveTex, uChromaDC;
uniform float uHaloK, uBloomK, uChromaK;
uniform int uChromaCell;
uniform ivec2 uChromaSize;
uniform bool uWBUser, uSplitOn, uCurveOn;
uniform vec3 uWBGain, uSplitS, uSplitH;
uniform float uSplitSSat, uSplitHSat, uSplitMid, uVigAmt, uVigMid;
uniform highp sampler3D uCFLut;
uniform bool uCF;
uniform vec3 uCFInv[3], uCFA[3], uCFB[3];   // linear sRGB -> layers; root-polynomial (r,g,b) and (√rg,√gb,√rb) rows
uniform float uCFH, uCFExp, uCFDmax, uCFN, uCFLgMin, uCFLgMax, uCFCurveN, uCFBlack;
uniform bool uCFIR;   // EIR: the first layer's exposure is the false-colour IR estimate
uniform int uW, uH;
uniform bool uUndo, uUndoGamma, uMeasured, uMono, uFilmTone, uWB, uWBTaste, uMM, uMMTaste, uFillABCK, uFillLocal;
uniform int uLayerMode;   // 0 none, 1 matrix, 2 mono weights
uniform vec3 uUndoM[3], uLayerM[3], uLayerMono, uWBM[3], uMMM[3], uGain, uTint;
uniform float uMaskScale, uFill, uHL, uBlk, uCT, uSatF, uSatMeasure, uWBSat, uMMSat, uFilmScale;
// SPP's Monochrome tab (render/monograin.go): the measured base gamma, the
// toning offsets, the radial Shading Effect about the whole frame, and the
// monochrome grain's one coarse octave plus its per-pixel octave.
uniform bool uMonoNew;
uniform float uMonoGamma;
uniform float uMonoShadeR, uMonoShadeA;
// Task 54: the three tone-mapped layers are a second RGB block of the base;
// the mixer weights, high-ISO per-layer gain/floor and black lift come from
// the recipe (render/gpu.go). When uMonoLayers is set they replace the RGB
// base and uLayerMono.
uniform bool uMonoLayers;
uniform vec3 uMonoW, uMonoA, uMonoF;
uniform vec3 uMonoG[3];
uniform float uMonoB;
uniform vec2 uOrigin, uFull;
uniform float uScale;
uniform float uNDGain;
uniform int uGND;
uniform float uGNDStops, uGNDCos, uGNDSin, uGNDCentre, uGNDSoft;
uniform int uMode;
uniform float uLocal[64];
uniform bool uHSLOn;
uniform float uHSLH[8], uHSLS[8], uHSLL[8];
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
// LUT rows (render/gpu.go): 0-1 pre x/c, 2-3 post x/c, 4-7 fill A/B/C/K,
// 8 local-fill chroma, 9-11 WB curves, 12 WB taste tone, 13-15 mode curves, 16 mode taste tone.
float lut(int row, float x){
  float f = clamp(x, 0., 1.) * ${N}.;
  int i = min(int(f), ${N} - 1);
  float a = texelFetch(uLut, ivec2(i, row), 0).r, b = texelFetch(uLut, ivec2(i + 1, row), 0).r;
  return a + (b - a) * (f - float(i));
}
vec3 mul(vec3 m[3], vec3 v){ return vec3(dot(m[0], v), dot(m[1], v), dot(m[2], v)); }
vec3 corr(vec3 c, vec3 m[3], bool taste, float sat, int row){
  if (taste){
    float y = dot(LUMA, c);
    if (y <= 1e-6) return vec3(0.);
    float y2 = lut(row + 3, enc(y)), k = y2 / y;
    return y2 + sat * (c * k - y2);
  }
  vec3 v = mul(m, c);
  return vec3(lut(row, enc(v.r)), lut(row + 1, enc(v.g)), lut(row + 2, enc(v.b)));
}
float filmTone(float y){
  if (y <= 0.) return 0.;
  float x = sqrt(sqrt(y)) * uFilmScale;
  if (x >= ${FILM_N}.) return texelFetch(uFilm, ivec2(${FILM_N}, 0), 0).r;
  int i = int(x);
  float a = texelFetch(uFilm, ivec2(i, 0), 0).r, b = texelFetch(uFilm, ivec2(i + 1, 0), 0).r;
  return a + (b - a) * (x - float(i));
}
float hueWeight(float h, float c, float half_){ float d = abs(h - c); if (d > 180.) d = 360. - d; return max(0., 1. - d / half_); }
// A pixel whose darkest channel is nearly white is a clipped white; fade its
// chroma so uneven channel clipping cannot draw a coloured rim.
float hlDesat(vec3 c){
  float mn = min(c.r, min(c.g, c.b));
  if (mn <= 0.9) return 0.;
  if (mn >= 1.) return 1.;
  float u = (mn - 0.9) / 0.1;
  return u * u * (3. - 2. * u);
}
float bilerp8(float s, float p){
  float fs = clamp(s * 8. - 0.5, 0., 7.), fp = clamp(p * 8. - 0.5, 0., 7.);
  int s0 = min(int(fs), 6), p0 = min(int(fp), 6);
  float ts = fs - float(s0), tp = fp - float(p0);
  float a = uLocal[s0 * 8 + p0] + (uLocal[s0 * 8 + p0 + 1] - uLocal[s0 * 8 + p0]) * tp;
  float b = uLocal[(s0 + 1) * 8 + p0] + (uLocal[(s0 + 1) * 8 + p0 + 1] - uLocal[(s0 + 1) * 8 + p0]) * tp;
  return a + (b - a) * ts;
}
// A colour film (colorfilm.go apply): sensor layers -> film exposures ->
// each layer's curve -> the 3-D table (-log10 linear sRGB).
float cfCurve(int k, float lg){
  float f = clamp((lg - uCFLgMin) / (uCFLgMax - uCFLgMin), 0., 1.) * (uCFCurveN - 1.);
  int i = min(int(f), int(uCFCurveN) - 2);
  float a = texelFetch(uCFCurve, ivec2(i, k), 0).r, b = texelFetch(uCFCurve, ivec2(i + 1, k), 0).r;
  return a + (b - a) * (f - float(i));
}
// EIR's visible-light estimate of the infrared-sensitive cyan layer
// (render/colorfilm.go irEstimate). The vegetation index is a chromaticity
// ratio, independent of brightness; a plant gets a 0.45 NIR reflectance, a
// blue sky almost none, and lit non-vegetation the visible luminance, tending
// to at least 0.30 through a smooth 0.02..0.10 luminance ramp (a threshold
// here would posterise dark skin and hair).
float irEstimate(vec3 p){
  float s = p.r + p.g + p.b + 1e-6;
  float vi = (p.g - 0.5 * (p.r + p.b)) / s;
  float bg = p.b / (p.g + 1e-6);
  float veg = smoothstep(0.0, 0.06, vi) * (1.0 - smoothstep(0.80, 1.02, bg));
  float be = (p.b - p.r) / s;
  float sky = smoothstep(0.06, 0.22, be);
  float y = dot(vec3(0.2126, 0.7152, 0.0722), p);
  float lit = y + (max(y, 0.30) - y) * smoothstep(0.02, 0.10, y);
  return veg * 0.45 + (1.0 - veg) * (1.0 - sky) * lit;
}
vec3 colorFilm(vec3 c){
  // One mul per statement: ANGLE (Direct3D) got a nested
  // mul(a, mul(b, c)) of uniform arrays wrong.
  vec3 l = mul(uCFInv, c);
  vec3 q = max(l, 0.);
  vec3 s = sqrt(vec3(q.r * q.g, q.g * q.b, q.r * q.b));
  vec3 ha = mul(uCFA, l);
  vec3 hb = mul(uCFB, s);
  vec3 h = (ha + hb) * uCFH;
  if (uCFIR) h.r = irEstimate(l) * uCFH;
  vec3 D = vec3(cfCurve(0, log(max(h.r, 1e-6)) / log(10.)), cfCurve(1, log(max(h.g, 1e-6)) / log(10.)), cfCurve(2, log(max(h.b, 1e-6)) / log(10.)));
  vec3 t = (clamp(D / uCFDmax, 0., 1.) * (uCFN - 1.) + 0.5) / uCFN;
  vec3 v = texture(uCFLut, vec3(t.b, t.g, t.r)).rgb;   // x = D_B (fastest), y = D_G, z = D_R
  return pow(vec3(10.), -v);
}
float sampleCurve(int row, float v){
  float f = clamp(v, 0., 1.) * 255.;
  int i = min(int(f), 254);
  float a = texelFetch(uCurveTex, ivec2(i, row), 0).r;
  float b = texelFetch(uCurveTex, ivec2(i + 1, row), 0).r;
  return a + (b - a) * (f - float(i));
}
vec3 rgbToHSL(vec3 c){
  float mx = max(c.r, max(c.g, c.b)), mn = min(c.r, min(c.g, c.b));
  float l = 0.5 * (mx + mn), d = mx - mn;
  if (d < 1e-6) return vec3(0., 0., l);
  float s = l > 0.5 ? d / (2. - mx - mn) : d / (mx + mn);
  float h;
  if (mx == c.r){ h = (c.g - c.b) / d + (c.g < c.b ? 6. : 0.); }
  else if (mx == c.g){ h = (c.b - c.r) / d + 2.; }
  else { h = (c.r - c.g) / d + 4.; }
  return vec3(h * 60., s, l);
}
float hue2rgb(float p, float q, float t){
  if (t < 0.) t += 1.; else if (t > 1.) t -= 1.;
  if (t < 1./6.) return p + (q - p) * 6. * t;
  if (t < 0.5) return q;
  if (t < 2./3.) return p + (q - p) * (2./3. - t) * 6.;
  return p;
}
vec3 hslToRGB(float h, float s, float l){
  if (s <= 1e-6) return vec3(l);
  h = mod(mod(h, 360.) + 360., 360.);
  float hn = h / 360.;
  float q = l < 0.5 ? l * (1. + s) : l + s - l * s;
  float p = 2. * l - q;
  return vec3(hue2rgb(p, q, hn + 1./3.), hue2rgb(p, q, hn), hue2rgb(p, q, hn - 1./3.));
}
vec3 applyHSL(vec3 c){
  vec3 ec = vec3(enc(c.r), enc(c.g), enc(c.b));
  vec3 hsl = rgbToHSL(ec);
  if (hsl.y < 0.01) return c;
  const float centers[8] = float[8](0., 30., 60., 120., 180., 240., 280., 320.);
  float dh = 0., ds = 0., dl = 0.;
  for (int i = 0; i < 8; i++){
    int j = (i + 1) % 8;
    float c0 = centers[i], c1 = centers[j];
    float span = c1 - c0; if (span <= 0.) span += 360.;
    float dist = hsl.x - c0; if (dist < 0.) dist += 360.;
    if (dist >= 0. && dist <= span){
      float t = dist / span;
      dh = (1. - t) * uHSLH[i] + t * uHSLH[j];
      ds = (1. - t) * uHSLS[i] + t * uHSLS[j];
      dl = (1. - t) * uHSLL[i] + t * uHSLL[j];
      break;
    }
  }
  float sm = min(1., hsl.y * 8.);
  float h2 = hsl.x + dh * 30. * sm;
  float s2 = clamp(hsl.y * (1. + ds * sm), 0., 1.);
  float l2 = clamp(hsl.z + dl * 0.25 * sm * min(hsl.z, 1. - hsl.z) * 4., 0., 1.);
  vec3 nr = hslToRGB(h2, s2, l2);
  return vec3(dec(nr.r), dec(nr.g), dec(nr.b));
}
void main(){
  ivec2 q = ivec2(gl_FragCoord.xy);            // image row q.y (row 0 = top)
  vec3 c = texelFetch(uRGB, q, 0).rgb;
  // render/chromasmooth.go: coarse bilateral chroma delta added in linear space.
  if (uChromaK > 0.){
    vec2 gxy = (vec2(q) + 0.5) / float(uChromaCell) - 0.5;
    ivec2 g0 = clamp(ivec2(floor(gxy)), ivec2(0), uChromaSize - 1);
    ivec2 g1 = min(g0 + 1, uChromaSize - 1);
    vec2 ft = clamp(gxy - floor(gxy), 0., 1.);
    vec3 dc00 = texelFetch(uChromaDC, g0, 0).rgb;
    vec3 dc10 = texelFetch(uChromaDC, ivec2(g1.x, g0.y), 0).rgb;
    vec3 dc01 = texelFetch(uChromaDC, ivec2(g0.x, g1.y), 0).rgb;
    vec3 dc11 = texelFetch(uChromaDC, g1, 0).rgb;
    vec3 dc = mix(mix(dc00, dc10, ft.x), mix(dc01, dc11, ft.x), ft.y);
    float d = max(dot(LUMA, c), 0.) + 0.02;
    c = max(vec3(0.), c + uChromaK * dc * d);
  }
  // render/film.go addHalo + render/grading.go addBloom & applyWB in linear space before tone.
  if (uHaloK > 0. || uBloomK > 0.){
    vec2 hb = texelFetch(uHalo, q, 0).rg;
    if (uHaloK > 0.){ float h = uHaloK * hb.r; c.r += h; c.g += 0.2 * h; }
    if (uBloomK > 0.){ c += vec3(uBloomK * hb.g); }
  }
  if (uWBUser) c *= uWBGain;
  // SPP's Monochrome mixes the toned layers (render.go applyAt): each layer
  // is gained and floored, then the mixer's weights are applied.
  if (uMonoLayers) c = vec3(max(0., dot(uMonoW, uMonoA * mul(uMonoG, texelFetch(uLayerTex, q, 0).rgb) + uMonoF)));
  vec3 aux = texelFetch(uAux, q, 0).rgb;      // mask, da, db
  if (uUndo){
    if (uUndoGamma) c = vec3(enc(max(0., c.r)), enc(max(0., c.g)), enc(max(0., c.b)));
    c = mul(uUndoM, c);
    if (uUndoGamma) c = vec3(dec(max(0., c.r)), dec(max(0., c.g)), dec(max(0., c.b)));
  }
  if (uLayerMode == 1) c = mul(uLayerM, c);
  else if (uLayerMode == 2) c = vec3(max(0., dot(uLayerMono, c)));
  if (uMeasured){
    if (uWB) c = corr(c, uWBM, uWBTaste, uWBSat, 9);
    if (uMM) c = corr(c, uMMM, uMMTaste, uMMSat, 13);
    c *= uTint;
    float des = hlDesat(c);
    float Y = dot(LUMA, c);
    if (uMonoNew){ Y = max(0., Y + uMonoB); if (Y > 0.) Y = pow(Y, uMonoGamma); }
    vec3 ch = c - Y;
    float x = enc(Y);
    float chroma = lut(1, x); x = lut(0, x);
    if (uFillABCK){
      float k = lut(7, x);
      x = clamp(x + lut(4, x) + lut(5, x) * aux.g + lut(6, x) * aux.b, 0., 1.);
      chroma *= max(0., k);
    } else if (uFillLocal){
      float k = lut(8, x);
      x = clamp(x + bilerp8(aux.r, x), 0., 1.);
      chroma *= max(0., k);
    }
    chroma *= lut(3, x); x = lut(2, x);
    float Y2 = dec(x);
    c = uMono ? vec3(Y2) : Y2 + ch * (chroma * uSatMeasure * (1. - des));
  } else {
    if (uCF) c = (colorFilm(c * uCFExp) + vec3(uCFBlack)) * uGain / uCFExp;
    else c *= uGain;
    if (uFill != 0.){
      float m = min(1., aux.r * uMaskScale), wt = (1. - m) * (1. - m);
      c *= exp2(uFill * wt);
    }
    float des = hlDesat(c);
    float Y = dot(LUMA, c);
    if (uMonoNew){
      Y = max(0., Y + uMonoB);
      if (Y > 0.){ float Yg = pow(Y, uMonoGamma), k = Yg / Y; c *= k; Y = Yg; }
      else c = vec3(0.);
    }
    if (uFilmTone && Y > 1e-6){ float Yf = filmTone(Y); c *= Yf / Y; Y = Yf; }
    if (Y > 1e-6){
      float Y2 = Y;
      // A shoulder, not a scale (render.go apply): white stays white.
      if (uHL < 0.) Y2 = Y * (1. + 2. * uHL * Y * (1. - Y)); else if (uHL > 0.) Y2 = Y * (1. + uHL * Y * Y);
      float v = enc(Y2);
      if (uBlk != 0.) v = max(0., (v - uBlk) / (1. - uBlk));
      if (uCT != 0.){ v = clamp(v, 0., 1.); float s = v * v * (3. - 2. * v); v += uCT * (s - v); }
      float Y3 = dec(v);
      c *= Y3 / Y; Y = Y3;
    }
    float f = uSatF * (1. - des);
    if (uMode == 6 || uMode == 7){
      float hx = c.r - 0.5 * (c.g + c.b), hy = 0.8660254 * (c.g - c.b);
      float hue = degrees(atan(hy, hx)); if (hue < 0.) hue += 360.;
      if (uMode == 6) f *= 0.86 + 0.12 * hueWeight(hue, 30., 35.);
      else f *= 1.05 + 0.15 * max(hueWeight(hue, 110., 60.), hueWeight(hue, 215., 45.));
    }
    if (uMono) c = vec3(Y); else if (f != 1.) c = Y + (c - Y) * f;
  }
  if (uMonoNew && uMonoShadeA > 0.){
    // render.go monoShade: radial about the WHOLE frame (a crop is placed by
    // uOrigin/uFull), multiplicative on the encoded value, plus the measured
    // -1/255 every shading export carries.
    vec2 p = vec2(uOrigin.x + (float(q.x) + 0.5) / uScale, uOrigin.y + (float(q.y) + 0.5) / uScale);
    vec2 ctr = uFull * 0.5;
    float rn = length(p - ctr) / max(1e-6, length(ctr));
    float inner = min(0.95, 0.72 * uMonoShadeR);
    float tt = clamp((rn - inner) / (1. - inner), 0., 1.);
    float gain = 1. - 0.56 * uMonoShadeA * pow(tt, 6.06 - 3.32 * uMonoShadeR);
    float us = enc(c.r) * gain - 1. / 255.;
    c = vec3(dec(clamp(us, 0., 1.)));
  }
  // At a reduced view the film grain is held back and laid on in the output
  // pass after SPP and the Sharpness slider (task 58), with its retained gain.
  if (!uGrainPost && (uGrainN > 0 || uGrainFine > 0.)){
    c = filmGrainApply(c, filmGrainField(q.x, q.y, uint(q.y * uW + q.x)), 1.);
  }
  // A reduced view holds SPP's mono grain back and lays it on in the output
  // pass after the Sharpness slider (task 81), with its retained gain.
  if (!uSGPost && (uSGN > 0 || uSGFine > 0.)){
    c = monoGrainApplyLin(c, monoGrainField(q.x, q.y, uint(q.y * uW + q.x)), 1.);
  }
  if (uMonoNew && (uMonoTone.r != 0. || uMonoTone.g != 0. || uMonoTone.b != 0.)){
    // render.go applyMonoTone: SPP's measured constant 8-bit offsets.
    c = vec3(dec(clamp(enc(c.r) + uMonoTone.r, 0., 1.)),
             dec(clamp(enc(c.g) + uMonoTone.g, 0., 1.)),
             dec(clamp(enc(c.b) + uMonoTone.b, 0., 1.)));
  }
  if (uCurveOn){
    vec3 ec = vec3(enc(c.r), enc(c.g), enc(c.b));
    ec = vec3(sampleCurve(0, ec.r), sampleCurve(0, ec.g), sampleCurve(0, ec.b));
    ec = vec3(sampleCurve(1, ec.r), sampleCurve(2, ec.g), sampleCurve(3, ec.b));
    c = vec3(dec(ec.r), dec(ec.g), dec(ec.b));
  }
  if (uHSLOn) c = applyHSL(c);
  if (uSplitOn){
    vec3 ec = vec3(enc(c.r), enc(c.g), enc(c.b));
    float sy = dot(LUMA, ec);
    float ws = 0., wh = 0.;
    if (uSplitSSat > 0. && sy < uSplitMid){
      float t = 1. - sy / uSplitMid;
      ws = t * t * uSplitSSat * 0.35 * min(1., sy * 6.);
    }
    if (uSplitHSat > 0. && sy > uSplitMid){
      float t = (sy - uSplitMid) / (1. - uSplitMid);
      wh = pow(t, 1.5) * uSplitHSat * 0.35 * min(1., (1. - sy) * 6.);
    }
    if (ws > 0. || wh > 0.){
      ec = clamp(ec + ws * uSplitS + wh * uSplitH, 0., 1.);
      c = vec3(dec(ec.r), dec(ec.g), dec(ec.b));
    }
  }
  // Density filters & colour vignette, after the grain, exactly as renderInto applies them.
  if (uNDGain != 1.) c *= uNDGain;
  if (uGND == 1){
    float u = (0.5 - (float(q.y) + 0.5) / float(uH)) * uGNDCos + ((float(q.x) + 0.5) / float(uW) - 0.5) * uGNDSin;
    float t = clamp((u - uGNDCentre) / uGNDSoft + 0.5, 0., 1.);
    t = t * t * (3. - 2. * t);
    c *= exp2(-uGNDStops * t);
  }
  if (uVigAmt != 0.){
    vec2 vp = vec2((float(q.x) + 0.5) / float(uW) - 0.5, (float(q.y) + 0.5) / float(uH) - 0.5);
    float rn = length(vp) / 0.7071067811865476;
    float inner = uVigMid * 0.7;
    float vt = clamp((rn - inner) / max(0.05, 1. - inner), 0., 1.);
    vt = vt * vt * (3. - 2. * vt);
    c *= exp2(uVigAmt * 2. * vt);
  }
  // uint8(enc(v)*255 + 0.5)
  o = vec4(floor(vec3(enc(c.r), enc(c.g), enc(c.b)) * 255. + 0.5), 255.);
}`;
  // Pass 2: horizontal 7-tap Gaussian (sigma 1) of the 8-bit image.
  const BLURH = HEAD + `
uniform sampler2D uSrc; uniform int uW; uniform float uK[7];
void main(){ ivec2 q = ivec2(gl_FragCoord.xy); vec3 s = vec3(0.);
  for (int j = -3; j <= 3; j++) s += uK[j + 3] * texelFetch(uSrc, ivec2(clamp(q.x + j, 0, uW - 1), q.y), 0).rgb;
  o = vec4(s, 255.); }`;
  // Pass 3: vertical blur and the unsharp mask (sppsharpen.go), to 8 bits.
  const USM = HEAD + `
uniform sampler2D uSrc, uBlur; uniform int uH; uniform float uK[7], uA, uThr;
void main(){ ivec2 q = ivec2(gl_FragCoord.xy); vec3 s = vec3(0.);
  for (int j = -3; j <= 3; j++) s += uK[j + 3] * texelFetch(uBlur, ivec2(q.x, clamp(q.y + j, 0, uH - 1)), 0).rgb;
  vec3 v = texelFetch(uSrc, q, 0).rgb;
  // sppsharpen.go usmGate: the eight neighbours' luma range, not the centre.
  ivec2 sz = textureSize(uSrc, 0);
  float lv = dot(v, vec3(0.2126, 0.7152, 0.0722));
  float lmin = lv, lmax = lv;
  for (int dy = -1; dy <= 1; dy++)
    for (int dx = -1; dx <= 1; dx++){
      if (dx == 0 && dy == 0) continue;
      vec3 c = texelFetch(uSrc, clamp(q + ivec2(dx, dy), ivec2(0), sz - 1), 0).rgb;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      lmin = min(lmin, l); lmax = max(lmax, l);
    }
  float g = uThr > 0. ? smoothstep(0.5 * uThr, 1.5 * uThr, lmax - lmin) : 1.;
  o = vec4(floor(clamp(v + uA * (v - s) * g, 0., 255.) + 0.5), 255.); }`;
  // Pass 4: the Sharpness slider's 3x3 cross (render.go sharpen), then the
  // deferred film grain with the export's retained sharpening gain (task 58)
  // and the deferred mono grain (task 81). When uFlip is true this goes
  // straight to the canvas (row 0 = top); when false it stays in 0..255
  // RGBA16F for the optional impulse-clean pass.
  const OUT = HEAD + GRAIN + MONO + `
uniform sampler2D uSrc; uniform int uW, uH; uniform float uA; uniform bool uFlip;
void main(){ ivec2 q = uFlip ? ivec2(int(gl_FragCoord.x), uH - 1 - int(gl_FragCoord.y)) : ivec2(gl_FragCoord.xy);
  vec3 v = texelFetch(uSrc, q, 0).rgb;
  if (uA != 0. && q.x > 0 && q.y > 0 && q.x < uW - 1 && q.y < uH - 1){
    vec3 n = (texelFetch(uSrc, q + ivec2(-1, 0), 0).rgb + texelFetch(uSrc, q + ivec2(1, 0), 0).rgb +
              texelFetch(uSrc, q + ivec2(0, -1), 0).rgb + texelFetch(uSrc, q + ivec2(0, 1), 0).rgb) / 4.;
    v = floor(clamp(v + uA * (v - n), 0., 255.) + 0.5);
  }
  // film.go addGrain8: the sharpened value back to linear, the deferred
  // density field times the retained gain, and encode again.
  if (uGrainPost && (uGrainN > 0 || uGrainFine > 0.)){
    vec3 lin = vec3(dec(v.r / 255.), dec(v.g / 255.), dec(v.b / 255.));
    lin = filmGrainApply(lin, filmGrainField(q.x, q.y, uint(q.y * uW + q.x)), uGrainGain);
    v = floor(vec3(enc(lin.r), enc(lin.g), enc(lin.b)) * 255. + 0.5);
  }
  if (uSGPost && (uSGN > 0 || uSGFine > 0.)){
    v = monoGrainApply8(v, monoGrainField(q.x, q.y, uint(q.y * uW + q.x)), uSGGain);
  }
  o = uFlip ? vec4(v / 255., 1.) : vec4(v, 255.); }`;
  // Pass 5 (optional, high-ISO DPM/Quattro): single-pixel impulse removal
  // mirroring render/impulse.go impulseClean8, then out to the canvas.
  const IMPULSE = HEAD + `
uniform sampler2D uSrc; uniform int uW, uH; uniform float uImpDev, uImpSpan;
float med8(float a[8]){
  for (int i = 1; i < 8; i++){
    float v = a[i]; int j = i;
    for (int k = 0; k < 7; k++){
      if (j <= 0 || a[j - 1] <= v) break;
      a[j] = a[j - 1]; j--;
    }
    a[j] = v;
  }
  return 0.5 * (a[3] + a[4]);
}
void main(){ ivec2 q = ivec2(int(gl_FragCoord.x), uH - 1 - int(gl_FragCoord.y));
  vec3 v = texelFetch(uSrc, q, 0).rgb;
  if (q.x > 0 && q.y > 0 && q.x < uW - 1 && q.y < uH - 1){
    const vec3 W = vec3(0.2126, 0.7152, 0.0722);
    float nb[8], rr[8], gg[8], bb[8];
    int idx = 0;
    float lo = 1e9, hi = -1e9;
    for (int dy = -1; dy <= 1; dy++){
      for (int dx = -1; dx <= 1; dx++){
        if (dx == 0 && dy == 0) continue;
        vec3 c = texelFetch(uSrc, q + ivec2(dx, dy), 0).rgb;
        float l = dot(c, W);
        nb[idx] = l; rr[idx] = c.r; gg[idx] = c.g; bb[idx] = c.b;
        lo = min(lo, l); hi = max(hi, l);
        idx++;
      }
    }
    if (hi - lo < uImpSpan && abs(dot(v, W) - med8(nb)) > uImpDev){
      v = vec3(floor(med8(rr) + 0.5), floor(med8(gg) + 0.5), floor(med8(bb) + 0.5));
    }
  }
  o = vec4(v / 255., 1.); }`;

  // Halation prepass (render/film.go haloLight + render/render.go boxBlur):
  // 3 separable box-blur passes of radius uR over R + 0.3·G, cached per Base+radius.
  const HALOBOX = HEAD + `
uniform sampler2D uSrc; uniform int uW, uH, uR; uniform ivec2 uDir; uniform bool uInit;
void main(){ ivec2 q = ivec2(gl_FragCoord.xy);
  int pos = uDir.x != 0 ? q.x : q.y;
  int lim = uDir.x != 0 ? uW : uH;
  int lo = max(0, pos - uR), hi = min(lim - 1, pos + uR);
  vec2 s = vec2(0.);
  for (int k = lo; k <= hi; k++){
    ivec2 p = uDir.x != 0 ? ivec2(k, q.y) : ivec2(q.x, k);
    vec3 c = texelFetch(uSrc, p, 0).rgb;
    if (uInit){
      float hl = max(0., dot(vec3(0.2126, 0.7152, 0.0722), c) - 0.65);
      s += vec2(c.r + 0.3 * c.g, hl);
    } else {
      s += c.rg;
    }
  }
  o = vec4(s / float(hi - lo + 1), 0., 1.); }`;

  // ChromaSmooth prepasses (render/chromasmooth.go): coarse relative chroma +
  // 13x13 bilateral filter on the coarse grid, cached per Base+cell.
  const CHROMACOARSE = HEAD + `
uniform sampler2D uSrc; uniform int uW, uH, uCell;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
float enc(float v){ v = clamp(v, 0., 1.); return v <= 0.0031308 ? 12.92 * v : 1.055 * pow(v, 1. / 2.4) - 0.055; }
void main(){
  ivec2 g = ivec2(gl_FragCoord.xy);
  int x0 = g.x * uCell, x1 = min(uW, x0 + uCell);
  int y0 = g.y * uCell, y1 = min(uH, y0 + uCell);
  vec3 sc = vec3(0.); float sy = 0., n = 0.;
  for (int y = y0; y < y1; y++){
    for (int x = x0; x < x1; x++){
      vec3 c = texelFetch(uSrc, ivec2(x, y), 0).rgb;
      float l = dot(LUMA, c);
      float d = max(l, 0.) + 0.02;
      sc += (c - l) / d;
      sy += l; n += 1.;
    }
  }
  o = vec4(sc / n, enc(sy / n)); }`;

  const CHROMABILAT = HEAD + `
uniform sampler2D uCoarse; uniform int uCW, uCH;
void main(){
  ivec2 g = ivec2(gl_FragCoord.xy);
  vec4 c0 = texelFetch(uCoarse, g, 0);
  vec3 sum = vec3(0.); float sw = 0.;
  for (int dy = -6; dy <= 6; dy++){
    int yy = g.y + dy;
    if (yy < 0 || yy >= uCH) continue;
    for (int dx = -6; dx <= 6; dx++){
      int xx = g.x + dx;
      if (xx < 0 || xx >= uCW) continue;
      vec4 ck = texelFetch(uCoarse, ivec2(xx, yy), 0);
      vec3 dc = ck.rgb - c0.rgb;
      float dl = ck.a - c0.a;
      float arg = float(dx*dx + dy*dy) / 18. + dot(dc, dc) / 0.02 + dl * dl / 0.02;
      if (arg >= 12.) continue;
      float w = exp(-arg);
      sw += w; sum += w * ck.rgb;
    }
  }
  o = vec4(sum / max(sw, 1e-6) - c0.rgb, 1.); }`;
  function compile(fs){
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const p = gl.createProgram();
    const vs = sh(gl.VERTEX_SHADER, VS), fsh = sh(gl.FRAGMENT_SHADER, fs);
    gl.attachShader(p, vs); gl.attachShader(p, fsh);
    gl.bindAttribLocation(p, 0, "p"); gl.linkProgram(p);
    gl.deleteShader(vs); gl.deleteShader(fsh);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++){ const name = gl.getActiveUniform(p, i).name.replace(/\[0\]$/, ""); u[name] = gl.getUniformLocation(p, name); }
    return {p, u};
  }
  let ctxBound = false;
  function init(cv, onLost, onRestored){
    canvas = cv;
    if (!ctxBound){
      ctxBound = true;
      cv.addEventListener("webglcontextlost", e => {
        e.preventDefault();
        gl = null; base = null; luts = null; film = null; filmLen = 0; curveTex = null; halo = null; chroma = null; fbs = []; cfCache.clear();
        if (onLost) onLost();
      });
      cv.addEventListener("webglcontextrestored", () => {
        if (onRestored) onRestored();
      });
    }
    gl = cv.getContext("webgl2", {antialias: false, depth: false, premultipliedAlpha: false, preserveDrawingBuffer: true});
    if (!gl) return false;
    if (!gl.getExtension("EXT_color_buffer_float")) return false;
    progs = {pix: compile(PIX), blurh: compile(BLURH), usm: compile(USM), out: compile(OUT), impulse: compile(IMPULSE), halobox: compile(HALOBOX), ccoarse: compile(CHROMACOARSE), cbilat: compile(CHROMABILAT)};
    quad = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    return true;
  }
  function tex(w, h, ifmt, fmt, type, data){
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, type, data);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    return t;
  }
  // loadBase fetches and uploads the Base of a render URL's query (key: when
  // it changes, the Base is fetched again).
  async function loadBase(query, key, want){
    if (base && base.key === key && (want === undefined || base.src === want)) return base;
    const resp = await fetch("/api/gpu/base?" + query), src = resp.headers.get("X-Base-Source") || "";
    if (!resp.ok) throw new Error("base " + resp.status);
    const buf = await resp.arrayBuffer();
    const dv = new DataView(buf), hl = dv.getUint32(0, true);
    const hdr = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hl)));
    let off = 4 + hl; off += off % 2;
    const w = hdr.w, h = hdr.h, n = w * h;
    const rgb = new Uint16Array(buf, off, n * 3), aux = new Uint16Array(n * 3), a = new Uint16Array(buf, off + n * 6, n * 3);
    for (let j = 0; j < n; j++){ aux[j * 3] = a[j]; aux[j * 3 + 1] = a[n + j]; aux[j * 3 + 2] = a[2 * n + j]; }
    const layerData = hdr.layers ? new Uint16Array(buf, off + n * 12, n * 3) : null;
    if (base){ gl.deleteTexture(base.rgb); gl.deleteTexture(base.aux); if (base.layers) gl.deleteTexture(base.layers); }
    base = {key, src, w, h, hdr,
      rgb: tex(w, h, gl.RGB16F, gl.RGB, gl.HALF_FLOAT, rgb),
      aux: tex(w, h, gl.RGB16F, gl.RGB, gl.HALF_FLOAT, aux),
      layers: layerData ? tex(w, h, gl.RGB16F, gl.RGB, gl.HALF_FLOAT, layerData) : null};
    for (const f of fbs){ gl.deleteTexture(f.tex); gl.deleteFramebuffer(f.fb); }
    if (halo){ gl.deleteTexture(halo.tex); gl.deleteFramebuffer(halo.fb); halo = null; }
    if (chroma){ gl.deleteTexture(chroma.ctex); gl.deleteFramebuffer(chroma.cfb); gl.deleteTexture(chroma.dtex); gl.deleteFramebuffer(chroma.dfb); chroma = null; }
    fbs = [0, 1, 2].map(() => { const t = tex(w, h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, null);
      const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("FBO incomplete");
      return {tex: t, fb}; });
    canvas.width = w; canvas.height = h;
    return base;
  }
  function uploadLuts(r){
    const rows = 17, W = N + 1, d = lutBuf;
    d.fill(0);
    const put = (row, a, from = 0) => {
      if (!a) return;
      const dst = row * W, end = Math.min(W, a.length - from);
      for (let i = 0; i < end; i++) d[dst + i] = a[from + i];
    };
    put(0, r.pre, 0); put(1, r.pre, W); put(2, r.post, 0); put(3, r.post, W);
    if (r.fillABCK) for (let k = 0; k < 4; k++) put(4 + k, r.fillABCK, k * W);
    if (r.fillLocal) put(8, r.fillLocal, 64);
    for (const [c, row] of [[r.wb, 9], [r.modeMap, 13]]){
      if (!c) continue;
      if (c.tone) put(row + 3, c.tone); else for (let k = 0; k < 3; k++) put(row + k, c.curves, k * W);
    }
    if (!luts){
      luts = tex(W, rows, gl.R32F, gl.RED, gl.FLOAT, d);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, luts);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, W, rows, gl.RED, gl.FLOAT, d);
    }
    if (r.filmTone){
      const fn = r.filmTone.length, fd = new Float32Array(r.filmTone);
      if (!film || filmLen !== fn){
        if (film) gl.deleteTexture(film);
        film = tex(fn, 1, gl.R32F, gl.RED, gl.FLOAT, fd);
        filmLen = fn;
      } else {
        gl.bindTexture(gl.TEXTURE_2D, film);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, fn, 1, gl.RED, gl.FLOAT, fd);
      }
    }
    if (r.curveLut && r.curveLut.length === 1024){
      curveBuf.set(r.curveLut);
      if (!curveTex){
        curveTex = tex(256, 4, gl.R32F, gl.RED, gl.FLOAT, curveBuf);
      } else {
        gl.bindTexture(gl.TEXTURE_2D, curveTex);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 4, gl.RED, gl.FLOAT, curveBuf);
      }
    }
  }
  const rows3 = m => m ? [m.slice(0, 3), m.slice(3, 6), m.slice(6, 9)].flat() : [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const K7 = (() => { const k = []; let s = 0; for (let i = -3; i <= 3; i++){ k.push(Math.exp(-i * i / 2)); s += Math.exp(-i * i / 2); } return k.map(v => v / s); })();
  // colorFilmTables fetches (once) and uploads a colour film's tables.
  async function colorFilmTables(key){
    if (cfCache.has(key)){
      const hit = cfCache.get(key);
      cfCache.delete(key);
      cfCache.set(key, hit);
      return hit;
    }
    const resp = await fetch("/api/gpu/colorfilm?key=" + encodeURIComponent(key));
    if (!resp.ok) throw new Error("colour film table: HTTP " + resp.status);
    const buf = await resp.arrayBuffer();
    const dv = new DataView(buf), hl = dv.getUint32(0, true);
    const hdr = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hl)));
    let off = 4 + hl; off += (4 - off % 4) % 4;
    const n = hdr.n, lut = new Float32Array(buf, off, n * n * n * 3), cv = new Float32Array(buf, off + n * n * n * 12, 3 * hdr.curveN);
    // RGB float: filtered linearly where the extension allows (exact), else half floats.
    const lin32 = !!gl.getExtension("OES_texture_float_linear");
    const t3 = gl.createTexture(); gl.bindTexture(gl.TEXTURE_3D, t3);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (lin32) gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB32F, n, n, n, 0, gl.RGB, gl.FLOAT, lut);
    else gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, n, n, n, 0, gl.RGB, gl.FLOAT, lut);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, k, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, k, gl.CLAMP_TO_EDGE);
    const t = {lut: t3, curve: tex(hdr.curveN, 3, gl.R32F, gl.RED, gl.FLOAT, cv), hdr};
    cfCache.set(key, t);
    while (cfCache.size > CF_CACHE_MAX){
      const [oldKey, oldVal] = cfCache.entries().next().value;
      cfCache.delete(oldKey);
      gl.deleteTexture(oldVal.lut);
      gl.deleteTexture(oldVal.curve);
    }
    return t;
  }
  function pass(prog, target){
    gl.useProgram(prog.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
    gl.viewport(0, 0, base.w, base.h);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  function bind(prog, name, unit, t){ gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(prog.u[name], unit); }
  function ensureHalo(rad){
    if (halo && halo.key === base.key && halo.src === base.src && halo.r === rad) return halo.tex;
    if (!halo || halo.key !== base.key || halo.src !== base.src){
      if (halo){ gl.deleteTexture(halo.tex); gl.deleteFramebuffer(halo.fb); }
      const t = tex(base.w, base.h, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, null);
      const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      halo = {key: base.key, src: base.src, r: rad, tex: t, fb};
    } else {
      halo.r = rad;
    }
    const B = progs.halobox; gl.useProgram(B.p);
    gl.uniform1i(B.u.uW, base.w); gl.uniform1i(B.u.uH, base.h); gl.uniform1i(B.u.uR, rad);
    for (let k = 0; k < 3; k++){
      bind(B, "uSrc", 0, k === 0 ? base.rgb : halo.tex);
      gl.uniform2i(B.u.uDir, 1, 0); gl.uniform1i(B.u.uInit, k === 0 ? 1 : 0);
      pass(B, fbs[0]);
      bind(B, "uSrc", 0, fbs[0].tex);
      gl.uniform2i(B.u.uDir, 0, 1); gl.uniform1i(B.u.uInit, 0);
      pass(B, halo);
    }
    return halo.tex;
  }
  function ensureChroma(cell){
    if (chroma && chroma.key === base.key && chroma.src === base.src && chroma.cell === cell) return chroma;
    const cw = Math.ceil(base.w / cell), ch = Math.ceil(base.h / cell);
    if (!chroma || chroma.cw !== cw || chroma.ch !== ch){
      if (chroma){ gl.deleteTexture(chroma.ctex); gl.deleteFramebuffer(chroma.cfb); gl.deleteTexture(chroma.dtex); gl.deleteFramebuffer(chroma.dfb); }
      const mk = () => {
        const t = tex(cw, ch, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, null);
        const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
        return {t, fb};
      };
      const a = mk(), b = mk();
      chroma = {key: base.key, src: base.src, cell, cw, ch, ctex: a.t, cfb: a.fb, dtex: b.t, dfb: b.fb};
    } else {
      chroma.key = base.key; chroma.src = base.src; chroma.cell = cell;
    }
    const C = progs.ccoarse; gl.useProgram(C.p);
    bind(C, "uSrc", 0, base.rgb);
    gl.uniform1i(C.u.uW, base.w); gl.uniform1i(C.u.uH, base.h); gl.uniform1i(C.u.uCell, cell);
    gl.bindFramebuffer(gl.FRAMEBUFFER, chroma.cfb); gl.viewport(0, 0, cw, ch); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const B = progs.cbilat; gl.useProgram(B.p);
    bind(B, "uCoarse", 0, chroma.ctex);
    gl.uniform1i(B.u.uCW, cw); gl.uniform1i(B.u.uCH, ch);
    gl.bindFramebuffer(gl.FRAMEBUFFER, chroma.dfb); gl.viewport(0, 0, cw, ch); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return chroma;
  }
  // draw renders the Base with recipe r onto the canvas.
  async function prepare(r){ if (r.colorFilm) await colorFilmTables(r.colorFilm.key); }
  function draw(r){
    if (!base) return false;
    uploadLuts(r);
    const haloTex = ((r.haloK > 0 || r.bloomK > 0) && r.haloRadius > 0) ? ensureHalo(r.haloRadius) : null;
    const chObj = (r.chromaK > 0 && r.chromaCell > 0) ? ensureChroma(r.chromaCell) : null;
    const P = progs.pix, u = P.u; gl.useProgram(P.p);
    bind(P, "uRGB", 0, base.rgb); bind(P, "uAux", 1, base.aux); bind(P, "uLut", 2, luts); bind(P, "uFilm", 3, film || luts);
    bind(P, "uHalo", 7, haloTex || luts);
    bind(P, "uCurveTex", 8, (r.curveLut && curveTex) ? curveTex : luts);
    bind(P, "uChromaDC", 9, chObj ? chObj.dtex : luts);
    gl.uniform1f(u.uChromaK, chObj ? r.chromaK : 0);
    gl.uniform1i(u.uChromaCell, chObj ? r.chromaCell : 1);
    gl.uniform2i(u.uChromaSize, chObj ? chObj.cw : 1, chObj ? chObj.ch : 1);
    gl.uniform1i(u.uCurveOn, (r.curveLut && curveTex) ? 1 : 0);
    gl.uniform1i(u.uHSLOn, r.hsl ? 1 : 0);
    if (r.hsl){
      gl.uniform1fv(u.uHSLH, r.hsl.h);
      gl.uniform1fv(u.uHSLS, r.hsl.s);
      gl.uniform1fv(u.uHSLL, r.hsl.l);
    }
    gl.uniform1f(u.uHaloK, haloTex ? (r.haloK || 0) : 0);
    gl.uniform1f(u.uBloomK, haloTex ? (r.bloomK || 0) : 0);
    gl.uniform1i(u.uWBUser, r.wbGain ? 1 : 0);
    gl.uniform3fv(u.uWBGain, r.wbGain || [1, 1, 1]);
    gl.uniform1i(u.uSplitOn, r.split ? 1 : 0);
    gl.uniform3fv(u.uSplitS, r.split ? r.split.sRGB : [0, 0, 0]);
    gl.uniform3fv(u.uSplitH, r.split ? r.split.hRGB : [0, 0, 0]);
    gl.uniform1f(u.uSplitSSat, r.split ? r.split.sSat : 0);
    gl.uniform1f(u.uSplitHSat, r.split ? r.split.hSat : 0);
    gl.uniform1f(u.uSplitMid, r.split ? r.split.mid : 0.5);
    gl.uniform1f(u.uVigAmt, r.vigAmt || 0);
    gl.uniform1f(u.uVigMid, r.vigMid || 0.5);
    gl.uniform1i(u.uW, base.w); gl.uniform1i(u.uH, base.h);
    gl.uniform1i(u.uUndo, r.undo ? 1 : 0); gl.uniform1i(u.uUndoGamma, r.undoGamma ? 1 : 0);
    gl.uniform3fv(u.uUndoM, rows3(r.undo));
    gl.uniform1i(u.uLayerMode, r.layer ? 1 : r.layerMono ? 2 : 0);
    gl.uniform3fv(u.uLayerM, rows3(r.layer)); gl.uniform3fv(u.uLayerMono, r.layerMono || [0, 0, 0]);
    gl.uniform1i(u.uMeasured, r.measured ? 1 : 0); gl.uniform1i(u.uMono, r.mono ? 1 : 0);
    gl.uniform3fv(u.uGain, r.gain); gl.uniform1f(u.uMaskScale, r.maskScale); gl.uniform1f(u.uFill, r.fill);
    gl.uniform1f(u.uHL, r.hl); gl.uniform1f(u.uBlk, r.blk); gl.uniform1f(u.uCT, r.ct); gl.uniform1f(u.uSatF, r.satF); gl.uniform1i(u.uMode, r.mode);
    gl.uniform1i(u.uFilmTone, r.filmTone ? 1 : 0); gl.uniform1f(u.uFilmScale, r.filmToneScale || 0);
    for (const [c, on, taste, m, sat] of [[r.wb, "uWB", "uWBTaste", "uWBM", "uWBSat"], [r.modeMap, "uMM", "uMMTaste", "uMMM", "uMMSat"]]){
      gl.uniform1i(u[on], c ? 1 : 0); gl.uniform1i(u[taste], c && c.tone ? 1 : 0);
      gl.uniform3fv(u[m], rows3(c && c.matrix)); gl.uniform1f(u[sat], c ? c.sat : 0);
    }
    gl.uniform3fv(u.uTint, r.tint); gl.uniform1f(u.uSatMeasure, r.satMeasure);
    gl.uniform1i(u.uFillABCK, r.fillABCK ? 1 : 0); gl.uniform1i(u.uFillLocal, r.fillLocal ? 1 : 0);
    localBuf.fill(0);
    if (r.fillLocal) for (let i = 0; i < 64 && i < r.fillLocal.length; i++) localBuf[i] = r.fillLocal[i];
    gl.uniform1fv(u.uLocal, localBuf);
    goctBuf.fill(0);
    const goct = goctBuf;
    (r.grainOct || []).slice(0, 9).forEach((o, i) => { goct[i * 2] = o.cell; goct[i * 2 + 1] = o.amp; });
    // Both the first pass (1:1 and unsharpened) and the output pass (the
    // deferred reduced-view grain) read the same grain recipe.
    const setGrain = (gu) => {
      gl.uniform1i(gu.uGrainMono, r.grainMono ? 1 : 0);
      gl.uniform1i(gu.uGrainN, r.grainOct ? r.grainOct.length : 0);
      gl.uniform2fv(gu.uGrainOct, goct);
      gl.uniform1f(gu.uGrainRho, r.grainRho || 0); gl.uniform1f(gu.uGrainFine, r.grainFine || 0);
      gl.uniform1ui(gu.uGrainSeed, (r.grainSeed || 0) >>> 0);
      gl.uniform1i(gu.uGrainPost, r.grainPost ? 1 : 0);
      gl.uniform1f(gu.uGrainGain, r.grainGain || 1);
    };
    setGrain(u);
    // SPP's Monochrome grain (render/monograin.go), shared by the two passes:
    // a reduced view's grain is laid on in the output pass (task 81).
    const setSG = (gu) => {
      const sg = r.sGrain;
      gl.uniform1i(gu.uSGN, sg && sg.oct ? sg.oct.length : 0);
      const sgoct = new Float32Array(4);
      (sg && sg.oct ? sg.oct : []).slice(0, 2).forEach((o, i) => { sgoct[i * 2] = o.cell; sgoct[i * 2 + 1] = o.amp; });
      gl.uniform2fv(gu.uSGOct, sgoct);
      gl.uniform1f(gu.uSGSigma, sg ? sg.sigma || 0 : 0);
      gl.uniform1f(gu.uSGMean, sg ? sg.mean || 0 : 0);
      gl.uniform1f(gu.uSGQ, sg ? sg.q || 0 : 0);
      gl.uniform1f(gu.uSGFine, sg ? sg.fine || 0 : 0);
      gl.uniform1ui(gu.uSGSeed, sg ? (sg.seed || 0) >>> 0 : 0);
      gl.uniform1i(gu.uSGPost, sg && sg.post ? 1 : 0);
      // uSGGain is only read by the output pass's monoGrainApply8, so the
      // first pass may have optimised it out.
      if (gu.uSGGain) gl.uniform1f(gu.uSGGain, sg && sg.gain ? sg.gain : 1);
      gl.uniform3fv(gu.uMonoTone, r.monoTone || [0, 0, 0]);
    };
    setSG(u);
    // SPP's Monochrome tab.
    gl.uniform1i(u.uMonoNew, r.monoNew ? 1 : 0);
    gl.uniform1f(u.uMonoGamma, r.monoGamma || 1);
    gl.uniform1f(u.uMonoShadeR, r.monoShadeR || 0);
    gl.uniform1f(u.uMonoShadeA, r.monoShadeA || 0);
    // Task 54: the per-layer mono tone texture and its recipe terms. A base
    // without the block (an older fetch) falls back to the RGB path.
    const mLay = !!(r.monoLayers && base.layers);
    gl.uniform1i(u.uMonoLayers, mLay ? 1 : 0);
    // Unit 4 is uCFLut (a 3D texture); sharing it fails every draw with
    // "two textures of different types use the same sampler location".
    bind(P, "uLayerTex", 6, base.layers || luts);
    gl.uniform3fv(u.uMonoW, r.monoW || r.layerMono || [0, 0, 0]);
    gl.uniform3fv(u.uMonoG, rows3(r.monoG));
    gl.uniform3fv(u.uMonoA, r.monoA || [1, 1, 1]);
    gl.uniform3fv(u.uMonoF, r.monoF || [0, 0, 0]);
    gl.uniform1f(u.uMonoB, r.monoB || 0);
    gl.uniform1f(u.uScale, base.hdr.scale || 1);
    gl.uniform2f(u.uOrigin, base.hdr.ox || 0, base.hdr.oy || 0);
    gl.uniform2f(u.uFull, base.hdr.fw || base.w, base.hdr.fh || base.h);
    gl.uniform1f(u.uNDGain, r.ndGain || 1);
    gl.uniform1i(u.uGND, r.gnd ? 1 : 0);
    const gnd = r.gnd || {stops: 0, cos: 1, sin: 0, centre: 0, soft: 0.5};
    gl.uniform1f(u.uGNDStops, gnd.stops); gl.uniform1f(u.uGNDCos, gnd.cos); gl.uniform1f(u.uGNDSin, gnd.sin);
    gl.uniform1f(u.uGNDCentre, gnd.centre); gl.uniform1f(u.uGNDSoft, gnd.soft);
    const cf = r.colorFilm && cfCache.get(r.colorFilm.key);
    gl.uniform1i(u.uCF, cf ? 1 : 0);
    if (cf){
      const rp = r.colorFilm.rp;
      gl.uniform3fv(u.uCFInv, rows3(r.colorFilm.inv)); gl.uniform3fv(u.uCFA, rp.slice(0, 9)); gl.uniform3fv(u.uCFB, rp.slice(9, 18));
      gl.uniform1f(u.uCFH, r.colorFilm.hWhite); gl.uniform1f(u.uCFExp, r.colorFilm.exp);
      gl.uniform1f(u.uCFBlack, r.colorFilm.black || 0);
      gl.uniform1i(u.uCFIR, r.colorFilm.ir ? 1 : 0);
      gl.uniform1f(u.uCFDmax, cf.hdr.dmax); gl.uniform1f(u.uCFN, cf.hdr.n); gl.uniform1f(u.uCFLgMin, cf.hdr.lgMin); gl.uniform1f(u.uCFLgMax, cf.hdr.lgMax); gl.uniform1f(u.uCFCurveN, cf.hdr.curveN);
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_3D, cf.lut); gl.uniform1i(u.uCFLut, 4);
      bind(P, "uCFCurve", 5, cf.curve);
    } else {
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_3D, null); gl.uniform1i(u.uCFLut, 4);
      bind(P, "uCFCurve", 5, luts);
    }
    pass(P, fbs[0]);
    let cur = fbs[0];
    if (r.sppSharpen){
      const H = progs.blurh; gl.useProgram(H.p); bind(H, "uSrc", 0, cur.tex); gl.uniform1i(H.u.uW, base.w); gl.uniform1fv(H.u.uK, r.sppKernel || K7); pass(H, fbs[1]);
      const U = progs.usm; gl.useProgram(U.p); bind(U, "uSrc", 0, cur.tex); bind(U, "uBlur", 1, fbs[1].tex);
      gl.uniform1i(U.u.uH, base.h); gl.uniform1fv(U.u.uK, r.sppKernel || K7); gl.uniform1f(U.u.uA, r.sppSharpen); gl.uniform1f(U.u.uThr, r.sppThr || 0); pass(U, fbs[2]);
      cur = fbs[2];
    }
    const wantImp = !!(r.impulseDev > 0 && r.impulseSpan > 0);
    const O = progs.out; gl.useProgram(O.p); bind(O, "uSrc", 0, cur.tex);
    gl.uniform1i(O.u.uW, base.w); gl.uniform1i(O.u.uH, base.h); gl.uniform1f(O.u.uA, r.sharpen || 0);
    gl.uniform1i(O.u.uFlip, wantImp ? 0 : 1);
    setGrain(O.u);
    setSG(O.u);
    if (wantImp){
      const impDst = (cur === fbs[0]) ? fbs[1] : fbs[0];
      pass(O, impDst);
      const I = progs.impulse; gl.useProgram(I.p); bind(I, "uSrc", 0, impDst.tex);
      gl.uniform1i(I.u.uW, base.w); gl.uniform1i(I.u.uH, base.h);
      gl.uniform1f(I.u.uImpDev, r.impulseDev); gl.uniform1f(I.u.uImpSpan, r.impulseSpan);
      pass(I, null);
    } else {
      pass(O, null);
    }
    return true;
  }
  // pixels reads the canvas back (RGBA, row 0 = top) — for the tests.
  function pixels(){
    const d = new Uint8Array(base.w * base.h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(0, 0, base.w, base.h, gl.RGBA, gl.UNSIGNED_BYTE, d);
    const out = new Uint8Array(d.length), row = base.w * 4;
    for (let y = 0; y < base.h; y++) out.set(d.subarray((base.h - 1 - y) * row, (base.h - y) * row), y * row);
    return out;
  }
  return {init, loadBase, prepare, draw, pixels, get base(){ return base; }};
})();
