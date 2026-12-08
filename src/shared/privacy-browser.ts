/** Detection of stock privacy-browser behavior that makes selected probes nondiscriminative. */

interface BraveNavigatorShape {
  brave?: {
    isBrave?: unknown;
  };
  userAgentData?: {
    brands?: Array<{ brand?: string; version?: string }>;
  };
}

/**
 * Whether the current browser identifies itself as Brave through supported web APIs.
 * This is only used to avoid scoring Brave's documented anti-fingerprinting
 * farbling as automation evidence; absence of the API never implies non-Brave.
 */
export function isBravePrivacyBrowser(): boolean {
  const nav = navigator as unknown as BraveNavigatorShape;
  if (typeof nav.brave?.isBrave === 'function') return true;
  return nav.userAgentData?.brands?.some(brand => brand.brand === 'Brave') === true;
}

function isSmallFarblingValue(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 8;
}

/**
 * Whether the current geometry matches Brave's active screen-farbling shape.
 * Brave replaces window position and outer/inner dimension deltas with small
 * per-session values in the range 0-8 when screen fingerprinting protection is
 * active. This requires both Brave self-identification and that geometric
 * signature, so a shields-down or non-farbled Chromium window is unaffected.
 */
export function hasBraveScreenFarblingGeometry(): boolean {
  if (!isBravePrivacyBrowser()) return false;
  const windowX = typeof window.screenX === 'number' ? window.screenX : window.screenLeft;
  const windowY = typeof window.screenY === 'number' ? window.screenY : window.screenTop;
  const widthDelta = window.outerWidth - window.innerWidth;
  const heightDelta = window.outerHeight - window.innerHeight;
  return [windowX, windowY, widthDelta, heightDelta].every(isSmallFarblingValue);
}

/**
 * Whether the environment matches Firefox resistFingerprinting screen spoofing.
 * With RFP active, screen dimensions are not the physical monitor size but each
 * document's own inner window size - so the main window, probe iframes, workers,
 * and popups legitimately observe DIFFERENT screen dimensions. The shape
 * signature is exact equality between screen dimensions and the main window's
 * inner dimensions in a Firefox-engine browser (no userAgentData), which real
 * non-RFP windows essentially never produce because browser chrome always takes
 * space. Non-RFP Firefox reports the physical screen size in every realm, so
 * realm divergence still convicts there.
 */
export function isFirefoxRfpScreenShape(): boolean {
  if (typeof navigator === 'undefined') return false;
  if ((navigator as { userAgentData?: unknown }).userAgentData) return false;
  if (!/Firefox\/|Gecko\/\d+/.test(navigator.userAgent)) return false;
  return (
    window.screen.width === window.innerWidth &&
    window.screen.height === window.innerHeight &&
    window.innerWidth > 0 &&
    window.innerHeight > 0
  );
}
