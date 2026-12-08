/**
 * Controlled-output probes for deterministic readback manipulation.
 *
 * Random-per-read canvas/audio noise is already covered by the stability
 * detectors. These probes cover the harder case: deterministic anti-fingerprint
 * noise that replays byte-identically across sessions. They use inputs whose
 * correct output is exact and implementation-independent - a solid color fill,
 * digital silence, and integer-positioned fixed elements.
 */
import {
  finding,
  inconclusive,
  notApplicable,
  pass,
  type DetectionResult,
} from './detector-types';
import { isBravePrivacyBrowser } from './privacy-browser';
import { REALM_PROBE_TIMEOUT_MS } from './probe-budgets';

export interface SolidColorExpectation {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface SolidPixelAnalysis {
  totalPixels: number;
  comparedPixels: number;
  lengthMismatch: boolean;
  mismatchingPixels: number;
  mismatchingColorChannels: number;
  alphaMismatches: number;
  maxColorDelta: number;
  nonUnitColorDeltas: number;
  sparseUnitNoise: boolean;
  unitNoiseSignature: boolean;
  anyMismatch: boolean;
}

const SOLID_PROBE_COLOR: SolidColorExpectation = { r: 128, g: 64, b: 192, a: 255 };

/**
 * Compare raw RGBA pixels with a known solid-color expectation.
 *
 * The sparse-unit signature is intentionally narrow: isolated pixel positions,
 * color-channel deltas of exactly one, and an untouched alpha channel. That is
 * characteristic of LSB readback noise while avoiding color-management or
 * rasterization differences that would affect broad regions or whole values.
 */
export function analyzeSolidColorPixels(
  data: ArrayLike<number>,
  totalPixels: number,
  expected: SolidColorExpectation = SOLID_PROBE_COLOR
): SolidPixelAnalysis {
  const expectedLength = totalPixels * 4;
  const comparedPixels = Math.max(0, Math.min(totalPixels, Math.floor(data.length / 4)));
  const expectedChannels = [expected.r, expected.g, expected.b, expected.a];

  let mismatchingPixels = 0;
  let mismatchingColorChannels = 0;
  let alphaMismatches = 0;
  let maxColorDelta = 0;
  let nonUnitColorDeltas = 0;

  for (let pixel = 0; pixel < comparedPixels; pixel++) {
    let pixelMismatch = false;
    for (let channel = 0; channel < 3; channel++) {
      const actual = data[pixel * 4 + channel];
      const delta = Math.abs(actual - expectedChannels[channel]);
      if (delta !== 0) {
        pixelMismatch = true;
        mismatchingColorChannels++;
        maxColorDelta = Math.max(maxColorDelta, delta);
        if (delta !== 1) nonUnitColorDeltas++;
      }
    }
    if (data[pixel * 4 + 3] !== expectedChannels[3]) {
      pixelMismatch = true;
      alphaMismatches++;
    }
    if (pixelMismatch) mismatchingPixels++;
  }

  const lengthMismatch = data.length !== expectedLength;
  const sparsePixelBudget = Math.max(12, Math.floor(totalPixels * 0.01));
  const sparseUnitNoise =
    !lengthMismatch &&
    mismatchingPixels > 0 &&
    mismatchingPixels <= sparsePixelBudget &&
    mismatchingColorChannels > 0 &&
    alphaMismatches === 0 &&
    nonUnitColorDeltas === 0 &&
    maxColorDelta === 1;

  return {
    totalPixels,
    comparedPixels,
    lengthMismatch,
    mismatchingPixels,
    mismatchingColorChannels,
    alphaMismatches,
    maxColorDelta,
    nonUnitColorDeltas,
    sparseUnitNoise,
    unitNoiseSignature:
      !lengthMismatch &&
      mismatchingPixels > 0 &&
      mismatchingColorChannels > 0 &&
      alphaMismatches === 0 &&
      nonUnitColorDeltas === 0 &&
      maxColorDelta === 1,
    anyMismatch: mismatchingPixels > 0 || alphaMismatches > 0 || lengthMismatch,
  };
}

function probeCanvas2DSolidFill(width = 64, height = 64): SolidPixelAnalysis | null {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = `rgb(${SOLID_PROBE_COLOR.r},${SOLID_PROBE_COLOR.g},${SOLID_PROBE_COLOR.b})`;
  ctx.fillRect(0, 0, width, height);
  const image = ctx.getImageData(0, 0, width, height);
  return analyzeSolidColorPixels(image.data, width * height, SOLID_PROBE_COLOR);
}

function probeWebGLSolidFill(width = 16, height = 16): SolidPixelAnalysis | null {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const gl = (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
  if (!gl) return null;

  gl.clearColor(
    SOLID_PROBE_COLOR.r / 255,
    SOLID_PROBE_COLOR.g / 255,
    SOLID_PROBE_COLOR.b / 255,
    1
  );
  gl.clear(gl.COLOR_BUFFER_BIT);
  const pixels = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  return analyzeSolidColorPixels(pixels, width * height, SOLID_PROBE_COLOR);
}

function solidPixelResult(
  analysis: SolidPixelAnalysis,
  artifactId: string,
  surface: 'canvas-2d' | 'webgl-readpixels'
): DetectionResult {
  const evidence = {
    surface,
    totalPixels: analysis.totalPixels,
    comparedPixels: analysis.comparedPixels,
    lengthMismatch: analysis.lengthMismatch,
    mismatchingPixels: analysis.mismatchingPixels,
    mismatchingColorChannels: analysis.mismatchingColorChannels,
    alphaMismatches: analysis.alphaMismatches,
    maxColorDelta: analysis.maxColorDelta,
    nonUnitColorDeltas: analysis.nonUnitColorDeltas,
  };

  if (analysis.unitNoiseSignature && isBravePrivacyBrowser()) {
    return notApplicable(
      'fingerprint',
      artifactId,
      'main',
      'brave-farbling-signature',
      `${surface} unit-delta readback noise matches Brave's documented anti-fingerprinting protection and is not discriminative for automation`
    );
  }

  if (analysis.sparseUnitNoise) {
    const result = finding(
      'medium',
      'fingerprint',
      artifactId,
      'main',
      'sparse-unit-readback-noise',
      `${surface} solid-fill readback contains sparse single-bit color deviations`,
      evidence
    );
    result.evidenceFamily = 'canvas-output-manipulation';
    return result;
  }

  if (analysis.anyMismatch) {
    const result = finding(
      'weak',
      'fingerprint',
      artifactId,
      'main',
      'solid-fill-readback-mismatch',
      `${surface} solid-fill readback differs from the exact expected color`,
      evidence
    );
    result.evidenceFamily = 'canvas-output-manipulation';
    return result;
  }

  return pass(
    'fingerprint',
    artifactId,
    'main',
    'solid-fill-exact',
    `${surface} solid-fill readback is exactly the expected color`
  );
}

/** Check exact solid-fill readbacks through Canvas 2D and WebGL. */
export function checkCanvasSolidFillNoise(): DetectionResult[] {
  const results: DetectionResult[] = [];

  try {
    const canvas2d = probeCanvas2DSolidFill();
    results.push(
      canvas2d
        ? solidPixelResult(canvas2d, 'canvas:solid-fill-readback-noise', 'canvas-2d')
        : notApplicable(
            'fingerprint',
            'canvas:solid-fill-readback-noise',
            'main',
            'canvas-2d-missing',
            'Canvas 2D is not available for the solid-fill readback probe'
          )
    );
  } catch (e) {
    results.push(
      inconclusive(
        'fingerprint',
        'canvas:solid-fill-readback-noise',
        'main',
        'canvas-2d-probe-error',
        `Canvas 2D solid-fill probe failed: ${(e as Error).message}`
      )
    );
  }

  try {
    const webgl = probeWebGLSolidFill();
    results.push(
      webgl
        ? solidPixelResult(webgl, 'webgl:solid-fill-readback-noise', 'webgl-readpixels')
        : notApplicable(
            'fingerprint',
            'webgl:solid-fill-readback-noise',
            'main',
            'webgl-missing',
            'WebGL is not available for the solid-fill readPixels probe'
          )
    );
  } catch (e) {
    results.push(
      inconclusive(
        'fingerprint',
        'webgl:solid-fill-readback-noise',
        'main',
        'webgl-probe-error',
        `WebGL solid-fill probe failed: ${(e as Error).message}`
      )
    );
  }

  return results;
}

export interface SilenceAnalysis {
  sampleCount: number;
  nonZeroSamples: number;
  nanSamples: number;
  maxAbs: number;
  sumAbs: number;
  broadbandNoise: boolean;
}

/** Analyze samples from a render whose input is digital silence. */
export function analyzeDigitalSilenceSamples(samples: ArrayLike<number>): SilenceAnalysis {
  let nonZeroSamples = 0;
  let nanSamples = 0;
  let maxAbs = 0;
  let sumAbs = 0;

  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i];
    if (Number.isNaN(sample)) {
      nanSamples++;
      nonZeroSamples++;
      continue;
    }
    if (sample !== 0) {
      nonZeroSamples++;
      const abs = Math.abs(sample);
      maxAbs = Math.max(maxAbs, abs);
      sumAbs += abs;
    }
  }

