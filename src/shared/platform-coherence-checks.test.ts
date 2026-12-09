import { afterEach, describe, expect, it } from 'vitest';
import {
  analyzeNavigationTimingShape,
  checkScreenMediaGeometryCoherence,
  checkStorageQuotaCoherence,
} from './platform-coherence-checks';

describe('platform coherence checks', () => {
  const originalMatchMedia = window.matchMedia;
  const originalScreenWidth = Object.getOwnPropertyDescriptor(window.screen, 'width');
  const originalScreenHeight = Object.getOwnPropertyDescriptor(window.screen, 'height');

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    if (originalScreenWidth) Object.defineProperty(window.screen, 'width', originalScreenWidth);
    if (originalScreenHeight) Object.defineProperty(window.screen, 'height', originalScreenHeight);
  });

  it('identifies the zero-DNS plus connect-gap proxy timing shape', () => {
    const result = analyzeNavigationTimingShape({
      fetchStart: 3.4,
      domainLookupStart: 3.4,
      domainLookupEnd: 3.4,
      connectStart: 4.6,
      connectEnd: 21.2,
    }, 'example.com');
    expect(result.applicable).toBe(true);
    if (result.applicable) {
      expect(result.suspicious).toBe(true);
      expect(result.reason).toBe('zero-dns-with-connect-gap');
    }
  });

  it('accepts direct positive-DNS first-contact timing', () => {
    const result = analyzeNavigationTimingShape({
      fetchStart: 3,
      domainLookupStart: 3,
      domainLookupEnd: 3.8,
      connectStart: 3.8,
      connectEnd: 13,
    }, 'example.com');
    expect(result.applicable).toBe(true);
    if (result.applicable) expect(result.suspicious).toBe(false);
  });

  it('does not evaluate reused connections or loopback hosts', () => {
    expect(analyzeNavigationTimingShape({
      fetchStart: 5, domainLookupStart: 5, domainLookupEnd: 5, connectStart: 5, connectEnd: 5,
    }, 'example.com').applicable).toBe(false);
    expect(analyzeNavigationTimingShape({
      fetchStart: 5, domainLookupStart: 5, domainLookupEnd: 5, connectStart: 6, connectEnd: 8,
    }, '127.0.0.1').applicable).toBe(false);
  });


  it('classifies impossible negative navigation timing phases', () => {
    const result = analyzeNavigationTimingShape({
      fetchStart: 5,
      domainLookupStart: 5,
      domainLookupEnd: 5,
      connectStart: 8,
      connectEnd: 7.5,
    }, 'example.com');
    expect(result.applicable).toBe(true);
    if (result.applicable) {
      expect(result.suspicious).toBe(true);
      expect(result.reason).toBe('negative-timing-phase');
    }
  });

  it('detects a screen/media-query geometry mismatch', () => {
    Object.defineProperty(window.screen, 'width', { value: 1920, configurable: true });
    Object.defineProperty(window.screen, 'height', { value: 1080, configurable: true });
    window.matchMedia = ((query: string) => ({
      matches: !query.includes('device-width') && !query.includes('device-height'),
      media: query,
    })) as typeof window.matchMedia;
    const result = checkScreenMediaGeometryCoherence();
    expect(result.status).toBe('finding');
    expect(result.reason).toBe('device-media-query-mismatch');
    expect(result.severity).toBe('medium');
  });

  it('treats screen/media mismatch as nondiscriminative in Brave', () => {
    Object.defineProperty(window.screen, 'width', { value: 1920, configurable: true });
    Object.defineProperty(window.screen, 'height', { value: 1080, configurable: true });
    Object.defineProperty(navigator, 'brave', {
      configurable: true,
      value: { isBrave: async () => true },
    });
    window.matchMedia = ((query: string) => ({
      matches: !query.includes('device-width') && !query.includes('device-height'),
      media: query,
    })) as typeof window.matchMedia;

    try {
      const result = checkScreenMediaGeometryCoherence();
      expect(result.status).toBe('not-applicable');
      expect(result.reason).toBe('brave-screen-farbling');
    } finally {
      delete (navigator as unknown as { brave?: unknown }).brave;
    }
  });

  it('flags only unusually small desktop Chromium quotas', async () => {
    const storageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage');
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
    });

    try {
      Object.defineProperty(navigator, 'storage', {
        configurable: true,
        value: { estimate: async () => ({ quota: 500 * 1024 * 1024, usage: 0 }) },
      });

      const small = await checkStorageQuotaCoherence();
      expect(small.status).toBe('finding');
      expect(small.severity).toBe('weak');
      expect(small.reason).toBe('small-normalized-desktop-quota');

      Object.defineProperty(navigator, 'storage', {
        configurable: true,
        value: { estimate: async () => ({ quota: 20 * 1024 * 1024 * 1024, usage: 0 }) },
      });
      const normal = await checkStorageQuotaCoherence();
      expect(normal.status).toBe('passed');
    } finally {
      // Both properties were installed as configurable own properties. Deleting
      // them restores the prototype UA getter and any non-own storage implementation.
      delete (navigator as unknown as { userAgent?: string }).userAgent;
      if (storageDescriptor) Object.defineProperty(navigator, 'storage', storageDescriptor);
      else delete (navigator as unknown as { storage?: unknown }).storage;
    }
  });
});

