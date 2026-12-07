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