  return {
    sampleCount: samples.length,
    nonZeroSamples,
    nanSamples,
    maxAbs,
    sumAbs,
    broadbandNoise: samples.length > 0 && nonZeroSamples / samples.length >= 0.8,
  };
}

function renderDigitalSilenceProbe(OfflineContextCtor: typeof OfflineAudioContext): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('timeout'));
      }
    }, 2000);

    try {
      const sampleRate = 44100;
      const sampleCount = 256;
      const ctx = new OfflineContextCtor(1, sampleCount, sampleRate);
      const silence = ctx.createBuffer(1, sampleCount, sampleRate);
      const source = ctx.createBufferSource();
      source.buffer = silence;
      source.connect(ctx.destination);
      source.start(0);

      const finish = (buffer: AudioBuffer) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          resolve(buffer.getChannelData(0));
        } catch (err) {
          reject(err);
        }
      };
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      };

      ctx.oncomplete = function (event: OfflineAudioCompletionEvent) {
        finish(event.renderedBuffer);
      };

      const rendering = ctx.startRendering();
      if (rendering && typeof rendering.then === 'function') {
        rendering.then(finish, fail);
      }
    } catch (err) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    }
  });
}

/**
 * Render digital silence. Correct output is exactly zero on every sample;
 * broadband non-zero output is evidence of audio readback noise injection.
 */
export async function checkAudioSilenceNoise(): Promise<DetectionResult> {
  const artifactId = 'audio:silence-noise';
  const OAC = window.OfflineAudioContext ||
    ((window as unknown) as Record<string, unknown>).webkitOfflineAudioContext as typeof OfflineAudioContext | undefined;

  if (!OAC) {
    return notApplicable(
      'fingerprint',
      artifactId,
      'main',
      'offline-audio-missing',
      'OfflineAudioContext is not available for the digital-silence probe'
    );
  }

  try {
    const samples = await renderDigitalSilenceProbe(OAC);
    const analysis = analyzeDigitalSilenceSamples(samples);
    const evidence = {
      sampleCount: analysis.sampleCount,
      nonZeroSamples: analysis.nonZeroSamples,
      nanSamples: analysis.nanSamples,
      maxAbs: analysis.maxAbs,
      sumAbs: analysis.sumAbs,
      broadbandNoise: analysis.broadbandNoise,
    };

    if (analysis.nonZeroSamples > 0) {
      const result = finding(
        analysis.broadbandNoise ? 'medium' : 'weak',
        'fingerprint',
        artifactId,
        'main',
        analysis.broadbandNoise ? 'broadband-noise-in-digital-silence' : 'nonzero-digital-silence',
        'Digitally silent offline audio rendered non-zero samples',
        evidence
      );
      result.evidenceFamily = 'audio-output-manipulation';
      return result;
    }

    return pass(
      'fingerprint',
      artifactId,
      'main',
      'digital-silence-exact',
      'Digitally silent offline audio renders exactly zero samples'
    );
  } catch (e) {
    return inconclusive(
      'fingerprint',
      artifactId,
      'main',
      'audio-silence-probe-error',
      `Digital-silence audio probe failed: ${(e as Error).message}`
    );
  }
}

export interface GeometryProbeMeasurement {
  left: number;
  top: number;
}

export interface GeometryShiftAnalysis {
  xUnits: Array<number | null>;
  yUnits: Array<number | null>;
  uniformShiftX: boolean;
  uniformShiftY: boolean;
  shiftXUnits: number;
  shiftYUnits: number;
  suspicious: boolean;
}

function canonicalSixtyFourthUnits(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  const fraction = ((value % 1) + 1) % 1;
  const units = Math.round(fraction * 64);
  const error = Math.abs(fraction * 64 - units);
  // Accept floating-point roundoff only; the value must land on Chromium's
  // layout subpixel grid. 0.02/64 px is far below the minimum 1/64px shift.
  if (error > 0.02) return null;
  if (units === 0 || units === 64) return 0;
  return units > 32 ? units - 64 : units;
}

/**
 * Analyze fixed-position integer coordinates for a uniform nonzero subpixel
 * shift. Browser zoom and platform compositing can occasionally expose fractional
 * geometry, so one-axis evidence is weak. A constant signed 1-4/64px shift
 * shared across independent positions and both axes is a stronger
 * manipulation signature.
 */
export function analyzeUniformSubpixelGeometryShift(
  measurements: GeometryProbeMeasurement[]
): GeometryShiftAnalysis {
  const xUnits = measurements.map(m => canonicalSixtyFourthUnits(m.left));
  const yUnits = measurements.map(m => canonicalSixtyFourthUnits(m.top));

  const uniformNonzeroSmallShift = (units: Array<number | null>): number => {
    if (units.length < 3 || units.some(u => u === null)) return 0;
    const first = units[0];
    if (first === 0 || first === null || Math.abs(first) > 4) return 0;
    return units.every(u => u === first) ? first : 0;
  };

  const shiftXUnits = uniformNonzeroSmallShift(xUnits);
  const shiftYUnits = uniformNonzeroSmallShift(yUnits);

  return {
    xUnits,
    yUnits,
    uniformShiftX: shiftXUnits !== 0,
    uniformShiftY: shiftYUnits !== 0,
    shiftXUnits,
    shiftYUnits,
    suspicious: shiftXUnits !== 0 || shiftYUnits !== 0,
  };
}

