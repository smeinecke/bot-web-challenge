import { expect, test, type Page } from '@playwright/test';

interface DetectorFindingView {
  status: string;
  severity?: string;
  reason?: string;
  evidence?: Record<string, unknown>;
}

interface ScoringView {
  tests: Record<string, { status: string; findings?: DetectorFindingView[] }>;
  summary: Record<string, unknown>;
}

async function runStaticDetectors(page: Page): Promise<ScoringView> {
  await page.goto('/static.html');
  await page.waitForFunction(
    () => Boolean((window as unknown as { lastStaticScoring?: unknown }).lastStaticScoring),
    undefined,
    { timeout: 20_000 }
  );
  return page.evaluate(() => (window as unknown as { lastStaticScoring: ScoringView }).lastStaticScoring);
}

function findings(scoring: ScoringView, detectorId: string): DetectorFindingView[] {
  return scoring.tests[detectorId]?.findings ?? [];
}

function scoredFindings(scoring: ScoringView, detectorId: string): DetectorFindingView[] {
  return findings(scoring, detectorId).filter(f => f.status === 'finding' && f.severity !== 'info');
}

test.describe('static detector real-browser regression', () => {
  test('clean browsers do not trigger the noise and coherence detectors', async ({ page }) => {
    const scoring = await runStaticDetectors(page);
    const detectorIds = [
      'hasCanvasAvailabilityIssue',
      'hasAudioFingerprintIssue',
      'hasWebGLContextCoherence',
      'hasBrowserAPISurfaceMismatch',
      'hasNavigatorIntegrityViolation',
      'hasRuntimeAPIIntegrityViolation',
      'hasCanvasSolidFillNoise',
      'hasAudioSilenceNoise',
      'hasGeometryReadbackNoise',
      'hasScreenMediaQueryIncoherence',
      'hasStorageQuotaAnomaly',
      'hasNavigationTimingIncoherence',
      'hasSpeechVoiceCoherenceIssue',
      'hasWebGLShaderBackendIncoherence',
      'hasCanvasTranslationIncoherence',
      'hasCanvasRedrawDependence',
      'hasAudioPassthroughNoise',
    ];

    for (const detectorId of detectorIds) {
      expect(scoredFindings(scoring, detectorId), detectorId).toEqual([]);
    }
  });

  test('CDP console serialization cost follows the attachment shape per engine', async ({ page }, testInfo) => {
    const scoring = await runStaticDetectors(page);
    const found = scoredFindings(scoring, 'hasCDPConsoleSerializationCost');
    const results = findings(scoring, 'hasCDPConsoleSerializationCost');
    if (testInfo.project.name.includes('chromium')) {
      // The harness itself is a CDP-attached client: detection must fire here.
      // Clean real-world chromium coverage comes from the unattached margins
      // measured during calibration (medians 53-92, far above threshold).
      expect(found.length).toBeGreaterThan(0);
      expect(found[0].severity).toBe('weak');
    } else {
      // Firefox/WebKit: the cost structure is chromium-specific, the probe is N/A.
      expect(found).toEqual([]);
      expect(results.some(r => r.status === 'not-applicable')).toBe(true);
    }
  });

  test('headless matrix exposes overlay scrollbar shape per platform claim', async ({ page, browserName }) => {
    const scoring = await runStaticDetectors(page);
    const found = scoredFindings(scoring, 'hasScrollbarPlatformIncoherence');
    if (browserName === 'webkit') {
      // Desktop Safari UA claims macOS, where overlay scrollbars are legitimate.
      expect(found).toEqual([]);
    } else {
      // Headless Chromium/Firefox shells render overlay scrollbars even with
      // overflow:scroll forced, contradicting their Windows/Linux UA claims.
      expect(found.length).toBeGreaterThan(0);
      expect(found[0].severity).toBe('weak');
    }
  });

  test('injected canvas and audio noise is detected', async ({ page }) => {
    await page.context().addInitScript(() => {
      let canvasReadCount = 0;
      const canvasProto = CanvasRenderingContext2D.prototype as unknown as Record<string, unknown>;
      const originalGetImageData = canvasProto.getImageData as (...args: unknown[]) => ImageData;
      canvasProto.getImageData = function (...args: unknown[]) {
        const image = originalGetImageData.apply(this, args);
        if (image.data.length > 0) {
          image.data[0] = (image.data[0] + (canvasReadCount++ % 254) + 1) % 256;
        }
        return image;
      };

      let audioReadCount = 0;
      const audioProto = AudioBuffer.prototype as unknown as Record<string, unknown>;
      const originalGetChannelData = audioProto.getChannelData as (channel: number) => Float32Array;
      audioProto.getChannelData = function (channel: number) {
        const data = new Float32Array(originalGetChannelData.call(this, channel));
        if (data.length > 0) {
          data[data.length - 1] += (++audioReadCount % 100) * 0.001;
        }
        return data;
      };
    });

    const scoring = await runStaticDetectors(page);
    const canvas = findings(scoring, 'hasCanvasAvailabilityIssue')[0];
    expect(canvas?.status).toBe('finding');
    expect(canvas?.reason).toBe('nonDeterministicCanvas');
    expect(canvas?.severity).toBe('medium');

    const audio = findings(scoring, 'hasAudioFingerprintIssue')[0];
    expect(audio?.status).toBe('finding');
    expect(audio?.reason).toBe('nonDeterministicAudio');
    expect(audio?.severity).toBe('medium');
  });

  test('an own-data userAgent override is detected', async ({ page, browserName }) => {
    const chromiumUA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    const firefoxUA = 'Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0';
    const spoofedUA = browserName === 'chromium' ? firefoxUA : chromiumUA;

    await page.context().addInitScript((ua) => {
      Object.defineProperty(navigator, 'userAgent', {
        value: ua,
        configurable: true,
      });
    }, spoofedUA);

    const scoring = await runStaticDetectors(page);
    const navigatorFinding = findings(scoring, 'hasNavigatorIntegrityViolation')[0];
    expect(navigatorFinding?.status).toBe('finding');
    expect(navigatorFinding?.reason).toBe('navigator-descriptor-tampering');
    expect(navigatorFinding?.evidence?.ownDataProperties).toContain('userAgent');

    if (browserName !== 'webkit') {
      const surfaceFinding = findings(scoring, 'hasBrowserAPISurfaceMismatch')[0];
      expect(surfaceFinding?.status).toBe('finding');
    }
  });

  test('a WebGL1/WebGL2 vendor mismatch is detected', async ({ page, browserName }) => {
    await page.context().addInitScript(() => {
      if (typeof WebGLRenderingContext !== 'undefined') {
        const proto = WebGLRenderingContext.prototype as unknown as Record<string, unknown>;
        const original = proto.getParameter as (pname: number) => unknown;
        proto.getParameter = function (pname: number) {
          if (pname === 0x9245) return 'Spoofed GPU Vendor';
          return original.call(this, pname);
        };
      }
    });

    const scoring = await runStaticDetectors(page);
    const coherence = findings(scoring, 'hasWebGLContextCoherence')[0];
    if (browserName === 'firefox' && ['webgl-context-missing', 'webgl-info-missing'].includes(coherence?.reason ?? '')) {
      expect(coherence?.status).toBe('not-applicable');
    } else {
      expect(coherence?.status).toBe('finding');
      expect(coherence?.reason).toBe('webgl-vendor-mismatch');
      expect(coherence?.severity).toBe('medium');
    }
  });

  test('deterministic sparse canvas and silence noise is detected', async ({ page }) => {
    await page.context().addInitScript(() => {
      const canvasProto = CanvasRenderingContext2D.prototype as unknown as Record<string, unknown>;
      const originalGetImageData = canvasProto.getImageData as (...args: unknown[]) => ImageData;
      canvasProto.getImageData = function (...args: unknown[]) {
        const image = originalGetImageData.apply(this, args);
        // Deterministic sparse LSB noise: same output on every read, exactly
        // +/-1 in two color channels, alpha untouched.
        for (const byteIndex of [20 * 4, 35 * 4 + 2]) {
          if (byteIndex < image.data.length) {
            image.data[byteIndex] = (image.data[byteIndex] & 0xfe) | ((image.data[byteIndex] & 1) ^ 1);
          }
        }
        return image;
      };

      const audioProto = AudioBuffer.prototype as unknown as Record<string, unknown>;
      const originalGetChannelData = audioProto.getChannelData as (channel: number) => Float32Array;
      audioProto.getChannelData = function (channel: number) {
        const source = originalGetChannelData.call(this, channel);
        const data = new Float32Array(source.length);
        for (let i = 0; i < source.length; i++) {
          data[i] = source[i] + (i % 2 === 0 ? 0.000004 : -0.000004);
        }
        return data;
      };
    });

    const scoring = await runStaticDetectors(page);
    const canvasNoise = findings(scoring, 'hasCanvasSolidFillNoise')
      .find(f => f.reason === 'sparse-unit-readback-noise');
    expect(canvasNoise?.status).toBe('finding');
    expect(canvasNoise?.severity).toBe('medium');

    const audioNoise = findings(scoring, 'hasAudioSilenceNoise')
      .find(f => f.reason === 'broadband-noise-in-digital-silence');
    expect(audioNoise?.status).toBe('finding');
    expect(audioNoise?.severity).toBe('medium');
  });

  test('Brave farbling-shaped canvas and screen noise is nondiscriminative', async ({ page }) => {
    await page.context().addInitScript(() => {
      Object.defineProperty(navigator, 'brave', {
        configurable: true,
        value: { isBrave: async () => true },
      });
      Object.defineProperty(window.screen, 'width', { configurable: true, value: 1234 });
      Object.defineProperty(window.screen, 'height', { configurable: true, value: 789 });

      const canvasProto = CanvasRenderingContext2D.prototype as unknown as Record<string, unknown>;
      const originalGetImageData = canvasProto.getImageData as (...args: unknown[]) => ImageData;
      canvasProto.getImageData = function (...args: unknown[]) {
        const image = originalGetImageData.apply(this, args);
        for (let pixel = 0; pixel < 224 && pixel * 4 + 3 < image.data.length; pixel++) {
          image.data[pixel * 4] += pixel % 2 === 0 ? 1 : -1;
        }
        return image;
      };
    });

    const scoring = await runStaticDetectors(page);
    const canvasNoise = findings(scoring, 'hasCanvasSolidFillNoise')
      .find(f => f.reason === 'brave-farbling-signature');
    expect(canvasNoise?.status).toBe('not-applicable');

    const screenGeometry = findings(scoring, 'hasScreenMediaQueryIncoherence')[0];
    expect(screenGeometry?.status).toBe('not-applicable');
    expect(screenGeometry?.reason).toBe('brave-screen-farbling');
    expect(scoredFindings(scoring, 'hasCanvasSolidFillNoise')).toEqual([]);
    expect(scoredFindings(scoring, 'hasScreenMediaQueryIncoherence')).toEqual([]);
  });

  test('uniform geometry noise and normalized low quota are detected', async ({ page, browserName }) => {
    await page.context().addInitScript(() => {
      const originalGetBoundingClientRect = Element.prototype.getBoundingClientRect;
      Element.prototype.getBoundingClientRect = function () {
        const rect = originalGetBoundingClientRect.call(this);
        return new DOMRect(rect.x + 1 / 64, rect.y + 1 / 64, rect.width, rect.height);
      };

      if (navigator.storage?.estimate) {
        navigator.storage.estimate = async () => ({ quota: 500 * 1024 * 1024, usage: 0 });
      }
    });

    const scoring = await runStaticDetectors(page);
    const geometry = findings(scoring, 'hasGeometryReadbackNoise')
      .find(f => f.reason === 'uniform-subpixel-geometry-shift');
    expect(geometry?.status).toBe('finding');
    expect(geometry?.severity).toBe('medium');

    if (browserName === 'chromium') {
      const quota = findings(scoring, 'hasStorageQuotaAnomaly')
        .find(f => f.reason === 'small-normalized-desktop-quota');
      expect(quota?.status).toBe('finding');
      expect(quota?.severity).toBe('weak');
    }
  });
});
