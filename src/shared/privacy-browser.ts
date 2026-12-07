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
