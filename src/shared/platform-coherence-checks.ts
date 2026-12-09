/**
 * Platform and network-adjacent coherence checks.
 *
 * These detectors do not assume that proxies, privacy tooling, small disks, or
 * unusual platforms are inherently malicious. They only report conservative
 * weak/medium evidence when mutually related browser surfaces contradict one
 * another or match an environment-cloaking shape that is uncommon on a normal
 * desktop browser.
 */
import {
  finding,
  inconclusive,
  notApplicable,
  pass,
  type DetectionResult,
} from './detector-types';
import { isBravePrivacyBrowser, isFirefoxRfpScreenShape } from './privacy-browser';
import { compareCanvasProbePixels, renderCanvasProbePixels } from './output-noise-checks';

function isMobileUA(ua: string): boolean {
  return /Mobile|Android|iPhone|iPad|iPod/.test(ua);
}

function formatCssPx(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

function mediaDeviceDimensionMatches(feature: 'width' | 'height', value: number): boolean {
  const cssValue = formatCssPx(value);
  const exact = window.matchMedia(`(device-${feature}: ${cssValue}px)`).matches;
  if (exact) return true;

  // Fractional screen dimensions can occur with zoomed Firefox sessions. A
  // narrow min/max interval avoids treating representational rounding as a
  // mismatch while still catching independently spoofed surfaces.
  const lower = formatCssPx(value - 0.01);
  const upper = formatCssPx(value + 0.01);
  return (
    window.matchMedia(`(min-device-${feature}: ${lower}px)`).matches &&
    window.matchMedia(`(max-device-${feature}: ${upper}px)`).matches
  );
}

/** Compare screen.width/height with their CSS device-width/height media features. */
export function checkScreenMediaGeometryCoherence(): DetectionResult {
  const artifactId = 'screen:media-geometry-coherence';
  if (typeof window.matchMedia !== 'function') {
    return notApplicable(
      'browser-integrity',
      artifactId,
      'main',
      'match-media-missing',
      'matchMedia is not available for screen geometry comparison'
    );
  }

  if (isMobileUA(navigator.userAgent || '')) {
    return notApplicable(
      'browser-integrity',
      artifactId,
      'main',
      'mobile-user-agent',
      'Screen/media geometry coherence is not evaluated for mobile User-Agents'
    );
  }

  const width = window.screen?.width;
  const height = window.screen?.height;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return notApplicable(
      'browser-integrity',
      artifactId,
      'main',
      'screen-dimensions-unavailable',
      'Screen dimensions are unavailable for media-query comparison'
    );
  }

  try {
    const issues: string[] = [];
    if (!mediaDeviceDimensionMatches('width', width)) issues.push('deviceWidthMismatch');
    if (!mediaDeviceDimensionMatches('height', height)) issues.push('deviceHeightMismatch');

    if (issues.length > 0) {
      if (isBravePrivacyBrowser()) {
        return notApplicable(
          'browser-integrity',
          artifactId,
          'main',
          'brave-screen-farbling',
          'Brave screen farbling can intentionally make screen dimensions differ from device media features'
        );
      }
      const result = finding(
        'medium',
        'browser-integrity',
        artifactId,
        'main',
        'device-media-query-mismatch',
        'screen.width/height do not match the corresponding CSS device-width/device-height media features',
        {
          issues,
          screenWidth: width,
          screenHeight: height,
        }
      );
      result.evidenceFamily = 'browser-identity-spoofing';
      return result;
    }

    return pass(
      'browser-integrity',
      artifactId,
      'main',
      'media-geometry-coherent',
      'CSS device-width/device-height media features are coherent with screen dimensions'
    );
  } catch (e) {
    return inconclusive(
      'browser-integrity',
      artifactId,
      'main',
      'media-geometry-inspection-error',
      `Screen/media geometry inspection failed: ${(e as Error).message}`
    );
  }
}

function isDesktopChromiumUA(ua: string): boolean {
  return /Chrome|Chromium|Edg\//.test(ua) && !isMobileUA(ua);
}

/**
 * Look for unusually small Chromium desktop storage quotas. Normal desktop
 * Chrome quotas are disk-derived and usually multiple GiB. Very small values
 * can occur on genuinely constrained systems, so this is deliberately weak.
 */
