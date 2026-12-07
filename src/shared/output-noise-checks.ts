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
