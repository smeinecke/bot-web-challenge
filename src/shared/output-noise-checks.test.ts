import { describe, expect, it } from 'vitest';
import {
  analyzeDigitalSilenceSamples,
  analyzeSolidColorPixels,
  analyzeUniformSubpixelGeometryShift,
} from './output-noise-checks';

describe('controlled output-noise analysis', () => {
  it('accepts exact solid-color pixels', () => {
    const data = new Uint8ClampedArray(4 * 4);
    for (let p = 0; p < 4; p++) {
      data[p * 4] = 128; data[p * 4 + 1] = 64; data[p * 4 + 2] = 192; data[p * 4 + 3] = 255;
    }
    const result = analyzeSolidColorPixels(data, 4);
    expect(result.anyMismatch).toBe(false);
    expect(result.sparseUnitNoise).toBe(false);
  });

  it('recognizes sparse single-bit color deviations', () => {
    const data = new Uint8ClampedArray(16 * 4);
    for (let p = 0; p < 16; p++) {
      data[p * 4] = 128; data[p * 4 + 1] = 64; data[p * 4 + 2] = 192; data[p * 4 + 3] = 255;
    }
    data[5 * 4] = 129;
    data[5 * 4 + 2] = 193;
    data[9 * 4 + 1] = 65;
    const result = analyzeSolidColorPixels(data, 16);
    expect(result.mismatchingPixels).toBe(2);
    expect(result.maxColorDelta).toBe(1);
    expect(result.sparseUnitNoise).toBe(true);
    expect(result.unitNoiseSignature).toBe(true);
  });

  it('recognizes broader Brave-style unit-delta noise without calling it sparse', () => {
    const totalPixels = 4096;
    const data = new Uint8ClampedArray(totalPixels * 4);
    for (let p = 0; p < totalPixels; p++) {
      data[p * 4] = 128; data[p * 4 + 1] = 64; data[p * 4 + 2] = 192; data[p * 4 + 3] = 255;
    }
    for (let p = 0; p < 224; p++) data[p * 4] = 129;
    const result = analyzeSolidColorPixels(data, totalPixels);
    expect(result.sparseUnitNoise).toBe(false);
    expect(result.unitNoiseSignature).toBe(true);
    expect(result.alphaMismatches).toBe(0);
    expect(result.nonUnitColorDeltas).toBe(0);
  });

  it('does not classify broad or alpha differences as sparse unit noise', () => {
    const data = new Uint8ClampedArray(16 * 4);
    data[0] = 130;
    data[3] = 254;
    const result = analyzeSolidColorPixels(data, 4);
    expect(result.sparseUnitNoise).toBe(false);
    expect(result.anyMismatch).toBe(true);
  });

  it('detects broadband non-zero samples in digital silence', () => {
    const silence = new Float32Array(256);
    expect(analyzeDigitalSilenceSamples(silence).nonZeroSamples).toBe(0);
    for (let i = 0; i < silence.length; i++) silence[i] = i % 2 ? 0.000004 : -0.000003;
    const noisy = analyzeDigitalSilenceSamples(silence);
    expect(noisy.nonZeroSamples).toBe(256);
    expect(noisy.broadbandNoise).toBe(true);
    expect(noisy.maxAbs).toBeCloseTo(0.000004);
  });

  it('detects uniform positive and negative sixty-fourth geometry shifts', () => {
    const positive = analyzeUniformSubpixelGeometryShift([
      { left: 0.015625, top: 0.015625 },
      { left: 17.015625, top: 19.015625 },
      { left: 128.015625, top: 117.015625 },
      { left: 301.015625, top: 211.015625 },
    ]);
    expect(positive.suspicious).toBe(true);
    expect(positive.shiftXUnits).toBe(1);
    expect(positive.shiftYUnits).toBe(1);

    const negative = analyzeUniformSubpixelGeometryShift([
      { left: -0.03125, top: -0.03125 },
      { left: 16.96875, top: 18.96875 },
      { left: 127.96875, top: 116.96875 },
      { left: 300.96875, top: 210.96875 },
    ]);
    expect(negative.suspicious).toBe(true);
    expect(negative.shiftXUnits).toBe(-2);
    expect(negative.shiftYUnits).toBe(-2);
  });

  it('accepts exact or position-dependent geometry values', () => {
    expect(analyzeUniformSubpixelGeometryShift([
      { left: 0, top: 0 }, { left: 17, top: 19 }, { left: 128, top: 117 },
    ]).suspicious).toBe(false);
    expect(analyzeUniformSubpixelGeometryShift([
      { left: 0.015625, top: 0 }, { left: 17.03125, top: 19 }, { left: 128.015625, top: 117 },
    ]).suspicious).toBe(false);
  });
});