export async function checkStorageQuotaCoherence(): Promise<DetectionResult> {
  const artifactId = 'storage:quota-anomaly';
  if (!navigator.storage || typeof navigator.storage.estimate !== 'function') {
    return notApplicable(
      'environment',
      artifactId,
      'main',
      'storage-estimate-missing',
      'navigator.storage.estimate is not available in this environment'
    );
  }

  const ua = navigator.userAgent || '';
  if (!isDesktopChromiumUA(ua)) {
    return notApplicable(
      'environment',
      artifactId,
      'main',
      'non-chromium-or-mobile',
      'Storage quota heuristics are only applied to desktop Chromium User-Agents'
    );
  }

  try {
    const estimate = await navigator.storage.estimate();
    const quota = estimate.quota;
    if (typeof quota !== 'number' || !Number.isFinite(quota) || quota <= 0) {
      return notApplicable(
        'environment',
        artifactId,
        'main',
        'quota-unavailable',
        'Storage quota is unavailable or non-positive in this environment'
      );
    }

    const oneGiB = 1024 * 1024 * 1024;
    if (quota < oneGiB) {
      const quotaMiB = quota / (1024 * 1024);
      return finding(
        'weak',
        'environment',
        artifactId,
        'main',
        quotaMiB <= 600 ? 'small-normalized-desktop-quota' : 'low-desktop-quota',
        `Desktop Chromium storage quota is unusually small (${quotaMiB.toFixed(1)} MiB)`,
        {
          quota,
          quotaMiB: Math.round(quotaMiB * 10) / 10,
          usage: estimate.usage,
          smallDiskOrPrivacyModePossible: true,
        }
      );
    }

    return pass(
      'environment',
      artifactId,
      'main',
      'quota-in-desktop-range',
      'Storage quota is within the usual desktop Chromium range'
    );
  } catch (e) {
    return inconclusive(
      'environment',
      artifactId,
      'main',
      'storage-estimate-error',
      `Storage quota inspection failed: ${(e as Error).message}`
    );
  }
}

export interface NavigationTimingShapeInput {
  fetchStart: number;
  domainLookupStart: number;
  domainLookupEnd: number;
  connectStart: number;
  connectEnd: number;
}

export type NavigationTimingAssessment =
  | {
      applicable: false;
      reason: string;
    }
  | {
      applicable: true;
      suspicious: boolean;
      reason: string;
      dnsDurationMs: number;
      dnsToConnectGapMs: number;
      connectDurationMs: number;
    };

function isLoopbackOrIPLiteralHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.includes(':') ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)
  );
}

/**
 * Classify the structural shape of navigation timing.
 *
 * The narrow proxy-like signature is: a fresh connection (positive connect
 * duration), no recorded DNS phase, and a positive gap between DNS end and
 * connect start. Direct first-contact navigations normally have positive DNS
 * and connectStart equal to domainLookupEnd; reused/collapsed connections do
 * not satisfy the fresh-connect precondition.
 */
export function analyzeNavigationTimingShape(
  timing: NavigationTimingShapeInput,
  hostname: string
): NavigationTimingAssessment {
  if (isLoopbackOrIPLiteralHost(hostname)) {
    return { applicable: false, reason: 'loopback-or-ip-literal' };
  }

  const values = [
    timing.fetchStart,
    timing.domainLookupStart,
    timing.domainLookupEnd,
    timing.connectStart,
    timing.connectEnd,
  ];
  if (values.some(v => typeof v !== 'number' || !Number.isFinite(v))) {
    return { applicable: false, reason: 'timing-fields-unavailable' };
  }
  if (timing.domainLookupStart === 0 || timing.domainLookupEnd === 0 || timing.connectStart === 0 || timing.connectEnd === 0) {
    return { applicable: false, reason: 'timing-fields-zeroed-or-missing' };
  }

  const dnsDurationMs = timing.domainLookupEnd - timing.domainLookupStart;
  const dnsToConnectGapMs = timing.connectStart - timing.domainLookupEnd;
  const connectDurationMs = timing.connectEnd - timing.connectStart;
  const epsilonMs = 0.051;

  if (dnsDurationMs < -0.2 || dnsToConnectGapMs < -0.2 || connectDurationMs < -0.2) {
    return {
      applicable: true,
      suspicious: true,
      reason: 'negative-timing-phase',
      dnsDurationMs,
      dnsToConnectGapMs,
      connectDurationMs,
    };
  }

  if (connectDurationMs <= epsilonMs) {
    return { applicable: false, reason: 'connection-reused-or-collapsed' };
  }

  if (dnsDurationMs <= epsilonMs && dnsToConnectGapMs >= 0.15) {
    return {
      applicable: true,
      suspicious: true,
      reason: 'zero-dns-with-connect-gap',
      dnsDurationMs,
      dnsToConnectGapMs,
      connectDurationMs,
    };
  }

  return {
    applicable: true,
    suspicious: false,
    reason: 'navigation-timing-coherent',
    dnsDurationMs,
    dnsToConnectGapMs,
    connectDurationMs,
  };
}

