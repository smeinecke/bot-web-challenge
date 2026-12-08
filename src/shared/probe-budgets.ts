/**
 * Shared probe abortion budgets.
 *
 * These budgets are abortion limits, not detection signals: a probe that
 * exceeds its budget is reported as inconclusive and never produces a
 * finding, so no automation can evade detection by being slow. Under-sizing
 * them therefore only blinds the detector - on contended or low-end devices
 * (and on software-GL environments, where renderer/worker spawn and
 * software rasterization are inherently slow) an undersized budget makes
 * critical CDP/cross-realm probes systematically inconclusive, which both
 * loses real-world detection coverage and flips verdicts to 'unknown' for
 * ordinary users on slow machines. The budgets are sized generously for the
 * worst realistic environment; probes that complete normally return
 * immediately regardless, so the common-case wall time is unaffected.
 */

/**
 * Heavy realm probes: spawn a renderer context (iframe, worker, shared
 * worker) whose probe payload may initialize software-GL rasterization.
 * Spawning plus initialization can take several seconds on contended or
 * low-end hardware.
 */
export const REALM_PROBE_TIMEOUT_MS = 6000;

/**
 * Light realm probes: clock/timing measurements without GL or canvas
 * initialization. These are intrinsically fast even on slow hardware, and
 * timing checks collect realms serially, so the budget stays tight to keep
 * the serial worst case bounded.
 */
export const LIGHT_REALM_PROBE_TIMEOUT_MS = 2000;