describe('popup geometry coherence analysis', () => {
  const base = {
    innerWidth: 1000, innerHeight: 700, outerWidth: 1016, outerHeight: 787,
    screenWidth: 1920, screenHeight: 1080, availWidth: 1920, availHeight: 1032,
  };

  it('accepts coherent popup geometry', async () => {
    const { analyzePopupGeometryCoherence } = await import('./platform-coherence-checks');
    const popup = { ...base, innerWidth: 420, innerHeight: 233, outerWidth: 420, outerHeight: 320 };
    const result = analyzePopupGeometryCoherence(base, popup, { width: 420, height: 320 });
    expect(result.reasons).toEqual([]);
  });

  it('flags avail exceeding screen as impossible geometry', async () => {
    const { analyzePopupGeometryCoherence } = await import('./platform-coherence-checks');
    const popup = { ...base, availWidth: 1920, availHeight: 1053, screenWidth: 800, screenHeight: 600, innerWidth: 800, innerHeight: 600, outerWidth: 800, outerHeight: 600 };
    const result = analyzePopupGeometryCoherence(base, popup, { width: 420, height: 320 });
    expect(result.reasons).toContain('popup-avail-exceeds-screen');
    expect(result.strongest).toBe('medium');
  });

  it('flags the 800x600 headless default popup shape', async () => {
    const { analyzePopupGeometryCoherence } = await import('./platform-coherence-checks');
    const popup = { ...base, innerWidth: 800, innerHeight: 457, outerWidth: 800, outerHeight: 600 };
    const result = analyzePopupGeometryCoherence(base, popup, { width: 420, height: 320 });
    expect(result.reasons).toContain('popup-default-headless-size');
    expect(result.strongest).toBe('medium');
  });

  it('flags large browser-chrome deduction mismatches', async () => {
    const { analyzePopupGeometryCoherence } = await import('./platform-coherence-checks');
    const cdpMain = { ...base, innerHeight: 787, outerHeight: 787 };
    const popup = { ...base, innerWidth: 420, innerHeight: 177, outerWidth: 420, outerHeight: 320 };
    const result = analyzePopupGeometryCoherence(cdpMain, popup, { width: 420, height: 320 });
    expect(result.reasons).toContain('popup-chrome-deduction-mismatch');
  });

  it('does not flag a full window versus a stripped real popup deduction', async () => {
    const { analyzePopupGeometryCoherence } = await import('./platform-coherence-checks');
    // Live-report regression: stock Chrome full window (129px of chrome) versus
    // a stripped real popup (35px title-bar-only chrome). Both are positive
    // real window-manager chrome values - only near-zero shapes are evidence.
    const main = { ...base, innerHeight: 1092, outerHeight: 1221 };
    const popup = { ...base, innerWidth: 420, innerHeight: 319, outerWidth: 420, outerHeight: 354 };
    const result = analyzePopupGeometryCoherence(main, popup, { width: 420, height: 320 });
    expect(result.reasons).not.toContain('popup-chrome-deduction-mismatch');
  });

  it('tolerates small deduction differences like bookmark-bar variance', async () => {
    const { analyzePopupGeometryCoherence } = await import('./platform-coherence-checks');
    const popup = { ...base, innerWidth: 420, innerHeight: 261, outerWidth: 420, outerHeight: 320 };
    const result = analyzePopupGeometryCoherence(base, popup, { width: 420, height: 320 });
    expect(result.reasons).toEqual([]);
  });
});

describe('analyzeScrollbarCoherence', () => {
  it('flags overlay scrollbars on a Windows claim', async () => {
    const { analyzeScrollbarCoherence } = await import('./platform-coherence-checks');
    const r = analyzeScrollbarCoherence(0, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
    expect(r.isFinding).toBe(true);
    expect(r.reason).toBe('overlay-scrollbar-on-windows-claim');
    expect(r.claim).toBe('windows');
  });

  it('flags overlay scrollbars on a desktop Linux claim', async () => {
    const { analyzeScrollbarCoherence } = await import('./platform-coherence-checks');
    const r = analyzeScrollbarCoherence(0, 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
    expect(r.isFinding).toBe(true);
    expect(r.reason).toBe('overlay-scrollbar-on-linux-claim');
  });

  it('does not flag overlay scrollbars on macOS, mobile, or ChromeOS claims', async () => {
    const { analyzeScrollbarCoherence } = await import('./platform-coherence-checks');
    for (const ua of [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    ]) {
      expect(analyzeScrollbarCoherence(0, ua).isFinding, ua).toBe(false);
    }
  });

  it('does not flag classic scrollbars on any claim', async () => {
    const { analyzeScrollbarCoherence } = await import('./platform-coherence-checks');
    const r = analyzeScrollbarCoherence(15, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
    expect(r.isFinding).toBe(false);
    expect(r.reason).toBe('classic-scrollbar-present');
    // Classic width on a macOS claim is legitimate too (mouse attached / always-show setting)
    expect(analyzeScrollbarCoherence(15, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15').isFinding).toBe(false);
  });
});
