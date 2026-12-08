import { describe, expect, it } from 'vitest';
import {
  analyzeConsoleCostRounds,
  CONSOLE_COST_RATIO_THRESHOLD,
  type ConsoleCostRound,
} from './cdp-attachment-checks';

function round(ratio: number): ConsoleCostRound {
  // big/small ratio: small object cost is the denominator
  return { bigMs: ratio, smallMs: 1, ratio };
}

describe('analyzeConsoleCostRounds', () => {
  it('computes the median big/small cost ratio', () => {
    const analysis = analyzeConsoleCostRounds([
      round(50), round(55), round(60), round(52), round(58),
    ]);
    expect(analysis.medianRatio).toBe(55);
    expect(analysis.evaluableRounds).toBe(5);
  });

  it('handles even round counts with averaged median', () => {
    const analysis = analyzeConsoleCostRounds([
      round(50), round(60), round(54), round(56),
    ]);
    expect(analysis.medianRatio).toBe(55);
  });

  it('separates measured unattached from automation-attached shapes', () => {
    // measured on stock chromium 159: unattached 68-92, attached 13-14
    const unattached = analyzeConsoleCostRounds([
      round(68), round(92), round(75), round(81), round(70),
    ]);
    expect(unattached.medianRatio).toBeGreaterThanOrEqual(CONSOLE_COST_RATIO_THRESHOLD);
    const attached = analyzeConsoleCostRounds([
      round(13), round(14), round(13.5), round(14.2), round(13.8),
    ]);
    expect(attached.medianRatio).toBeLessThan(CONSOLE_COST_RATIO_THRESHOLD);
  });

  it('tolerates single-round noise through the median', () => {
    // one depressed round must not convict an otherwise clean shape
    const analysis = analyzeConsoleCostRounds([
      round(75), round(22), round(80), round(70), round(85),
    ]);
    expect(analysis.medianRatio).toBeGreaterThanOrEqual(CONSOLE_COST_RATIO_THRESHOLD);
  });
});

describe('checkConsoleSerializationCost integration shape', () => {
  it('is not-applicable in jsdom (non-chromium UA)', async () => {
    const { checkConsoleSerializationCost } = await import('./cdp-attachment-checks');
    const result = await checkConsoleSerializationCost();
    expect(result).not.toBe(false);
    if (result === false) return;
    // jsdom UA contains no Chrome token - the engine gate must fire
    expect(result.status).toBe('not-applicable');
    expect(result.reason).toBe('not-chromium');
  }, 15000);

  it('caps severity at weak when firing', async () => {
    // structural invariant: devtools-open real users share the attached shape,
    // so conviction beyond weak must never be possible
    const mod = await import('./cdp-attachment-checks');
    const src = mod.checkConsoleSerializationCost.toString();
    expect(src).not.toContain("'medium'");
    expect(src).not.toContain("'strong'");
  });
});