function probeIntegerFixedGeometry(): GeometryProbeMeasurement[] {
  const parent = document.createElement('div');
  parent.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;width:1px;height:1px;overflow:hidden;';
  document.body.appendChild(parent);

  try {
    const measurements: GeometryProbeMeasurement[] = [];
    const positions: Array<[number, number]> = [
      [0, 0],
      [17, 19],
      [128, 117],
      [301, 211],
    ];

    for (const [x, y] of positions) {
      const element = document.createElement('div');
      element.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:10px;height:10px;margin:0;padding:0;border:0;`;
      parent.appendChild(element);
      const rect = element.getBoundingClientRect();
      measurements.push({ left: rect.left, top: rect.top });
      element.remove();
    }

    return measurements;
  } finally {
    parent.remove();
  }
}

/** Detect deterministic uniform subpixel shifts in DOM geometry readbacks. */
export function checkGeometryReadbackNoise(): DetectionResult {
  const artifactId = 'geometry:uniform-subpixel-shift';
  if (!document.body) {
    return notApplicable(
      'fingerprint',
      artifactId,
      'main',
      'document-body-missing',
      'Document body is not available for the geometry readback probe'
    );
  }

  try {
    const measurements = probeIntegerFixedGeometry();
    const analysis = analyzeUniformSubpixelGeometryShift(measurements);

    if (analysis.suspicious) {
      const result = finding(
        analysis.uniformShiftX && analysis.uniformShiftY ? 'medium' : 'weak',
        'fingerprint',
        artifactId,
        'main',
        'uniform-subpixel-geometry-shift',
        'Integer-positioned fixed elements share a uniform nonzero subpixel geometry offset',
        {
          shiftXUnits: analysis.shiftXUnits,
          shiftYUnits: analysis.shiftYUnits,
          shiftXPx: analysis.shiftXUnits / 64,
          shiftYPx: analysis.shiftYUnits / 64,
          xUnits: analysis.xUnits,
          yUnits: analysis.yUnits,
        }
      );
      result.evidenceFamily = 'geometry-output-manipulation';
      return result;
    }

    return pass(
      'fingerprint',
      artifactId,
      'main',
      'integer-geometry-exact',
      'Integer-positioned fixed elements do not share a nonzero subpixel offset'
    );
  } catch (e) {
    return inconclusive(
      'fingerprint',
      artifactId,
      'main',
      'geometry-probe-error',
      `Geometry readback probe failed: ${(e as Error).message}`
    );
  }
}

/* --------------------------------------------------------------------------
 * Constant-DC audio exactness
 *
 * The digital-silence probe covers noise applied to exact zeros. Content-aware
 * noise redesigns preserve silence but continue to noise non-zero content, so
 * the natural extension is a nonzero input whose correct output is equally
 * exact: a constant DC buffer rendered through a unity path. Every output
 * sample must be bit-identical to the input constant because the render is
 * pure digital arithmetic with no hardware or analog variance.
 * ------------------------------------------------------------------------ */

export interface ConstantDCAnalysis {
  sampleCount: number;
  constantValue: number;
  deviatingSamples: number;
  maxDeviation: number;
  sumDeviation: number;
  broadbandDeviation: boolean;
}

/** Analyze samples from a render whose input is a constant nonzero DC level. */
export function analyzeConstantDCSamples(
  samples: ArrayLike<number>,
  constantValue: number
): ConstantDCAnalysis {
  let deviatingSamples = 0;
  let maxDeviation = 0;
  let sumDeviation = 0;

  for (let i = 0; i < samples.length; i++) {
    const deviation = Math.abs(samples[i] - constantValue);
    if (deviation !== 0) {
      deviatingSamples++;
      maxDeviation = Math.max(maxDeviation, deviation);
      sumDeviation += deviation;
    }
  }

  return {
    sampleCount: samples.length,
    constantValue,
    deviatingSamples,
    maxDeviation,
    sumDeviation,
    broadbandDeviation: samples.length > 0 && deviatingSamples / samples.length >= 0.8,
  };
}

function renderConstantDCProbe(OfflineContextCtor: typeof OfflineAudioContext): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('timeout'));
      }
    }, 2000);

    try {
      const sampleRate = 44100;
      const sampleCount = 512;
      const constantValue = 0.5;
      const ctx = new OfflineContextCtor(1, sampleCount, sampleRate);
      const dc = ctx.createBuffer(1, sampleCount, sampleRate);
      dc.getChannelData(0).fill(constantValue);
      const source = ctx.createBufferSource();
      source.buffer = dc;
      source.connect(ctx.destination);
      source.start(0);

      const finish = (buffer: AudioBuffer) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          resolve(buffer.getChannelData(0));
        } catch (err) {
          reject(err);
        }
      };
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      };

      ctx.oncomplete = function (event: OfflineAudioCompletionEvent) {
        finish(event.renderedBuffer);
      };

      const rendering = ctx.startRendering();
      if (rendering && typeof rendering.then === 'function') {
        rendering.then(finish, fail);
      }
    } catch (err) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    }
  });
}

/**
 * Render a constant nonzero DC signal. Correct output is bit-exact constant
 * samples; broadband deviation is evidence of audio noise injection that
 * preserves digital silence but noises nonzero content.
 */
export async function checkAudioConstantDCNoise(): Promise<DetectionResult> {
  const artifactId = 'audio:constant-dc-noise';
  const OAC = window.OfflineAudioContext ||
    ((window as unknown) as Record<string, unknown>).webkitOfflineAudioContext as typeof OfflineAudioContext | undefined;

  if (!OAC) {
    return notApplicable(
      'fingerprint',
      artifactId,
      'main',
      'offline-audio-missing',
      'OfflineAudioContext is not available for the constant-DC probe'
    );
  }

  try {
    const constantValue = 0.5;
    const samples = await renderConstantDCProbe(OAC);
    const analysis = analyzeConstantDCSamples(samples, constantValue);
    const evidence = {
      sampleCount: analysis.sampleCount,
      constantValue: analysis.constantValue,
      deviatingSamples: analysis.deviatingSamples,
      maxDeviation: analysis.maxDeviation,
      sumDeviation: analysis.sumDeviation,
      broadbandDeviation: analysis.broadbandDeviation,
    };

    if (analysis.deviatingSamples > 0) {
      const result = finding(
        analysis.broadbandDeviation ? 'medium' : 'weak',
        'fingerprint',
        artifactId,
        'main',
        analysis.broadbandDeviation ? 'broadband-noise-on-constant-dc' : 'nonexact-constant-dc',
        'Constant nonzero DC audio rendered deviating samples - digital rendering of a constant input is exact on stock browsers',
        evidence
      );
      result.evidenceFamily = 'audio-output-manipulation';
      return result;
    }

    return pass(
      'fingerprint',
      artifactId,
      'main',
      'constant-dc-exact',
      'Constant nonzero DC audio renders bit-exact constant samples'
    );
  } catch (e) {
    return inconclusive(
      'fingerprint',
      artifactId,
      'main',
      'audio-dc-probe-error',
      `Constant-DC audio probe failed: ${(e as Error).message}`
    );
  }
}

/* --------------------------------------------------------------------------
 * Sharp-edge two-tone exactness
 *
 * Solid-fill probes are defeated by content-aware noise that skips uniform
 * regions. The documented v2 behavior noises structured content but
 * concentrates within about 1px of edges at +-1 LSB. A hard two-tone edge at
 * integer coordinates has an exact, rasterization-independent correct output:
 * every pixel is exactly one of the two tones. Edge-concentrated noise creates
 * pixel values that are neither tone.
 * ------------------------------------------------------------------------ */

export interface TwoToneAnalysis {
  totalPixels: number;
  comparedPixels: number;
  lengthMismatch: boolean;
  exactTonePixels: number;
  deviatingPixels: number;
  alphaDeviations: number;
  maxColorDelta: number;
  nonUnitColorDeltas: number;
  edgeAdjacentDeviations: number;
  interiorDeviations: number;
  anyDeviation: boolean;
  edgeConcentratedUnitNoise: boolean;
}

const TONE_A = { r: 0, g: 0, b: 0, a: 255 };
const TONE_B = { r: 255, g: 255, b: 255, a: 255 };

function channelDelta(actual: number, toneA: number, toneB: number): number {
  return Math.min(Math.abs(actual - toneA), Math.abs(actual - toneB));
}

/**
 * Compare a two-tone readback against exact tone values. `edgeColumns` is the
 * set of x coordinates adjacent to the tone boundary; deviations confined to
 * those columns at exactly +-1 with untouched alpha match edge-concentrated
 * noise injection, while any deviation at all is unnatural for an exact probe.
 */
export function analyzeTwoTonePixels(
  data: ArrayLike<number>,
  width: number,
  height: number,
  edgeColumns: readonly number[]
): TwoToneAnalysis {
  const totalPixels = width * height;
  const comparedPixels = Math.max(0, Math.min(totalPixels, Math.floor(data.length / 4)));
  const tones = [TONE_A, TONE_B] as const;

  let exactTonePixels = 0;
  let deviatingPixels = 0;
  let alphaDeviations = 0;
  let maxColorDelta = 0;
  let nonUnitColorDeltas = 0;
  let edgeAdjacentDeviations = 0;
  let interiorDeviations = 0;

  for (let pixel = 0; pixel < comparedPixels; pixel++) {
    const base = pixel * 4;
    let exact = false;
    for (const tone of tones) {
      if (
        data[base] === tone.r &&
        data[base + 1] === tone.g &&
        data[base + 2] === tone.b &&
        data[base + 3] === tone.a
      ) {
        exact = true;
        break;
      }
    }
    if (exact) {
      exactTonePixels++;
      continue;
    }

    deviatingPixels++;
    const x = pixel % width;
    if (edgeColumns.includes(x)) edgeAdjacentDeviations++;
    else interiorDeviations++;

    let pixelMaxDelta = 0;
    let pixelNonUnit = false;
    for (let channel = 0; channel < 3; channel++) {
      const delta = channelDelta(data[base + channel], tones[0].r, tones[1].r);
      pixelMaxDelta = Math.max(pixelMaxDelta, delta);
      if (delta > 1) pixelNonUnit = true;
    }
    maxColorDelta = Math.max(maxColorDelta, pixelMaxDelta);
    if (pixelNonUnit) nonUnitColorDeltas++;
    if (data[base + 3] !== 255) alphaDeviations++;
  }

  const lengthMismatch = data.length !== totalPixels * 4;

  return {
    totalPixels,
    comparedPixels,
    lengthMismatch,
    exactTonePixels,
    deviatingPixels,
    alphaDeviations,
    maxColorDelta,
    nonUnitColorDeltas,
    edgeAdjacentDeviations,
    interiorDeviations,
    anyDeviation: deviatingPixels > 0 || alphaDeviations > 0 || lengthMismatch,
    edgeConcentratedUnitNoise:
      !lengthMismatch &&
      deviatingPixels > 0 &&
      interiorDeviations === 0 &&
      alphaDeviations === 0 &&
      nonUnitColorDeltas === 0 &&
      maxColorDelta === 1,
  };
}

function probeCanvas2DSharpEdge(width = 32, height = 32): { analysis: TwoToneAnalysis; edgeColumns: number[] } | null {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const half = width / 2;
  ctx.fillStyle = 'rgb(0,0,0)';
  ctx.fillRect(0, 0, half, height);
  ctx.fillStyle = 'rgb(255,255,255)';
  ctx.fillRect(half, 0, half, height);
  const image = ctx.getImageData(0, 0, width, height);
  // Edge-concentrated noise appears within about 1px of the boundary: the two
  // columns straddling it.
  return {
    analysis: analyzeTwoTonePixels(image.data, width, height, [half - 1, half]),
    edgeColumns: [half - 1, half],
  };
}

function probeWebGLSharpEdge(width = 32, height = 32): { analysis: TwoToneAnalysis; edgeColumns: number[] } | null {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const gl = (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
  if (!gl) return null;

  // Scissored clears are exact raster operations with no rasterization,
  // antialiasing, or shader variance: every pixel is deterministically one of
  // the two clear colors on any conformant implementation.
  const half = width / 2;
  gl.enable(gl.SCISSOR_TEST);
  gl.scissor(0, 0, half, height);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.scissor(half, 0, half, height);
  gl.clearColor(1, 1, 1, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);

  const pixels = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  return {
    analysis: analyzeTwoTonePixels(pixels, width, height, [half - 1, half]),
    edgeColumns: [half - 1, half],
  };
}

function twoToneResult(
  analysis: TwoToneAnalysis,
  artifactId: string,
  surface: 'canvas-2d-sharp-edge' | 'webgl-sharp-edge'
): DetectionResult {
  const evidence = {
    surface,
    totalPixels: analysis.totalPixels,
    comparedPixels: analysis.comparedPixels,
    lengthMismatch: analysis.lengthMismatch,
    deviatingPixels: analysis.deviatingPixels,
    edgeAdjacentDeviations: analysis.edgeAdjacentDeviations,
    interiorDeviations: analysis.interiorDeviations,
    alphaDeviations: analysis.alphaDeviations,
    maxColorDelta: analysis.maxColorDelta,
    nonUnitColorDeltas: analysis.nonUnitColorDeltas,
  };

  if (analysis.anyDeviation && analysis.maxColorDelta <= 1 && analysis.alphaDeviations === 0 && isBravePrivacyBrowser()) {
    return notApplicable(
      'fingerprint',
      artifactId,
      'main',
      'brave-farbling-signature',
      `${surface} unit-delta readback noise matches Brave's documented anti-fingerprinting protection and is not discriminative for automation`,
      evidence
    );
  }

  if (analysis.edgeConcentratedUnitNoise) {
    const result = finding(
      'medium',
      'fingerprint',
      artifactId,
      'main',
      'edge-concentrated-unit-noise',
      `${surface} sharp-edge readback contains edge-confined single-bit deviations - exact two-tone output is exact on stock browsers`,
      evidence
    );
    result.evidenceFamily = 'canvas-output-manipulation';
    return result;
  }

  if (analysis.anyDeviation) {
    const result = finding(
      'weak',
      'fingerprint',
      artifactId,
      'main',
      'two-tone-readback-deviation',
      `${surface} sharp-edge two-tone readback deviates from the exact expected tones`,
      evidence
    );
    result.evidenceFamily = 'canvas-output-manipulation';
    return result;
  }

  return pass(
    'fingerprint',
    artifactId,
    'main',
    'sharp-edge-exact',
    `${surface} sharp-edge two-tone readback is exactly the expected tones`
  );
}

