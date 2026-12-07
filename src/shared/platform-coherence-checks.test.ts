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
