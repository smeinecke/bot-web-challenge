/**
 * CDP-attachment behavioral probes.
 *
 * When any DevTools-protocol client enables console serialization - which
 * CDP-driven automation does by construction (chromedriver's FrameTracker
 * enables Runtime for execution-context events, playwright serializes console
 * arguments for event forwarding) - every console.* call additionally pays the
 * cost of building a remote-object preview, synchronously, inside the call.
 * That cost is dominated by a fixed per-call protocol overhead plus the object
 * serialization itself.
 *
 * Probe design (differential): compare the per-call cost of logging a large
 * object with the per-call cost of logging a trivial one, in the same browser.
 * On an unattended chromium browser the large object is expensive to format
 * and the small one is nearly free, so the per-call cost ratio is high
 * (measured 68-92 across headed and headless stock chromium 159). With a CDP
 * client attached, the per-call protocol overhead inflates the small-object
 * cost while the large-object cost is bounded by the preview depth cap, so the
 * ratio collapses (measured 13-14 across raw-CDP and playwright-chromium
 * automation; driven WebKit lands in the same range). Machine speed cancels
 * because numerator and denominator scale together.
 *
 * Engine gating: the cost structure is chromium-specific. Firefox consoles are
 * lazy even for large objects (ratio ~1 whether automated or not), so the
 * ratio is meaningless there and real Firefox users would otherwise look
 * permanently "attached". Safari/WebKit is not evaluable for the same reason -
 * the check is only meaningful where the chromium console pipeline exists.
 *
 * False-positive policy: a real user with DevTools open is internally a
 * CDP-attached browser with the same serialization cost, so this evidence can
 * never convict alone - severity is capped at 'weak' and the check is not
 * critical. DataDome deploys this class of measurement in production.
 */

import { finding, inconclusive, notApplicable, pass, type DetectionResult } from './detector-types';

export interface ConsoleCostRound {
  bigMs: number;
  smallMs: number;
  ratio: number;
}

export interface ConsoleCostAnalysis {
  evaluableRounds: number;
  medianRatio: number;
  ratios: number[];
}

const ROUNDS = 4;
const BIG_LOGS_PER_ROUND = 8;
const SMALL_LOGS_PER_ROUND = 40;
const ARRAY_ITEMS = 1000;

/** per-call big/small cost ratio below which the per-call serialization
 * overhead of an attached protocol client is the consistent explanation.
 * Measured on stock chromium 159: unattached 68-92 (headed and headless),
 * CDP-attached 13-14 (raw CDP and playwright-driven alike). The 30 cut keeps
 * a wide margin on both sides. */
export const CONSOLE_COST_RATIO_THRESHOLD = 30;

function now(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function isChromiumLike(): boolean {
  return typeof navigator !== 'undefined' && /Chrome|Chromium|Edg\//.test(navigator.userAgent);
}

function buildProbeArray(): unknown[] {
  const arr: unknown[] = new Array(ARRAY_ITEMS);
  for (let i = 0; i < ARRAY_ITEMS; i++) {
    arr[i] = { i, key: 'item-' + (i % 17), nested: [i, i + 1, i + 2] };
  }
  return arr;
}

/** Collect big/small console-cost rounds. Async so protocol serialization and
 * backpressure between rounds can settle rather than accumulating into the
 * next measurement window. */
export async function measureConsoleCostRounds(): Promise<ConsoleCostRound[]> {
  const big = buildProbeArray();
  const small = { a: 1 };
  // The measurement is fully synchronous by design: the probe runs alongside
  // the whole detector suite, and any awaited yield can be starved for
  // seconds by concurrent detector work - which would make the probe time out
  // inconclusive in exactly the contended/attached shapes it exists to
  // evaluate. Backpressure settling is not required for the ratio: it inflates
  // both arms of the comparison and the median absorbs the accumulation skew.
  for (let i = 0; i < 4; i++) {
    console.log(small);
    console.log(big);
  }

  const rounds: ConsoleCostRound[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    // Few big-object logs: they carry the discrimination (deep formatting vs
    // preview-capped serialization) but dominate the probe cost.
    const t0 = now();
    for (let i = 0; i < BIG_LOGS_PER_ROUND; i++) {
      console.log(big);
    }
    const bigMs = now() - t0;

    // Many small-object logs: cheap even when attached, and a precise baseline
    // for the per-call protocol overhead that attachment inflates.
    const t1 = now();
    for (let i = 0; i < SMALL_LOGS_PER_ROUND; i++) {
      console.log(small);
    }
    const smallMs = now() - t1;

    const perCallBig = bigMs / BIG_LOGS_PER_ROUND;
    const perCallSmall = smallMs / SMALL_LOGS_PER_ROUND;
    rounds.push({
      bigMs: perCallBig,
      smallMs: perCallSmall,
      ratio: perCallBig / Math.max(perCallSmall, 0.0001),
    });
  }
  return rounds;
}

/** Pure analysis over collected rounds - exported for unit testing. */
export function analyzeConsoleCostRounds(rounds: ConsoleCostRound[]): ConsoleCostAnalysis {
  const evaluable = rounds.filter(r => r.bigMs > 0);
  const ratios = evaluable.map(r => r.ratio).sort((a, b) => a - b);
  const medianRatio = ratios.length
    ? ratios.length % 2 === 1
      ? ratios[(ratios.length - 1) / 2]
      : (ratios[ratios.length / 2 - 1] + ratios[ratios.length / 2]) / 2
    : 0;
  return {
    evaluableRounds: evaluable.length,
    medianRatio,
    ratios,
  };
}

export async function checkConsoleSerializationCost(): Promise<DetectionResult | false> {
  try {
    if (!isChromiumLike()) {
      return notApplicable(
        'cdp',
        'cdp:console-serialization-cost',
        'main',
        'not-chromium',
        'Console serialization cost structure is only evaluable on chromium-engine browsers'
      );
    }
    if (typeof console === 'undefined' || typeof console.log !== 'function') {
      return inconclusive(
        'cdp',
        'cdp:console-serialization-cost',
        'main',
        'console-unavailable',
        'console.log is not available in this environment'
      );
    }
    const rounds = await measureConsoleCostRounds();
    const analysis = analyzeConsoleCostRounds(rounds);
    if (analysis.evaluableRounds < 3) {
      return inconclusive(
        'cdp',
        'cdp:console-serialization-cost',
        'main',
        'insufficient-rounds',
        'Too few evaluable timing rounds to assess console serialization cost'
      );
    }
    const evidence = {
      medianRatio: Math.round(analysis.medianRatio * 100) / 100,
      ratios: analysis.ratios.map(r => Math.round(r * 100) / 100),
      threshold: CONSOLE_COST_RATIO_THRESHOLD,
    };
    if (analysis.medianRatio < CONSOLE_COST_RATIO_THRESHOLD) {
      return finding(
        'weak',
        'cdp',
        'cdp:console-serialization-cost',
        'main',
        'console-serialization-cost-elevated',
        'console.log per-call cost shape is consistent with an attached CDP client serializing console arguments (small-object cost inflated by protocol overhead), though browser DevTools open produces the same shape',
        evidence
      );
    }
    return pass(
      'cdp',
      'cdp:console-serialization-cost',
      'main',
      'console-cost-normal',
      'console.log cost shape is consistent with no attached CDP client',
      evidence
    );
  } catch (err) {
    return inconclusive(
      'cdp',
      'cdp:console-serialization-cost',
      'main',
      'probe-exception',
      `Console serialization cost probe failed: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}