/** Check exact sharp-edge two-tone readbacks through Canvas 2D and WebGL. */
export function checkSharpEdgeReadbackNoise(): DetectionResult[] {
  const results: DetectionResult[] = [];

  try {
    const canvas2d = probeCanvas2DSharpEdge();
    results.push(
      canvas2d
        ? twoToneResult(canvas2d.analysis, 'canvas:sharp-edge-readback-noise', 'canvas-2d-sharp-edge')
        : notApplicable(
            'fingerprint',
            'canvas:sharp-edge-readback-noise',
            'main',
            'canvas-2d-missing',
            'Canvas 2D is not available for the sharp-edge readback probe'
          )
    );
  } catch (e) {
    results.push(
      inconclusive(
        'fingerprint',
        'canvas:sharp-edge-readback-noise',
        'main',
        'canvas-2d-sharp-edge-probe-error',
        `Canvas 2D sharp-edge probe failed: ${(e as Error).message}`
      )
    );
  }

  try {
    const webgl = probeWebGLSharpEdge();
    results.push(
      webgl
        ? twoToneResult(webgl.analysis, 'webgl:sharp-edge-readback-noise', 'webgl-sharp-edge')
        : notApplicable(
            'fingerprint',
            'webgl:sharp-edge-readback-noise',
            'main',
            'webgl-missing',
            'WebGL is not available for the sharp-edge readPixels probe'
          )
    );
  } catch (e) {
    results.push(
      inconclusive(
        'fingerprint',
        'webgl:sharp-edge-readback-noise',
        'main',
        'webgl-sharp-edge-probe-error',
        `WebGL sharp-edge probe failed: ${(e as Error).message}`
      )
    );
  }

  return results;
}

/* --------------------------------------------------------------------------
 * Sibling layout coherence
 *
 * The v1 geometry detector covered uniform per-document shifts. Position-keyed
 * noise defeats that by giving different positions different offsets - but real
 * layout is internally coherent: a row of integer-width siblings has relative
 * positions fixed exactly by their widths. Independent per-position noise
 * breaks those exact relationships.
 * ------------------------------------------------------------------------ */