describe('constant-DC audio analysis', () => {
  it('accepts bit-exact constant samples', async () => {
    const { analyzeConstantDCSamples } = await import('./output-noise-checks');
    const samples = new Float32Array(512).fill(0.5);
    const analysis = analyzeConstantDCSamples(samples, 0.5);
    expect(analysis.deviatingSamples).toBe(0);
    expect(analysis.broadbandDeviation).toBe(false);
  });

  it('detects broadband small-magnitude noise on constant DC', async () => {
    const { analyzeConstantDCSamples } = await import('./output-noise-checks');
    const samples = new Float32Array(512);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = 0.5 + ((i * 2654435761) % 1000) / 1000 * 1e-5 - 5e-6;
    }
    const analysis = analyzeConstantDCSamples(samples, 0.5);
    expect(analysis.deviatingSamples).toBeGreaterThan(samples.length * 0.8);
    expect(analysis.broadbandDeviation).toBe(true);
    // float32 storage quantization adds its own sub-1e-7 error on top of the injected noise
    expect(analysis.maxDeviation).toBeLessThanOrEqual(6e-6);
  });
});

describe('two-tone sharp-edge analysis', () => {
  function makeTwoTone(width: number, height: number): Uint8ClampedArray {
    const data = new Uint8ClampedArray(width * height * 4);
    const half = width / 2;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const base = (y * width + x) * 4;
        const white = x >= half;
        data[base] = data[base + 1] = data[base + 2] = white ? 255 : 0;
        data[base + 3] = 255;
      }
    }
    return data;
  }

  it('accepts exact two-tone output', async () => {
    const { analyzeTwoTonePixels } = await import('./output-noise-checks');
    const data = makeTwoTone(32, 32);
    const analysis = analyzeTwoTonePixels(data, 32, 32, [15, 16]);
    expect(analysis.anyDeviation).toBe(false);
    expect(analysis.edgeConcentratedUnitNoise).toBe(false);
  });

  it('detects edge-concentrated single-bit noise', async () => {
    const { analyzeTwoTonePixels } = await import('./output-noise-checks');
    const data = makeTwoTone(32, 32);
    // Noise a few pixels in the edge columns by exactly +-1 in one channel.
    for (const [x, y] of [[15, 3], [16, 10], [15, 20], [16, 27]]) {
      const base = (y * 32 + x) * 4;
      data[base + 1] = data[base + 1] === 0 ? 1 : 254;
    }
    const analysis = analyzeTwoTonePixels(data, 32, 32, [15, 16]);
    expect(analysis.anyDeviation).toBe(true);
    expect(analysis.interiorDeviations).toBe(0);
    expect(analysis.edgeConcentratedUnitNoise).toBe(true);
  });

  it('does not classify interior deviations as edge-concentrated noise', async () => {
    const { analyzeTwoTonePixels } = await import('./output-noise-checks');
    const data = makeTwoTone(32, 32);
    const base = (8 * 32 + 3) * 4;
    data[base] = 1;
    const analysis = analyzeTwoTonePixels(data, 32, 32, [15, 16]);
    expect(analysis.anyDeviation).toBe(true);
    expect(analysis.edgeConcentratedUnitNoise).toBe(false);
    expect(analysis.interiorDeviations).toBe(1);
  });
});

