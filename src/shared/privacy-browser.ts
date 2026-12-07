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