export interface SiblingCoherenceAnalysis {
  pairCount: number;
  expectedOffset: number;
  deviations: number[];
  maxAbsDeviation: number;
  incoherentPairs: number;
  suspicious: boolean;
}

/**
 * Analyze consecutive-sibling horizontal offsets. Every pair must differ from
 * the exact integer width by no more than floating-point roundoff because
 * layout computes positions coherently within one tree, independent of zoom or
 * device pixel ratio.
 */
export function analyzeSiblingLayoutCoherence(
  leftPositions: number[],
  expectedOffset: number
): SiblingCoherenceAnalysis {
  const deviations: number[] = [];
  for (let i = 1; i < leftPositions.length; i++) {
    const actual = leftPositions[i] - leftPositions[i - 1];
    deviations.push(Math.abs(actual - expectedOffset));
  }
  const maxAbsDeviation = deviations.length ? Math.max(...deviations) : 0;
  // Layout positions in all engines are coherent within float64 arithmetic;
  // 1e-6px is orders of magnitude below the 1/64px layout grid while being far
  // above float roundoff.
  const tolerance = 1e-6;
  const incoherentPairs = deviations.filter(d => d > tolerance).length;

  return {
    pairCount: deviations.length,
    expectedOffset,
    deviations,
    maxAbsDeviation,
    incoherentPairs,
    suspicious: deviations.length >= 2 && incoherentPairs >= 2,
  };
}

function probeSiblingLayoutCoherence(childWidth = 37, childCount = 6): number[] | null {
  if (!document.body) return null;
  const container = document.createElement('div');
  container.style.cssText =
    'position:fixed;left:13.31px;top:17.17px;width:400px;height:12px;margin:0;padding:0;border:0;' +
    'visibility:hidden;pointer-events:none;overflow:hidden;white-space:nowrap;font-size:0;line-height:0;';
  document.body.appendChild(container);

  try {
    const positions: number[] = [];
    for (let i = 0; i < childCount; i++) {
      const child = document.createElement('div');
      child.style.cssText = `display:inline-block;width:${childWidth}px;height:10px;margin:0;padding:0;border:0;vertical-align:top;`;
      container.appendChild(child);
    }
    for (const child of Array.from(container.children)) {
      positions.push((child as HTMLElement).getBoundingClientRect().left);
    }
    return positions;
  } finally {
    container.remove();
  }
}

/** Detect position-keyed geometry noise through broken sibling coherence. */
export function checkSiblingLayoutCoherence(): DetectionResult {
  const artifactId = 'geometry:sibling-layout-incoherence';
  if (!document.body) {
    return notApplicable(
      'fingerprint',
      artifactId,
      'main',
      'document-body-missing',
      'Document body is not available for the sibling layout coherence probe'
    );
  }

  try {
    const childWidth = 37;
    const positions = probeSiblingLayoutCoherence(childWidth);
    if (!positions || positions.length < 4) {
      return inconclusive(
        'fingerprint',
        artifactId,
        'main',
        'sibling-probe-insufficient',
        'Sibling layout probe could not measure enough child positions'
      );
    }

    const analysis = analyzeSiblingLayoutCoherence(positions, childWidth);

    if (analysis.suspicious) {
      const result = finding(
        'medium',
        'fingerprint',
        artifactId,
        'main',
        'sibling-layout-incoherent',
        'Sibling element positions deviate from exact width-determined offsets - consistent with position-keyed geometry noise',
        {
          childWidth,
          positions,
          deviations: analysis.deviations,
          maxAbsDeviation: analysis.maxAbsDeviation,
          incoherentPairs: analysis.incoherentPairs,
          pairCount: analysis.pairCount,
        }
      );
      result.evidenceFamily = 'geometry-output-manipulation';
      return result;
    }

    return pass(
      'fingerprint',
      artifactId,
      'main',
      'sibling-layout-coherent',
      'Sibling element positions are exactly width-determined'
    );
  } catch (e) {
    return inconclusive(
      'fingerprint',
      artifactId,
      'main',
      'sibling-layout-probe-error',
      `Sibling layout coherence probe failed: ${(e as Error).message}`
    );
  }
}

/* --------------------------------------------------------------------------
 * Text-metrics coherence
 *
 * Two independent invariants hold for stock font engines:
 *
 * 1. Additivity: width(A+B) equals width(A) + width(B) when no shaping
 *    interaction crosses the boundary (empirically exact in Chromium and
 *    Firefox, within 3e-4px in WebKit). Noise keyed on the measured string
 *    content gives different widths different adjustments and breaks this.
 * 2. Cross-surface coherence: canvas measureText and DOM layout shape text
 *    through the same engine, so widths for identical text/font diverge only
 *    by small constant rounding (empirically <=0.3px). Constant-factor noise
 *    applied only to the measureText path scales with string length while
 *    natural divergence does not, so long probe strings amplify the
 *    separation.
 * ------------------------------------------------------------------------ */

export interface TextMetricsAnalysis {
  probeCount: number;
  additivityViolations: number;
  maxAdditivityDeviation: number;
  crossSurfaceViolations: number;
  maxCrossSurfaceDeviation: number;
  additivitySuspicious: boolean;
  crossSurfaceSuspicious: boolean;
}

/** Boundary-safe probe strings: no kerning or ligature interaction at the
 * concatenation boundary because they end and start with spaces. */
const TEXT_PROBE_STRINGS = [
  'The quick brown fox jumps over the lazy dog 0123456789 and again the quick brown fox jumps ',
  'mmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmm ',
  'iiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiiii ',
  'Hamburgefonstiv fireworks entertainers typescriptification sphinxes backgrounds quartz ',
];
const TEXT_PROBE_FONTS = ['16px monospace', '16px sans-serif'];

export function analyzeTextMetricsCoherence(
  probes: Array<{ measured: number; doubled: number; laidOut: number }>
): TextMetricsAnalysis {
  // Stock engines: additivity exact in Chromium/Firefox, and within float
  // rounding in WebKit (measured up to ~9.2e-4). Noise-induced deviations are
  // orders of magnitude larger, so 2e-3 loses no sensitivity.
  const additivityTolerance = 2e-3;
  // Stock measure-vs-layout divergence is bounded by shaping-path rounding at
  // ~0.3px regardless of string length, while scaling noise grows linearly.
  // Probe strings are ~700-1100px wide at 16px, so 0.5% scaling noise produces
  // 3.5-5px divergence - far beyond the 0.75px tolerance.
  const crossSurfaceTolerance = 0.75;

  let additivityViolations = 0;
  let maxAdditivityDeviation = 0;
  let crossSurfaceViolations = 0;
  let maxCrossSurfaceDeviation = 0;

  for (const probe of probes) {
    const additivityDeviation = Math.abs(probe.doubled - 2 * probe.measured);
    maxAdditivityDeviation = Math.max(maxAdditivityDeviation, additivityDeviation);
    if (additivityDeviation > additivityTolerance) additivityViolations++;

    const crossSurfaceDeviation = Math.abs(probe.measured - probe.laidOut);
    maxCrossSurfaceDeviation = Math.max(maxCrossSurfaceDeviation, crossSurfaceDeviation);
    if (crossSurfaceDeviation > crossSurfaceTolerance) crossSurfaceViolations++;
  }

  return {
    probeCount: probes.length,
    additivityViolations,
    maxAdditivityDeviation,
    crossSurfaceViolations,
    maxCrossSurfaceDeviation,
    // Require corroboration across independent probes so a single
    // font-environment quirk cannot convict.
    additivitySuspicious: additivityViolations >= 2,
    crossSurfaceSuspicious: crossSurfaceViolations >= 2,
  };
}