describe('sibling layout coherence analysis', () => {
  it('accepts exactly width-determined positions', async () => {
    const { analyzeSiblingLayoutCoherence } = await import('./output-noise-checks');
    const positions = [13.31, 50.31, 87.31, 124.31, 161.31, 198.31];
    const analysis = analyzeSiblingLayoutCoherence(positions, 37);
    expect(analysis.suspicious).toBe(false);
    expect(analysis.maxAbsDeviation).toBeLessThan(1e-6);
  });

  it('detects position-keyed independent noise', async () => {
    const { analyzeSiblingLayoutCoherence } = await import('./output-noise-checks');
    // Each position shifted independently by small subpixel amounts.
    const positions = [13.32, 50.30, 87.33, 124.29, 161.32, 198.30];
    const analysis = analyzeSiblingLayoutCoherence(positions, 37);
    expect(analysis.suspicious).toBe(true);
    expect(analysis.incoherentPairs).toBeGreaterThanOrEqual(2);
  });

  it('requires at least two incoherent pairs', async () => {
    const { analyzeSiblingLayoutCoherence } = await import('./output-noise-checks');
    const positions = [13.31, 50.31, 87.33, 124.33, 161.33, 198.33];
    const analysis = analyzeSiblingLayoutCoherence(positions, 37);
    // Only the first pair deviates; subsequent differences are exact.
    expect(analysis.suspicious).toBe(false);
  });
});

describe('text metrics coherence analysis', () => {
  it('accepts coherent stock-like probe values', async () => {
    const { analyzeTextMetricsCoherence } = await import('./output-noise-checks');
    const probes = [];
    for (let i = 0; i < 8; i++) {
      const measured = 700 + i * 13.7;
      probes.push({
        measured,
        doubled: 2 * measured + 0.0005,
        laidOut: measured + 0.008,
      });
    }
    const analysis = analyzeTextMetricsCoherence(probes);
    expect(analysis.additivitySuspicious).toBe(false);
    expect(analysis.crossSurfaceSuspicious).toBe(false);
  });

  it('detects content-keyed noise through broken additivity', async () => {
    const { analyzeTextMetricsCoherence } = await import('./output-noise-checks');
    const probes = [];
    for (let i = 0; i < 8; i++) {
      const measured = 700 + i * 13.7;
      probes.push({
        measured,
        // Content-keyed noise: the doubled string gets an independent adjustment.
        doubled: 2 * measured + ((i * 7919) % 100) / 100 * 0.4 + 0.05,
        laidOut: measured + 0.008,
      });
    }
    const analysis = analyzeTextMetricsCoherence(probes);
    expect(analysis.additivityViolations).toBeGreaterThanOrEqual(2);
    expect(analysis.additivitySuspicious).toBe(true);
  });

  it('detects constant-factor measurement noise through layout divergence', async () => {
    const { analyzeTextMetricsCoherence } = await import('./output-noise-checks');
    const probes = [];
    for (let i = 0; i < 8; i++) {
      const natural = 700 + i * 13.7;
      // Constant-factor scaling noise applied only to measureText.
      const measured = natural * 1.005;
      probes.push({
        measured,
        doubled: 2 * measured,
        laidOut: natural,
      });
    }
    const analysis = analyzeTextMetricsCoherence(probes);
    expect(analysis.additivitySuspicious).toBe(false);
    expect(analysis.crossSurfaceViolations).toBeGreaterThanOrEqual(2);
    expect(analysis.crossSurfaceSuspicious).toBe(true);
  });

  it('tolerates isolated single-probe divergence', async () => {
    const { analyzeTextMetricsCoherence } = await import('./output-noise-checks');
    const probes = [];
    for (let i = 0; i < 8; i++) {
      const measured = 700 + i * 13.7;
      probes.push({
        measured,
        doubled: 2 * measured,
        laidOut: measured + (i === 3 ? 0.9 : 0.008),
      });
    }
    const analysis = analyzeTextMetricsCoherence(probes);
    expect(analysis.crossSurfaceViolations).toBe(1);
    expect(analysis.crossSurfaceSuspicious).toBe(false);
  });
});

