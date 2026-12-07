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
import { isBravePrivacyBrowser } from './privacy-browser';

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