function probeTextMetrics(): Array<{ measured: number; doubled: number; laidOut: number }> | null {
  if (!document.body) return null;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const probes: Array<{ measured: number; doubled: number; laidOut: number }> = [];
  const span = document.createElement('span');
  span.style.cssText =
    'position:absolute;visibility:hidden;white-space:pre;margin:0;padding:0;border:0;letter-spacing:normal;';
  document.body.appendChild(span);
  try {
    for (const font of TEXT_PROBE_FONTS) {
      for (const str of TEXT_PROBE_STRINGS) {
        ctx.font = font;
        const measured = ctx.measureText(str).width;
        const doubled = ctx.measureText(str + str).width;
        span.style.font = font;
        span.textContent = str;
        const laidOut = span.getBoundingClientRect().width;
        probes.push({ measured, doubled, laidOut });
      }
    }
  } finally {
    span.remove();
  }
  return probes;
}

/** Detect font-metrics noise through additivity and cross-surface coherence. */
export function checkTextMetricsCoherence(): DetectionResult {
  const artifactId = 'text:metrics-coherence';
  if (!document.body) {
    return notApplicable(
      'fingerprint',
      artifactId,
      'main',
      'document-body-missing',
      'Document body is not available for the text-metrics coherence probe'
    );
  }

  try {
    const probes = probeTextMetrics();
    if (!probes || probes.length === 0) {
      return notApplicable(
        'fingerprint',
        artifactId,
        'main',
        'canvas-2d-missing',
        'Canvas 2D is not available for the text-metrics coherence probe'
      );
    }

    const analysis = analyzeTextMetricsCoherence(probes);
    const evidence = {
      probeCount: analysis.probeCount,
      additivityViolations: analysis.additivityViolations,
      maxAdditivityDeviation: analysis.maxAdditivityDeviation,
      crossSurfaceViolations: analysis.crossSurfaceViolations,
      maxCrossSurfaceDeviation: analysis.maxCrossSurfaceDeviation,
    };

    if (analysis.additivitySuspicious || analysis.crossSurfaceSuspicious) {
      const reasons: string[] = [];
      if (analysis.additivitySuspicious) reasons.push('width-additivity-violated');
      if (analysis.crossSurfaceSuspicious) reasons.push('measure-layout-divergence');
      const result = finding(
        analysis.additivitySuspicious && analysis.crossSurfaceSuspicious ? 'medium' : 'weak',
        'fingerprint',
        artifactId,
        'main',
        reasons[0],
        `Text metrics violate stock font-engine invariants: ${reasons.join(', ')}`,
        { ...evidence, reasons }
      );
      result.evidenceFamily = 'text-metrics-manipulation';
      return result;
    }

    return pass(
      'fingerprint',
      artifactId,
      'main',
      'text-metrics-coherent',
      'Text metrics are additive and coherent with DOM layout',
      evidence
    );
  } catch (e) {
    return inconclusive(
      'fingerprint',
      artifactId,
      'main',
      'text-metrics-probe-error',
      `Text-metrics coherence probe failed: ${(e as Error).message}`
    );
  }
}

/* --------------------------------------------------------------------------
 * Cross-target canvas probe rendering
 *
 * A fixed deterministic render (solid geometry, gradient, lines, and text)
 * whose readback is bit-identical for any two same-browser, same-machine
 * canvases. Used to compare output across windows/targets: per-target noise
 * seeds produce divergent readbacks.
 * ------------------------------------------------------------------------ */

/** Render the fixed probe pattern in the given document and return the pixels. */
export function renderCanvasProbePixels(doc: Document, width = 64, height = 64): Uint8ClampedArray | null {
  const canvas = doc.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Deterministic mixed content: solid fills, a gradient, diagonal lines, an
  // arc, and text. The combination exercises rasterization, blending, and the
  // font pipeline - the surfaces noise injection typically touches.
  ctx.fillStyle = '#336699';
  ctx.fillRect(0, 0, width, height);
  const gradient = ctx.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, '#ff0000');
  gradient.addColorStop(0.5, '#00ff00');
  gradient.addColorStop(1, '#0000ff');
  ctx.fillStyle = gradient;
  ctx.fillRect(4, 4, width - 8, height - 8);
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(2, 2);
  ctx.lineTo(width - 2, height - 2);
  ctx.moveTo(width - 2, 2);
  ctx.lineTo(2, height - 2);
  ctx.stroke();
  ctx.fillStyle = '#ffff00';
  ctx.beginPath();
  ctx.arc(width / 2, height / 2, 12, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#111111';
  ctx.font = '12px monospace';
  ctx.fillText('probe-42', 6, height - 8);

  try {
    return ctx.getImageData(0, 0, width, height).data;
  } catch {
    return null;
  }
}

export interface CanvasProbeComparison {
  equal: boolean;
  comparedBytes: number;
  differingPixels: number;
  totalPixels: number;
  diffRatio: number;
  maxChannelDelta: number;
}

/** Compare two probe readbacks byte by byte. */
export function compareCanvasProbePixels(
  a: ArrayLike<number>,
  b: ArrayLike<number>
): CanvasProbeComparison {
  const totalPixels = Math.floor(Math.min(a.length, b.length) / 4);
  let differingPixels = 0;
  let maxChannelDelta = 0;
  for (let pixel = 0; pixel < totalPixels; pixel++) {
    const base = pixel * 4;
    let differs = false;
    for (let channel = 0; channel < 4; channel++) {
      const delta = Math.abs(a[base + channel] - b[base + channel]);
      if (delta !== 0) {
        differs = true;
        maxChannelDelta = Math.max(maxChannelDelta, delta);
      }
    }
    if (differs) differingPixels++;
  }
  const diffRatio = totalPixels > 0 ? differingPixels / totalPixels : 0;
  return {
    equal: differingPixels === 0 && a.length === b.length,
    comparedBytes: totalPixels * 4,
    differingPixels,
    totalPixels,
    diffRatio,
    maxChannelDelta,
  };
}

/* --------------------------------------------------------------------------
 * Translation invariance
 *
 * Rasterization of integer-positioned, hard-edged opaque content does not
 * depend on absolute position on stock browsers: nothing in the rendering
 * pipeline keys on device coordinates for this content class. Noise engines
 * that key injection on pixel position (the v2 generation does, to defeat the
 * uniform-shift detector) necessarily break that invariance. The probe draws
 * the same maximally non-flat texture at two integer offsets, reads the whole
 * canvas in one call so both regions share a single readback context, and
 * compares them bit-exactly.
 * ------------------------------------------------------------------------ */

export interface TranslationAnalysis {
  comparedPixels: number;
  differingPixels: number;
  maxChannelDelta: number;
  alphaDifferences: number;
  invariant: boolean;
}

/** Compare two same-size RGBA tile readbacks bit-exactly. */
export function analyzeTranslationInvariance(
  tileA: ArrayLike<number>,
  tileB: ArrayLike<number>
): TranslationAnalysis {
  const comparedPixels = Math.floor(Math.min(tileA.length, tileB.length) / 4);
  let differingPixels = 0;
  let maxChannelDelta = 0;
  let alphaDifferences = 0;
  for (let pixel = 0; pixel < comparedPixels; pixel++) {
    const base = pixel * 4;
    let differs = false;
    for (let channel = 0; channel < 3; channel++) {
      const delta = Math.abs(tileA[base + channel] - tileB[base + channel]);
      if (delta !== 0) {
        differs = true;
        maxChannelDelta = Math.max(maxChannelDelta, delta);
      }
    }
    if (tileA[base + 3] !== tileB[base + 3]) {
      differs = true;
      alphaDifferences++;
    }
    if (differs) differingPixels++;
  }
  return {
    comparedPixels,
    differingPixels,
    maxChannelDelta,
    alphaDifferences,
    invariant: differingPixels === 0 && tileA.length === tileB.length,
  };
}