/** Inspect the current navigation timing for a structural proxy-like signature. */
export function checkNavigationTimingCoherence(): DetectionResult {
  const artifactId = 'network:navigation-timing-proxy-signature';
  if (!performance || typeof performance.getEntriesByType !== 'function') {
    return notApplicable(
      'environment',
      artifactId,
      'main',
      'performance-timing-missing',
      'Performance timing entries are not available'
    );
  }

  try {
    const entries = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    const timing = entries[0];
    if (!timing) {
      return notApplicable(
        'environment',
        artifactId,
        'main',
        'navigation-entry-missing',
        'No navigation timing entry is available'
      );
    }

    const assessment = analyzeNavigationTimingShape(timing, window.location.hostname);
    if (!assessment.applicable) {
      return notApplicable(
        'environment',
        artifactId,
        'main',
        assessment.reason,
        'Navigation timing shape is not discriminative in this environment'
      );
    }

    const evidence = {
      dnsDurationMs: assessment.dnsDurationMs,
      dnsToConnectGapMs: assessment.dnsToConnectGapMs,
      connectDurationMs: assessment.connectDurationMs,
    };

    if (assessment.suspicious) {
      return finding(
        'weak',
        'environment',
        artifactId,
        'main',
        assessment.reason,
        'Navigation timing has a proxy-like zero-DNS/connect-phase structure',
        evidence
      );
    }

    return pass(
      'environment',
      artifactId,
      'main',
      assessment.reason,
      'Navigation timing phases are structurally coherent'
    );
  } catch (e) {
    return inconclusive(
      'environment',
      artifactId,
      'main',
      'navigation-timing-inspection-error',
      `Navigation timing inspection failed: ${(e as Error).message}`
    );
  }
}

function claimsWindowsOrMacDesktop(ua: string): boolean {
  if (isMobileUA(ua)) return false;
  return /Windows NT/.test(ua) || /Macintosh|Mac OS X/.test(ua);
}

async function waitForSpeechVoices(timeoutMs = 1000): Promise<SpeechSynthesisVoice[]> {
  const synth = window.speechSynthesis;
  const initial = synth.getVoices();
  if (initial.length > 0) return initial;

  return new Promise((resolve) => {
    let done = false;
    let interval: ReturnType<typeof setInterval> | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;

    const finish = () => {
      if (done) return;
      done = true;
      if (interval) clearInterval(interval);
      if (timeout) clearTimeout(timeout);
      synth.removeEventListener('voiceschanged', finish);
      resolve(synth.getVoices());
    };

    synth.addEventListener('voiceschanged', finish);
    interval = setInterval(() => {
      if (synth.getVoices().length > 0) finish();
    }, 100);
    timeout = setTimeout(finish, timeoutMs);
  });
}

/**
 * Check speech-voice inventory for platform coherence. This is intentionally
 * limited to desktop Windows/macOS UA claims where a completely empty inventory
 * is uncommon. Voice customization and platform differences make anything
 * beyond the empty-inventory contradiction unreliable.
 */
export async function checkSpeechVoiceCoherence(): Promise<DetectionResult> {
  const artifactId = 'speech-voices:platform-coherence';
  const ua = navigator.userAgent || '';
  if (!claimsWindowsOrMacDesktop(ua)) {
    return notApplicable(
      'browser-integrity',
      artifactId,
      'main',
      'platform-not-applicable',
      'Speech voice coherence is only evaluated for desktop Windows/macOS User-Agents'
    );
  }

  if (!('speechSynthesis' in window) || typeof window.speechSynthesis?.getVoices !== 'function') {
    return notApplicable(
      'browser-integrity',
      artifactId,
      'main',
      'speech-synthesis-missing',
      'SpeechSynthesis API is not available in this environment'
    );
  }

  try {
    const voices = await waitForSpeechVoices();
    if (voices.length === 0) {
      const result = finding(
        'info',
        'browser-integrity',
        artifactId,
        'main',
        'platform-voices-missing',
        'Desktop Windows/macOS User-Agent but the speech-voice inventory is empty',
        {
          claimedPlatform: /Windows NT/.test(ua) ? 'windows' : 'macos',
          voiceCount: 0,
        }
      );
      result.evidenceFamily = 'browser-identity-spoofing';
      return result;
    }

    return pass(
      'browser-integrity',
      artifactId,
      'main',
      'platform-voices-present',
      'Speech-voice inventory is present for the claimed desktop platform'
    );
  } catch (e) {
    return inconclusive(
      'browser-integrity',
      artifactId,
      'main',
      'speech-voice-inspection-error',
      `Speech voice inspection failed: ${(e as Error).message}`
    );
  }
}