describe('canvas probe comparison', () => {
  it('reports equality for identical readbacks', async () => {
    const { compareCanvasProbePixels } = await import('./output-noise-checks');
    const a = new Uint8ClampedArray(64 * 64 * 4).fill(128);
    const b = new Uint8ClampedArray(64 * 64 * 4).fill(128);
    const cmp = compareCanvasProbePixels(a, b);
    expect(cmp.equal).toBe(true);
    expect(cmp.diffRatio).toBe(0);
  });

  it('measures broadband divergence ratio', async () => {
    const { compareCanvasProbePixels } = await import('./output-noise-checks');
    const a = new Uint8ClampedArray(64 * 64 * 4).fill(128);
    const b = new Uint8ClampedArray(64 * 64 * 4).fill(128);
    // Noise one channel of every fourth pixel by 1.
    for (let pixel = 0; pixel < 64 * 64; pixel += 4) {
      b[pixel * 4] = 129;
    }
    const cmp = compareCanvasProbePixels(a, b);
    expect(cmp.equal).toBe(false);
    expect(cmp.diffRatio).toBeCloseTo(0.25, 5);
    expect(cmp.maxChannelDelta).toBe(1);
  });
});

describe('translation invariance analysis', () => {
  it('accepts bit-identical tiles', async () => {
    const { analyzeTranslationInvariance } = await import('./output-noise-checks');
    const tile: number[] = [];
    for (let i = 0; i < 16; i++) tile.push(10 + i, 20 + i, 30 + i, 255);
    const analysis = analyzeTranslationInvariance(tile, [...tile]);
    expect(analysis.invariant).toBe(true);
    expect(analysis.differingPixels).toBe(0);
  });

  it('detects position-keyed noise deviations', async () => {
    const { analyzeTranslationInvariance } = await import('./output-noise-checks');
    const tileA: number[] = [];
    for (let i = 0; i < 16; i++) tileA.push(10 + i, 20 + i, 30 + i, 255);
    const tileB = [...tileA];
    tileB[4] = tileA[4] + 1; // one LSB deviation in the green channel of pixel 1
    const analysis = analyzeTranslationInvariance(tileA, tileB);
    expect(analysis.invariant).toBe(false);
    expect(analysis.differingPixels).toBe(1);
    expect(analysis.maxChannelDelta).toBe(1);
    expect(analysis.alphaDifferences).toBe(0);
  });

  it('tracks alpha differences separately', async () => {
    const { analyzeTranslationInvariance } = await import('./output-noise-checks');
    const tileA: number[] = [];
    for (let i = 0; i < 4; i++) tileA.push(100, 100, 100, 255);
    const tileB = [...tileA];
    tileB[3] = 254;
    const analysis = analyzeTranslationInvariance(tileA, tileB);
    expect(analysis.invariant).toBe(false);
    expect(analysis.alphaDifferences).toBe(1);
  });
});

describe('audio pass-through analysis', () => {
  it('accepts bit-exact copies', async () => {
    const { analyzePassthroughSamples } = await import('./output-noise-checks');
    const source = new Float32Array([0.5, -0.25, 0.125, -0.0625, 0.0]);
    const analysis = analyzePassthroughSamples(source, new Float32Array(source));
    expect(analysis.exact).toBe(true);
    expect(analysis.deviatingSamples).toBe(0);
  });

  it('detects sub-ULP-scale injected noise', async () => {
    const { analyzePassthroughSamples } = await import('./output-noise-checks');
    const source = new Float32Array([0.5, -0.25, 0.125, -0.0625]);
    const rendered = new Float32Array(source);
    rendered[1] = source[1] + 5e-6;
    const analysis = analyzePassthroughSamples(source, rendered);
    expect(analysis.exact).toBe(false);
    expect(analysis.deviatingSamples).toBe(1);
    expect(analysis.maxDeviation).toBeGreaterThan(4e-6);
    expect(analysis.maxDeviation).toBeLessThan(6e-6);
  });

  it('rejects length mismatches', async () => {
    const { analyzePassthroughSamples } = await import('./output-noise-checks');
    const source = new Float32Array([0.5, -0.25]);
    const analysis = analyzePassthroughSamples(source, new Float32Array([0.5]));
    expect(analysis.exact).toBe(false);
  });
});