function probeTranslationInvariance(tile = 24, gap = 64): TranslationAnalysis | null {
  const width = tile * 2 + gap + 16;
  const height = tile + 16;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Maximally non-flat texture: deterministic pseudo-random opaque colors in
  // 2x2 blocks. Axis-aligned integer edges rasterize exactly and position-
  // invariantly on stock engines, while every pixel neighborhood is non-flat -
  // the content class readback noise targets.
  const drawTile = (ox: number, oy: number): void => {
    let state = 0x9e3779b9;
    const next = (): number => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state;
    };
    for (let by = 0; by < tile / 2; by++) {
      for (let bx = 0; bx < tile / 2; bx++) {
        const r = 32 + (next() % 192);
        const g = 32 + (next() % 192);
        const b = 32 + (next() % 192);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(ox + bx * 2, oy + by * 2, 2, 2);
      }
    }
  };
  drawTile(8, 8);
  drawTile(8 + gap + tile, 8);

  try {
    const image = ctx.getImageData(0, 0, width, height).data;
    const extract = (ox: number, oy: number): number[] => {
      const out: number[] = [];
      for (let y = 0; y < tile; y++) {
        for (let x = 0; x < tile; x++) {
          const base = ((oy + y) * width + (ox + x)) * 4;
          out.push(image[base], image[base + 1], image[base + 2], image[base + 3]);
        }
      }
      return out;
    };
    return analyzeTranslationInvariance(extract(8, 8), extract(8 + gap + tile, 8));
  } catch {
    return null;
  }
}

/**
 * Check translation invariance of exact hard-edged content. Deviations mean
 * the readback depends on absolute position - impossible for this content
 * class on a stock engine.
 */
export function checkCanvasTranslationIncoherence(): DetectionResult {
  const artifactId = 'canvas:translation-incoherence';
  try {
    const analysis = probeTranslationInvariance();
    if (!analysis) {
      return notApplicable(
        'fingerprint',
        artifactId,
        'main',
        'canvas-2d-missing',
        'Canvas 2D is not available for the translation-invariance probe'
      );
    }
    const evidence = {
      comparedPixels: analysis.comparedPixels,
      differingPixels: analysis.differingPixels,
      maxChannelDelta: analysis.maxChannelDelta,
      alphaDifferences: analysis.alphaDifferences,
    };
    if (!analysis.invariant) {
      const result = finding(
        'medium',
        'fingerprint',
        artifactId,
        'main',
        'position-dependent-readback',
        'Identical integer-positioned content read back at two offsets differs - hard-edged opaque rasterization is translation-invariant on stock browsers, so the readback carries position-keyed noise',
        evidence
      );
      result.evidenceFamily = 'canvas-output-manipulation';
      return result;
    }
    return pass(
      'fingerprint',
      artifactId,
      'main',
      'translation-invariant',
      'Identical hard-edged content reads back bit-identically across positions'
    );
  } catch (e) {
    return inconclusive(
      'fingerprint',
      artifactId,
      'main',
      'translation-probe-error',
      `Translation-invariance probe failed: ${(e as Error).message}`
    );
  }
}

/* --------------------------------------------------------------------------
 * Redraw-history invariance
 *
 * A canvas readback reflects only the current bitmap. How often identical
 * content was drawn cannot influence it on a stock engine - yet adaptive noise
 * designs meter injection by draw count (the v2 density cap) to stay sparse,
 * which makes the readback a function of redraw history.
 * ------------------------------------------------------------------------ */

/**
 * Check redraw-history invariance: identical content read after one draw vs
 * after 64 identical redraws must be bit-identical.
 */
export function checkCanvasRedrawDependence(): DetectionResult {
  const artifactId = 'canvas:redraw-history-dependence';
  try {
    const width = 40;
    const height = 40;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return notApplicable(
        'fingerprint',
        artifactId,
        'main',
        'canvas-2d-missing',
        'Canvas 2D is not available for the redraw-history probe'
      );
    }

    const drawScene = (): void => {
      let state = 0x7f4a7c15;
      const next = (): number => {
        state = (state * 1664525 + 1013904223) >>> 0;
        return state;
      };
      for (let by = 0; by < height / 2; by++) {
        for (let bx = 0; bx < width / 2; bx++) {
          const r = 32 + (next() % 192);
          const g = 32 + (next() % 192);
          const b = 32 + (next() % 192);
          ctx.fillStyle = `rgb(${r},${g},${b})`;
          ctx.fillRect(bx * 2, by * 2, 2, 2);
        }
      }
    };

    drawScene();
    const first = new Uint8ClampedArray(ctx.getImageData(0, 0, width, height).data);
    for (let i = 0; i < 63; i++) drawScene();
    const afterRedraws = new Uint8ClampedArray(ctx.getImageData(0, 0, width, height).data);

    const comparison = compareCanvasProbePixels(first, afterRedraws);
    const evidence = {
      redraws: 63,
      comparedPixels: comparison.totalPixels,
      differingPixels: comparison.differingPixels,
      maxChannelDelta: comparison.maxChannelDelta,
    };
    if (!comparison.equal) {
      const result = finding(
        'medium',
        'fingerprint',
        artifactId,
        'main',
        'redraw-history-dependent-readback',
        'Readback of identical canvas content differs after repeated redraws - a stock readback reflects only the current bitmap, so injection is metered by draw count',
        evidence
      );
      result.evidenceFamily = 'canvas-output-manipulation';
      return result;
    }
    return pass(
      'fingerprint',
      artifactId,
      'main',
      'redraw-history-invariant',
      'Readback is invariant across 64 identical redraws'
    );
  } catch (e) {
    return inconclusive(
      'fingerprint',
      artifactId,
      'main',
      'redraw-probe-error',
      `Redraw-history probe failed: ${(e as Error).message}`
    );
  }
}

/* --------------------------------------------------------------------------
 * Audio pass-through exactness
 *
 * Offline audio rendering is a digital floating-point pipeline. A buffer
 * source connected directly to the destination copies its samples exactly on
 * stock engines - there is no analog stage, no dithering, no hardware variance
 * to hide in. ANY deviation, however small, on ANY content - constant or not -
 * is positive proof of manipulation. This closes the audio surface entirely:
 * unlike complex canvas rasterization, audio has no natural-variance cover.
 * ------------------------------------------------------------------------ */

export interface PassthroughAnalysis {
  comparedSamples: number;
  deviatingSamples: number;
  maxDeviation: number;
  exact: boolean;
}

/** Compare rendered pass-through samples against the source bit-exactly. */
export function analyzePassthroughSamples(
  source: ArrayLike<number>,
  rendered: ArrayLike<number>
): PassthroughAnalysis {
  const comparedSamples = Math.min(source.length, rendered.length);
  let deviatingSamples = 0;
  let maxDeviation = 0;
  for (let i = 0; i < comparedSamples; i++) {
    const delta = Math.abs(source[i] - rendered[i]);
    if (delta !== 0) {
      deviatingSamples++;
      maxDeviation = Math.max(maxDeviation, delta);
    }
  }
  return {
    comparedSamples,
    deviatingSamples,
    maxDeviation,
    exact: deviatingSamples === 0 && source.length === rendered.length,
  };
}