/* --------------------------------------------------------------------------
 * Popup/new-target geometry coherence
 *
 * CDP viewport emulation is per-target: automation toolchains override the
 * controlled page's metrics, but a popup opened with window.open is a new
 * target that never receives the override. Native stealth patches cover this,
 * but unpatched CDP automation - the common case - exposes the natural
 * headless fiction in the popup: an 800x600 default screen/outer shape,
 * ignored size features, impossible avail geometry, or a browser-chrome
 * deduction inconsistent with the controlled main window.
 * ------------------------------------------------------------------------ */

interface PopupGeometrySnapshot {
  innerWidth: number;
  innerHeight: number;
  outerWidth: number;
  outerHeight: number;
  screenWidth: number;
  screenHeight: number;
  availWidth: number;
  availHeight: number;
}

function snapshotGeometry(win: Window): PopupGeometrySnapshot {
  return {
    innerWidth: win.innerWidth,
    innerHeight: win.innerHeight,
    outerWidth: win.outerWidth,
    outerHeight: win.outerHeight,
    screenWidth: win.screen.width,
    screenHeight: win.screen.height,
    availWidth: win.screen.availWidth,
    availHeight: win.screen.availHeight,
  };
}

export function analyzePopupGeometryCoherence(
  main: PopupGeometrySnapshot,
  popup: PopupGeometrySnapshot,
  requested: { width: number; height: number }
): { reasons: string[]; strongest: 'medium' | 'weak' | null; notes: Record<string, unknown> } {
  const reasons: string[] = [];
  let strongest: 'medium' | 'weak' | null = null;
  const notes: Record<string, unknown> = {};
  const escalate = (severity: 'medium' | 'weak') => {
    if (severity === 'medium' || strongest === null) strongest = severity === 'medium' ? 'medium' : strongest ?? severity;
    if (severity === 'medium') strongest = 'medium';
  };

  if (popup.availWidth > popup.screenWidth || popup.availHeight > popup.screenHeight) {
    reasons.push('popup-avail-exceeds-screen');
    escalate('medium');
  }

  // Firefox resistFingerprinting reports each window's own inner size as its
  // screen dimensions, so a popup legitimately sees a different "screen" than
  // the main window there - per-window divergence is not manipulation.
  if (
    (popup.screenWidth !== main.screenWidth || popup.screenHeight !== main.screenHeight) &&
    !isFirefoxRfpScreenShape()
  ) {
    reasons.push('popup-screen-dimensions-differ');
    escalate('weak');
    notes.mainScreen = `${main.screenWidth}x${main.screenHeight}`;
    notes.popupScreen = `${popup.screenWidth}x${popup.screenHeight}`;
  }

  // The headless default fiction: a sized popup request is ignored and the new
  // target reports exactly 800x600 outer dimensions.
  if (
    popup.outerWidth === 800 &&
    popup.outerHeight === 600 &&
    (requested.width !== 800 || requested.height !== 600) &&
    (main.screenWidth > 800 || main.screenHeight > 600)
  ) {
    reasons.push('popup-default-headless-size');
    escalate('medium');
  }

  const mainChromeY = main.outerHeight - main.innerHeight;
  const popupChromeY = popup.outerHeight - popup.innerHeight;
  notes.mainBrowserChromeY = mainChromeY;
  notes.popupBrowserChromeY = popupChromeY;
  // Real popups legitimately have much less chrome than full windows - a
  // stripped popup shows only a title bar (~25-40px) while the main window
  // carries title + tab strip + toolbar (~100-150px) - so a mere deduction
  // difference is not evidence. The CDP-override shape is different: the
  // overridden target renders as if chromeless (deduction near zero, which no
  // real windowed browser produces) while the other target keeps its natural
  // deduction. Only that asymmetric near-zero shape is evidence.
  if (
    mainChromeY >= 0 &&
    popupChromeY >= 0 &&
    Math.min(mainChromeY, popupChromeY) < 20 &&
    Math.max(mainChromeY, popupChromeY) >= 60
  ) {
    reasons.push('popup-chrome-deduction-mismatch');
    escalate('weak');
  }

  return { reasons, strongest, notes };
}

/**
 * Open a small probe popup, compare its geometry surfaces with the main
 * window, and close it immediately. Popup blockers or missing transient
 * activation make the probe not applicable rather than a pass.
 */
export async function checkPopupGeometryCoherence(): Promise<DetectionResult> {
  const artifactId = 'window:popup-geometry-coherence';
  if (typeof window.open !== 'function') {
    return notApplicable(
      'environment',
      artifactId,
      'main',
      'window-open-missing',
      'window.open is not available for the popup geometry probe'
    );
  }
  if (isMobileUA(navigator.userAgent || '')) {
    return notApplicable(
      'environment',
      artifactId,
      'main',
      'mobile-popup-not-meaningful',
      'Popup geometry coherence is only evaluated for desktop-class browsers'
    );
  }

  const requested = { width: 420, height: 320 };
  let popup: Window | null = null;
  try {
    popup = window.open('about:blank', '_blank', `width=${requested.width},height=${requested.height},left=60,top=60`);
  } catch {
    return inconclusive(
      'environment',
      artifactId,
      'main',
      'popup-open-error',
      'window.open threw while probing popup geometry'
    );
  }

  if (!popup) {
    return notApplicable(
      'environment',
      artifactId,
      'main',
      'popup-blocked',
      'Popup was blocked, so cross-target geometry cannot be compared'
    );
  }

  try {
    await new Promise(resolve => setTimeout(resolve, 150));
    if (popup.closed) {
      return inconclusive(
        'environment',
        artifactId,
        'main',
        'popup-closed-early',
        'Probe popup closed before geometry could be measured'
      );
    }

    const main = snapshotGeometry(window);
    const popupSnap = snapshotGeometry(popup);
    const analysis = analyzePopupGeometryCoherence(main, popupSnap, requested);
    const evidence = {
      requested,
      main,
      popup: popupSnap,
      ...analysis.notes,
    };

    // Cross-target output comparison: per-target fingerprint noise seeds
    // diverge even when geometry is coherent, while stock browsers render
    // identical output in every window of the same browser instance.
    let canvasComparison: ReturnType<typeof compareCanvasProbePixels> | null = null;
    try {
      const mainPixels = renderCanvasProbePixels(document);
      const popupPixels = popup.document ? renderCanvasProbePixels(popup.document) : null;
      if (mainPixels && popupPixels) {
        canvasComparison = compareCanvasProbePixels(mainPixels, popupPixels);
      }
    } catch {
      canvasComparison = null;
    }

    const reasons = [...analysis.reasons];
    let strongest = analysis.strongest;
    if (canvasComparison && !canvasComparison.equal) {
      // Tiny localized diffs can reflect per-monitor font rasterization in
      // mixed-DPI setups; broadband divergence cannot.
      if (canvasComparison.diffRatio > 0.02) {
        reasons.push('popup-canvas-output-diverges');
        strongest = 'medium';
      }
    }

    if (reasons.length > 0) {
      return finding(
        strongest ?? 'weak',
        'environment',
        artifactId,
        'main',
        reasons[0],
        `Popup window contradicts the main window or physical possibility: ${reasons.join(', ')}`,
        {
          ...evidence,
          reasons,
          canvas: canvasComparison
            ? {
                equal: canvasComparison.equal,
                diffRatio: canvasComparison.diffRatio,
                differingPixels: canvasComparison.differingPixels,
                maxChannelDelta: canvasComparison.maxChannelDelta,
              }
            : 'unavailable',
        }
      );
    }

    return pass(
      'environment',
      artifactId,
      'main',
      'popup-geometry-coherent',
      'Popup window geometry and rendering output are coherent with the main window',
      {
        ...evidence,
        canvas: canvasComparison
          ? {
              equal: canvasComparison.equal,
              diffRatio: canvasComparison.diffRatio,
              differingPixels: canvasComparison.differingPixels,
              maxChannelDelta: canvasComparison.maxChannelDelta,
            }
          : 'unavailable',
      }
    );
  } catch (e) {
    return inconclusive(
      'environment',
      artifactId,
      'main',
      'popup-probe-error',
      `Popup geometry probe failed: ${(e as Error).message}`
    );
  } finally {
    try {
      if (!popup.closed) popup.close();
    } catch {
      // Closing is best-effort.
    }
  }
}