async function renderPassthroughProbe(
  OfflineContextCtor: typeof OfflineAudioContext,
  sampleCount = 512
): Promise<{ source: Float32Array; rendered: Float32Array } | null> {
  const context = new OfflineContextCtor(1, sampleCount, 44100);
  const buffer = context.createBuffer(1, sampleCount, 44100);
  const samples = buffer.getChannelData(0);
  // Non-constant deterministic content: a decaying pseudo-random sequence
  // within +-0.8. Constant content is already covered; this probes the
  // non-exact-content space where noise might try to hide.
  let state = 0x2f6e2b1d;
  for (let i = 0; i < sampleCount; i++) {
    state = (state * 1664525 + 1013904223) >>> 0;
    samples[i] = (((state % 1000) / 1000) * 1.6 - 0.8) * Math.exp(-i / sampleCount);
  }
  // Firefox detaches the source AudioBuffer once rendering consumes it, so
  // the exact input copy must be taken before the render starts.
  const sourceCopy = new Float32Array(samples);
  const sourceNode = context.createBufferSource();
  sourceNode.buffer = buffer;
  sourceNode.connect(context.destination);
  sourceNode.start(0);
  const rendered = await context.startRendering();
  return {
    source: sourceCopy,
    rendered: new Float32Array(rendered.getChannelData(0)),
  };
}

/**
 * Check bit-exact pass-through of non-constant audio. Any deviation at all is
 * manipulation - digital pipelines have no natural variance.
 */
export async function checkAudioPassthroughNoise(): Promise<DetectionResult> {
  const artifactId = 'audio:passthrough-noise';
  const OfflineContextCtor =
    typeof OfflineAudioContext !== 'undefined'
      ? OfflineAudioContext
      : ((window as unknown) as Record<string, unknown>).webkitOfflineAudioContext as
          | typeof OfflineAudioContext
          | undefined;
  if (!OfflineContextCtor) {
    return notApplicable(
      'fingerprint',
      artifactId,
      'main',
      'offline-audio-missing',
      'OfflineAudioContext is not available for the pass-through probe'
    );
  }
  try {
    const probe = await renderPassthroughProbe(OfflineContextCtor);
    if (!probe) {
      return inconclusive(
        'fingerprint',
        artifactId,
        'main',
        'passthrough-render-failed',
        'Pass-through audio probe rendering failed'
      );
    }
    const analysis = analyzePassthroughSamples(probe.source, probe.rendered);
    const evidence = {
      comparedSamples: analysis.comparedSamples,
      deviatingSamples: analysis.deviatingSamples,
      maxDeviation: analysis.maxDeviation,
    };
    if (!analysis.exact) {
      const result = finding(
        'medium',
        'fingerprint',
        artifactId,
        'main',
        'passthrough-not-bit-exact',
        'Direct buffer-source audio rendering is not bit-exact - digital pipelines copy samples exactly on stock browsers, so the render carries injected noise',
        evidence
      );
      result.evidenceFamily = 'audio-output-manipulation';
      return result;
    }
    return pass(
      'fingerprint',
      artifactId,
      'main',
      'passthrough-bit-exact',
      'Direct buffer-source audio rendering is bit-exact'
    );
  } catch (e) {
    return inconclusive(
      'fingerprint',
      artifactId,
      'main',
      'passthrough-probe-error',
      `Pass-through audio probe failed: ${(e as Error).message}`
    );
  }
}

/* --------------------------------------------------------------------------
 * Cross-realm canvas output consistency
 *
 * The deterministic probe render is bit-identical between main-thread canvas
 * and worker OffscreenCanvas in stock browsers: same engine, same rasterizer,
 * same font pipeline. Per-realm noise implementations historically fail this -
 * ovobrowser documents main/worker canvas noise misalignment in its 138 kernel
 * (fixed only in 144/150), and older reference kernels share the gap.
 * ------------------------------------------------------------------------ */

const WORKER_PROBE_SOURCE = `
self.onmessage = function (e) {
  try {
    const width = 64, height = 64;
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) { self.postMessage({ error: 'no-2d' }); return; }
    ctx.fillStyle = '#336699';
    ctx.fillRect(0, 0, width, height);
    const gradient = ctx.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, '#ff0000');
    gradient.addColorStop(0.5, '#00ff00');
    gradient.addColorStop(1, '#0000ff');
    ctx.fillStyle = gradient;
    ctx.fillRect(4, 4, width - 8, height - 8);
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(2, 2);
    ctx.lineTo(width - 2, height - 2);
    ctx.moveTo(width - 2, 2);
    ctx.lineTo(2, height - 2);
    ctx.stroke();
    ctx.fillStyle = '#ffff00';
    ctx.beginPath();
    ctx.arc(width / 2, height / 2, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#111111';
    ctx.font = '12px monospace';
    ctx.fillText('probe-42', 6, height - 8);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    self.postMessage({ pixels: pixels.buffer }, [pixels.buffer]);
  } catch (err) {
    self.postMessage({ error: String((err && err.message) || err) });
  }
};
`;

function renderWorkerProbePixels(timeoutMs = REALM_PROBE_TIMEOUT_MS): Promise<{ pixels?: Uint8ClampedArray; error?: string }> {
  return new Promise(resolve => {
    let worker: Worker;
    try {
      const blob = new Blob([WORKER_PROBE_SOURCE], { type: 'application/javascript' });
      worker = new Worker(URL.createObjectURL(blob));
    } catch (e) {
      resolve({ error: `worker-create-failed: ${(e as Error).message}` });
      return;
    }
    const timer = setTimeout(() => {
      worker.terminate();
      resolve({ error: 'worker-timeout' });
    }, timeoutMs);
    worker.onmessage = (e: MessageEvent) => {
      clearTimeout(timer);
      worker.terminate();
      const data = e.data as { pixels?: ArrayBuffer; error?: string };
      if (data.error) {
        resolve({ error: data.error });
      } else if (data.pixels) {
        resolve({ pixels: new Uint8ClampedArray(data.pixels) });
      } else {
        resolve({ error: 'worker-empty-response' });
      }
    };
    worker.onerror = (e) => {
      clearTimeout(timer);
      worker.terminate();
      resolve({ error: `worker-error: ${e.message || 'unknown'}` });
    };
    worker.postMessage({});
  });
}

/** Compare the deterministic canvas probe between main thread and worker. */
export async function checkCrossRealmCanvasConsistency(): Promise<DetectionResult> {
  const artifactId = 'canvas:cross-realm-consistency';
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
    return notApplicable(
      'fingerprint',
      artifactId,
      'main',
      'offscreen-canvas-missing',
      'Worker or OffscreenCanvas is not available for the cross-realm canvas probe'
    );
  }

  try {
    const mainPixels = renderCanvasProbePixels(document);
    if (!mainPixels) {
      return notApplicable(
        'fingerprint',
        artifactId,
        'main',
        'canvas-2d-missing',
        'Canvas 2D is not available in the main realm for the cross-realm probe'
      );
    }

    const workerResult = await renderWorkerProbePixels();
    if (!workerResult.pixels) {
      return inconclusive(
        'fingerprint',
        artifactId,
        'main',
        'worker-probe-failed',
        `Worker canvas probe could not complete: ${workerResult.error ?? 'unknown'}`
      );
    }

    const comparison = compareCanvasProbePixels(mainPixels, workerResult.pixels);
    const evidence = {
      equal: comparison.equal,
      differingPixels: comparison.differingPixels,
      totalPixels: comparison.totalPixels,
      diffRatio: comparison.diffRatio,
      maxChannelDelta: comparison.maxChannelDelta,
    };

    if (!comparison.equal) {
      const result = finding(
        'medium',
        'fingerprint',
        artifactId,
        'main',
        'worker-canvas-output-differs',
        'Identical canvas content renders differently in main thread versus worker - per-realm noise inconsistency',
        evidence
      );
      result.evidenceFamily = 'canvas-output-manipulation';
      return result;
    }

    return pass(
      'fingerprint',
      artifactId,
      'main',
      'cross-realm-canvas-identical',
      'Canvas rendering output is bit-identical between main thread and worker'
    );
  } catch (e) {
    return inconclusive(
      'fingerprint',
      artifactId,
      'main',
      'cross-realm-canvas-probe-error',
      `Cross-realm canvas probe failed: ${(e as Error).message}`
    );
  }
}