export type ScrollbarPlatformClaim =
  | 'windows'
  | 'macos'
  | 'linux'
  | 'android'
  | 'ios'
  | 'cros'
  | 'unknown';

/** Parse the operating-system claim relevant for scrollbar-shape coherence. */
export function parseScrollbarPlatformClaim(ua: string): ScrollbarPlatformClaim {
  if (/Windows NT/.test(ua)) return 'windows';
  if (/CrOS/.test(ua)) return 'cros';
  if (/Android/.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/.test(ua)) return 'ios';
  if (/Macintosh|Mac OS X/.test(ua)) return 'macos';
  if (/X11|Linux/.test(ua)) return 'linux';
  return 'unknown';
}

/**
 * Analyze measured scrollbar layout width against the platform claim.
 *
 * Classic scrollbars consume layout width (typically 10-20 CSS px); overlay
 * scrollbars consume none. Overlay scrollbars are a legitimate shape only on
 * macOS, mobile platforms, and ChromeOS. A Windows or desktop-Linux claim with
 * zero-width scrollbars contradicts those platforms' production behavior -
 * stock desktop Windows/Linux browsers always render classic scrollbars - and
 * matches the headless-shell backend shape, where scrollbars are overlay even
 * when forced visible with overflow:scroll. Rare experimental browser flags
 * can enable overlay scrollbars on desktop, so this evidence stays weak.
 */
export function analyzeScrollbarCoherence(
  scrollbarWidth: number,
  ua: string
): { claim: ScrollbarPlatformClaim; reason: string; isFinding: boolean; description: string } {
  const claim = parseScrollbarPlatformClaim(ua);
  if (scrollbarWidth > 0) {
    return {
      claim,
      reason: 'classic-scrollbar-present',
      isFinding: false,
      description: 'Scrollbars consume layout width as expected for a desktop browser',
    };
  }
  if (claim === 'windows' || claim === 'linux') {
    return {
      claim,
      reason: `overlay-scrollbar-on-${claim}-claim`,
      isFinding: true,
      description:
        `Scrollbars consume no layout width (overlay shape) although the User-Agent claims ` +
        `${claim === 'windows' ? 'Windows' : 'desktop Linux'}, where stock browsers always render classic scrollbars`,
    };
  }
  return {
    claim,
    reason: 'overlay-scrollbar-platform-plausible',
    isFinding: false,
    description: 'Overlay scrollbars are consistent with the claimed platform',
  };
}

/** Measure forced-visible scrollbar layout width and compare it with the platform claim. */
export function checkScrollbarPlatformCoherence(): DetectionResult {
  const artifactId = 'screen:scrollbar-platform-coherence';
  if (!document.body) {
    return inconclusive(
      'browser-integrity',
      artifactId,
      'main',
      'document-body-missing',
      'Document body is not available for the scrollbar geometry probe'
    );
  }

  let scrollbarWidth: number | null = null;
  try {
    const probe = document.createElement('div');
    probe.style.cssText =
      'width:100px;height:100px;overflow:scroll;position:absolute;top:-9999px;left:-9999px;visibility:hidden';
    document.body.appendChild(probe);
    if (probe.offsetWidth > 0) {
      scrollbarWidth = probe.offsetWidth - probe.clientWidth;
    }
    probe.remove();
  } catch {
    scrollbarWidth = null;
  }

  if (scrollbarWidth === null) {
    return inconclusive(
      'browser-integrity',
      artifactId,
      'main',
      'scrollbar-measurement-unavailable',
      'Scrollbar geometry could not be measured in this environment'
    );
  }

  const ua = navigator.userAgent || '';
  const analysis = analyzeScrollbarCoherence(scrollbarWidth, ua);
  const evidence = { scrollbarWidth, claimedPlatform: analysis.claim };

  if (analysis.isFinding) {
    const result = finding(
      'weak',
      'browser-integrity',
      artifactId,
      'main',
      analysis.reason,
      analysis.description,
      evidence
    );
    result.evidenceFamily = 'browser-identity-spoofing';
    return result;
  }

  return pass('browser-integrity', artifactId, 'main', analysis.reason, analysis.description, evidence);
}
