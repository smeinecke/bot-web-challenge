/**
 * Interaction analysis for the interaction page.
 *
 * This module tracks mouse, keyboard, and input events and runs detectors that
 * analyze them. It never stores actual keyboard characters, input values,
 * passwords, clipboard contents, KeyboardEvent.key, or KeyboardEvent.code.
 * Only timing, event-integrity flags, and structural observations are kept.
 */
import { finding, inconclusive, notApplicable, pass, type DetectionResult } from './detector-types';
import {
  extractCDPFeatures,
  extractFormFeatures,
  extractKeyboardFeatures,
  extractPointerFeatures,
  extractSessionFeatures,
  type BehavioralFeatureVector,
} from './behavior-features';
import { hasBraveScreenFarblingGeometry } from './privacy-browser';

export interface TrackingState {
  mouseEvents: Array<Record<string, unknown>>;
  keyEvents: Array<Record<string, unknown>>;
  inputEvents: Array<Record<string, unknown>>;
  formStartTime: number | null;
  firstFocusTime: number | null;
  lastActivityTime: number | null;
  submitTime: number | null;
  totalKeystrokes: number;
  mousePathLength: number;
  lastMousePos: { x: number; y: number } | null;
  cdpLeakChecks: Array<Record<string, unknown>>;
  hasUntrustedEvent: boolean;
  clicksAtExactCenter: number;
  clicksAtZero: number;
  suspiciousKeyEvents: number;
  keystrokeTimes: number[];
  pointerMoveTimes: number[];
  trustedMousePointerDowns: number;
  zeroPressureTrustedMousePointerDowns: number;
  trustedKeyDownsWithKey: number;
  trustedKeyDownsMissingCode: number;
  trustedKeyDownsMissingCodeAndKeyCode: number;
  coalescedMouseMovesObserved: number;
  coalescedMouseMovesSingle: number;
  coalescedMouseMovesMultiple: number;
  coalescedMouseMovesUnsupported: number;
  coalescedMoveSamples: Array<{
    count: number;
    vx: number;
    vy: number;
    subs: Array<{ rx: number; ry: number; dt: number }>;
  }>;
  lastPointerMoveClientPos: { x: number; y: number } | null;
  trustedInputTimestampCount: number;
  futureTrustedInputTimestamps: number;
  maxFutureInputTimestampMs: number;
  outOfOrderTrustedInputTimestamps: number;
  lastTrustedPointerMoveTimestamp: number | null;
  lastTrustedKeydownTimestamp: number | null;
  windowBlurCount: number;
  blursWithFocusRetained: number;
  blursWithFocusLost: number;
  hasTrustedInput: boolean;
  hasTrustedFocus: boolean;
  hasTrustedChange: boolean;
}

export interface CDPCheckResult {
  suspicious: boolean;
  reason?: string;
  confidence?: string;
  description?: string;
  [key: string]: unknown;
}

const MAX_EVENTS = 500;

export let tracking: TrackingState = createTrackingState();

let _listenersAttached = false;

export function createTrackingState(): TrackingState {
  return {
    mouseEvents: [],
    keyEvents: [],
    inputEvents: [],
    formStartTime: null,
    firstFocusTime: null,
    lastActivityTime: null,
    submitTime: null,
    totalKeystrokes: 0,
    mousePathLength: 0,
    lastMousePos: null,
    cdpLeakChecks: [],
    hasUntrustedEvent: false,
    clicksAtExactCenter: 0,
    clicksAtZero: 0,
    suspiciousKeyEvents: 0,
    keystrokeTimes: [],
    pointerMoveTimes: [],
    trustedMousePointerDowns: 0,
    zeroPressureTrustedMousePointerDowns: 0,
    trustedKeyDownsWithKey: 0,
    trustedKeyDownsMissingCode: 0,
    trustedKeyDownsMissingCodeAndKeyCode: 0,
    coalescedMouseMovesObserved: 0,
    coalescedMouseMovesSingle: 0,
    coalescedMouseMovesMultiple: 0,
    coalescedMouseMovesUnsupported: 0,
    coalescedMoveSamples: [],
    lastPointerMoveClientPos: null,
    trustedInputTimestampCount: 0,
    futureTrustedInputTimestamps: 0,
    maxFutureInputTimestampMs: 0,
    outOfOrderTrustedInputTimestamps: 0,
    lastTrustedPointerMoveTimestamp: null,
    lastTrustedKeydownTimestamp: null,
    windowBlurCount: 0,
    blursWithFocusRetained: 0,
    blursWithFocusLost: 0,
    hasTrustedInput: false,
    hasTrustedFocus: false,
    hasTrustedChange: false,
  };
}

export function resetTracking(): void {
  tracking = createTrackingState();
}

function isEmailOrPasswordInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLInputElement)) return false;
  return target.type === 'email' || target.type === 'password' || target.id === 'email' || target.id === 'password';
}

function observeTrustedInputTimestamp(
  e: MouseEvent | PointerEvent | KeyboardEvent,
  kind: 'pointermove' | 'keydown'
): void {
  if (!Number.isFinite(e.timeStamp)) return;

  tracking.trustedInputTimestampCount++;
  try {
    const futureMs = e.timeStamp - performance.now();
    if (futureMs > 1) {
      tracking.futureTrustedInputTimestamps++;
      tracking.maxFutureInputTimestampMs = Math.max(tracking.maxFutureInputTimestampMs, futureMs);
    }
  } catch {
    // Timestamp comparison is best-effort when performance.now is unavailable.
  }

  const last = kind === 'pointermove'
    ? tracking.lastTrustedPointerMoveTimestamp
    : tracking.lastTrustedKeydownTimestamp;
  if (last !== null && e.timeStamp < last - 0.05) {
    tracking.outOfOrderTrustedInputTimestamps++;
  }
  if (kind === 'pointermove') {
    tracking.lastTrustedPointerMoveTimestamp = e.timeStamp;
  } else {
    tracking.lastTrustedKeydownTimestamp = e.timeStamp;
  }
}

export function onPointerMove(e: PointerEvent): void {
  if (!e.isTrusted) {
    tracking.hasUntrustedEvent = true;
    return;
  }
  if (e.pointerType !== 'mouse') return;
  observeTrustedInputTimestamp(e, 'pointermove');

  if (tracking.pointerMoveTimes.length < MAX_EVENTS) {
    tracking.pointerMoveTimes.push(e.timeStamp);
  }

  let coalescedCount = -1;
  let coalescedEvents: PointerEvent[] = [];
  if (typeof e.getCoalescedEvents === 'function') {
    try {
      coalescedEvents = e.getCoalescedEvents();
      coalescedCount = coalescedEvents.length;
    } catch {
      coalescedCount = -1;
    }
  }

  if (coalescedCount > 0) {
    tracking.coalescedMouseMovesObserved++;
    if (coalescedCount === 1) tracking.coalescedMouseMovesSingle++;
    if (coalescedCount > 1) tracking.coalescedMouseMovesMultiple++;

    // Structural capture for fabrication analysis: sub-event positions are
    // stored relative to the main event, never as absolute coordinates.
    if (
      coalescedCount >= 2 &&
      tracking.coalescedMoveSamples.length < 80 &&
      tracking.lastPointerMoveClientPos
    ) {
      const prev = tracking.lastPointerMoveClientPos;
      tracking.coalescedMoveSamples.push({
        count: coalescedCount,
        vx: e.clientX - prev.x,
        vy: e.clientY - prev.y,
        subs: coalescedEvents.slice(0, 8).map(sub => ({
          rx: sub.clientX - e.clientX,
          ry: sub.clientY - e.clientY,
          dt: sub.timeStamp - e.timeStamp,
        })),
      });
    }
  } else {
    tracking.coalescedMouseMovesUnsupported++;
  }
  tracking.lastPointerMoveClientPos = { x: e.clientX, y: e.clientY };
}

export function onPointerDown(e: PointerEvent): void {
  if (!e.isTrusted) {
    tracking.hasUntrustedEvent = true;
    return;
  }
  if (e.pointerType !== 'mouse') return;

  tracking.trustedMousePointerDowns++;
  if (e.buttons !== 0 && e.pressure === 0) {
    tracking.zeroPressureTrustedMousePointerDowns++;
  }
}

export function onMouseMove(e: MouseEvent): void {
  if (!e.isTrusted) tracking.hasUntrustedEvent = true;

  const now = Date.now();
  const pos = { x: e.clientX, y: e.clientY };

  const windowScreenX = typeof window.screenX !== 'undefined' ? window.screenX : window.screenLeft || 0;
  const windowScreenY = typeof window.screenY !== 'undefined' ? window.screenY : window.screenTop || 0;

  const looksLikeCDP = Math.abs(e.screenX - pos.x) < 5 && Math.abs(e.screenY - pos.y) < 5;
  const hasWindowOffset = windowScreenX !== 0 || windowScreenY !== 0;
  const screenMismatch = hasWindowOffset && looksLikeCDP;

  if (tracking.mouseEvents.length < MAX_EVENTS) {
    tracking.mouseEvents.push({
      type: 'move',
      x: pos.x,
      y: pos.y,
      screenX: e.screenX,
      screenY: e.screenY,
      time: now,
      isTrusted: e.isTrusted,
      screenMismatch,
    });
  }

  if (tracking.lastMousePos) {
    const dx = pos.x - tracking.lastMousePos.x;
    const dy = pos.y - tracking.lastMousePos.y;
    tracking.mousePathLength += Math.sqrt(dx * dx + dy * dy);
  }
  tracking.lastMousePos = pos;

  if (tracking.cdpLeakChecks.length < 100) {
    const ua = navigator.userAgent;
    const isFirefoxLinux = /firefox/i.test(ua) && /linux|x11/i.test(ua);

    const result: CDPCheckResult = { suspicious: false };
    if (!looksLikeCDP) {
      result.suspicious = false;
    } else if (isFirefoxLinux) {
      result.reason = 'screen_equals_client_in_firefox_linux';
      result.confidence = 'none';
      result.description = 'Firefox/Linux may report screen coordinates equal to client coordinates in normal browsing.';
    } else if (!hasWindowOffset) {
      result.reason = 'no_window_offset';
      result.confidence = 'none';
      result.description = 'screenX/screenY equal client coordinates, but no reliable window offset exists.';
    } else {
      result.suspicious = true;
      result.reason = 'screen_equals_client_with_window_offset';
      result.confidence = 'medium';
      result.description = 'MouseEvent screen coordinates equal client coordinates despite non-zero window offset.';
    }
    tracking.cdpLeakChecks.push(result);
  }

  tracking.lastActivityTime = now;
}

export function onMouseDown(e: MouseEvent): void {
  if (!e.isTrusted) tracking.hasUntrustedEvent = true;

  if (tracking.mouseEvents.length < MAX_EVENTS) {
    tracking.mouseEvents.push({
      type: 'down',
      x: e.clientX,
      y: e.clientY,
      button: e.button,
      time: Date.now(),
      isTrusted: e.isTrusted,
    });
  }

  if (e.clientX === 0 && e.clientY === 0) {
    tracking.clicksAtZero++;
  }

  if (e.target instanceof Element && e.target.getBoundingClientRect) {
    const rect = e.target.getBoundingClientRect();
    const cx = Math.round(rect.left + rect.width / 2);
    const cy = Math.round(rect.top + rect.height / 2);
    if (Math.abs(e.clientX - cx) <= 1 && Math.abs(e.clientY - cy) <= 1) {
      tracking.clicksAtExactCenter++;
    }
  }
}

export function onMouseUp(e: MouseEvent): void {
  if (!e.isTrusted) tracking.hasUntrustedEvent = true;
  if (tracking.mouseEvents.length < MAX_EVENTS) {
    tracking.mouseEvents.push({
      type: 'up',
      x: e.clientX,
      y: e.clientY,
      button: e.button,
      time: Date.now(),
      isTrusted: e.isTrusted,
    });
  }
}

export function onKeyDown(e: KeyboardEvent): void {
  if (!e.isTrusted) tracking.hasUntrustedEvent = true;
  if (e.isTrusted) observeTrustedInputTimestamp(e, 'keydown');

  if (e.isTrusted && typeof e.key === 'string' && e.key.length > 0) {
    tracking.trustedKeyDownsWithKey++;
    if (e.code === '') {
      tracking.trustedKeyDownsMissingCode++;
      if (e.keyCode === 0) {
        tracking.trustedKeyDownsMissingCodeAndKeyCode++;
      }
    }
  }

  if (e.code === '' && e.key === '' && e.keyCode > 0) {
    tracking.suspiciousKeyEvents++;
  }

  if (tracking.keyEvents.length < MAX_EVENTS) {
    tracking.keyEvents.push({
      type: 'down',
      time: Date.now(),
      isTrusted: e.isTrusted,
      // Deliberately not storing key, code, or keyCode.
      hasKeyCode: e.keyCode > 0,
    });
  }
  if (tracking.keystrokeTimes.length < MAX_EVENTS) {
    tracking.keystrokeTimes.push(Date.now());
  }
  tracking.totalKeystrokes++;
  tracking.lastActivityTime = Date.now();
}

export function onKeyUp(e: KeyboardEvent): void {
  if (!e.isTrusted) tracking.hasUntrustedEvent = true;
  if (tracking.keyEvents.length < MAX_EVENTS) {
    tracking.keyEvents.push({
      type: 'up',
      time: Date.now(),
      isTrusted: e.isTrusted,
      hasKeyCode: e.keyCode > 0,
    });
  }
  tracking.lastActivityTime = Date.now();
}

export function onFormInput(e: InputEvent): void {
  if (!e.isTrusted) {
    tracking.hasUntrustedEvent = true;
    if (tracking.inputEvents.length < MAX_EVENTS) {
      tracking.inputEvents.push({
        type: 'input',
        time: Date.now(),
        isTrusted: false,
        inputType: e.inputType,
        // Deliberately not storing data (actual characters).
      });
    }
    return;
  }
  if (isEmailOrPasswordInput(e.target)) {
    tracking.hasTrustedInput = true;
  }
  if (tracking.inputEvents.length < MAX_EVENTS) {
    tracking.inputEvents.push({
      type: 'input',
      time: Date.now(),
      isTrusted: true,
      inputType: e.inputType,
      // Deliberately not storing data (actual characters).
    });
  }
  tracking.lastActivityTime = Date.now();
}

export function onFormFocus(event: FocusEvent): void {
  if (!event.isTrusted) {
    tracking.hasUntrustedEvent = true;
    return;
  }
  tracking.hasTrustedFocus = true;
  if (!tracking.firstFocusTime) {
    tracking.firstFocusTime = Date.now();
  }
}

export function onFormChange(e: Event): void {
  if (e.isTrusted) {
    tracking.hasTrustedChange = true;
  }
}

let pendingBlurSample: { focusIntervened: boolean } | null = null;

/**
 * Stock browsers report document.hasFocus() === false once the window loses
 * OS-level focus. Active-window emulation (e.g. BotBrowser --bot-always-active)
 * keeps reporting foreground focus while unfocused. The blur event itself still
 * fires in patched builds because suppressing it would break page logic, so a
 * blur with retained focus is the incoherence tell. Sampling is delayed and a
 * subsequent focus event clears the observation, covering rapid out-and-back
 * focus cycles that legitimately restore focus.
 */
export function onWindowBlur(): void {
  tracking.windowBlurCount++;
  if (pendingBlurSample) return;
  const sample = { focusIntervened: false };
  pendingBlurSample = sample;
  setTimeout(() => {
    if (pendingBlurSample === sample) {
      if (!sample.focusIntervened) {
        if (document.hasFocus()) {
          tracking.blursWithFocusRetained++;
        } else {
          tracking.blursWithFocusLost++;
        }
      }
      pendingBlurSample = null;
    }
  }, 60);
}

export function onWindowFocus(): void {
  if (pendingBlurSample) {
    pendingBlurSample.focusIntervened = true;
  }
}

export function startTracking(): void {
  resetTracking();
  tracking.formStartTime = Date.now();

  if (_listenersAttached) return;
  _listenersAttached = true;

  document.addEventListener('mousemove', onMouseMove, { passive: true });
  document.addEventListener('mousedown', onMouseDown, { passive: true });
  document.addEventListener('pointermove', onPointerMove, { passive: true });
  document.addEventListener('pointerdown', onPointerDown, { passive: true });
  document.addEventListener('mouseup', onMouseUp, { passive: true });
  document.addEventListener('keydown', onKeyDown, { passive: true });
  window.addEventListener('blur', onWindowBlur);
  window.addEventListener('focus', onWindowFocus);
  document.addEventListener('keyup', onKeyUp, { passive: true });

  const form = document.getElementById('login-form');
  if (form) {
    form.addEventListener('focusin', onFormFocus, { passive: true });
    form.addEventListener('input', onFormInput as EventListener, { passive: true });
    form.addEventListener('change', onFormChange, { passive: true });
  }
}

export function stopTracking(): void {
  if (!_listenersAttached) return;
  _listenersAttached = false;
  document.removeEventListener('mousemove', onMouseMove);
  document.removeEventListener('mousedown', onMouseDown);
  document.removeEventListener('pointermove', onPointerMove);
  document.removeEventListener('pointerdown', onPointerDown);
  document.removeEventListener('mouseup', onMouseUp);
  document.removeEventListener('keydown', onKeyDown);
  window.removeEventListener('blur', onWindowBlur);
  window.removeEventListener('focus', onWindowFocus);
  document.removeEventListener('keyup', onKeyUp);

  const form = document.getElementById('login-form');
  if (form) {
    form.removeEventListener('focusin', onFormFocus);
    form.removeEventListener('input', onFormInput as EventListener);
    form.removeEventListener('change', onFormChange);
  }
}

function hasEnoughObservation(): boolean {
  const sessionDuration = tracking.formStartTime ? Date.now() - tracking.formStartTime : 0;
  return (
    (tracking.submitTime && tracking.firstFocusTime && (tracking.submitTime - tracking.firstFocusTime) > 2000) ||
    tracking.totalKeystrokes > 5 ||
    tracking.mouseEvents.length > 20 ||
    sessionDuration > 3000
  );
}

export function analyzeInsufficientObservationWindow(): DetectionResult {
  const sessionDuration = tracking.formStartTime ? Date.now() - tracking.formStartTime : 0;

  if (!hasEnoughObservation()) {
    return inconclusive(
      'interaction',
      'insufficient-observation-window',
      'interaction',
      'insufficient-observation-window',
      'Not enough interaction data to analyze (keyboard-only, touch, autofill, or fast interaction)',
      {
        sessionDuration,
        keystrokes: tracking.totalKeystrokes,
        mouseEvents: tracking.mouseEvents.length,
      }
    );
  }

  return pass(
    'interaction',
    'insufficient-observation-window',
    'interaction',
    'sufficient-observation',
    'Interaction observation window is sufficient for analysis'
  );
}

/**
 * Convert a 0-1 anomaly score into a severity label, with higher severity
 * when multiple behavioral dimensions corroborate.
 */
function severityFromCorroboration(maxScore: number, corroborating: number): 'weak' | 'medium' | 'strong' {
  if (maxScore >= 0.8 || corroborating >= 3) return 'strong';
  if (maxScore >= 0.5 || corroborating >= 2) return 'medium';
  return 'weak';
}

function reasonFromVector(vector: BehavioralFeatureVector, flags: string[]): string {
  if (flags.includes('autofillLike')) return 'autofill-like';
  if (flags.length === 0) return 'no-anomaly';
  // Pick the strongest contributing dimension's first flag.
  const dimPriority = ['keyboard', 'form', 'pointer', 'cdp', 'session'];
  for (const dim of dimPriority) {
    const d = vector[dim as keyof BehavioralFeatureVector];
    if (d.score >= 0.25 && d.flags.length > 0) return d.flags[0];
  }
  return flags[0];
}

export function analyzeLowObservationSubmission(): DetectionResult[] {
  const results: DetectionResult[] = [];

  if (!tracking.submitTime || tracking.formStartTime === null) {
    return results;
  }

  const form = extractFormFeatures(tracking);
  const session = extractSessionFeatures(tracking);
  const keyboard = extractKeyboardFeatures(tracking);

  // Autofill is a legitimate baseline and should not be scored as a bot.
  if (form.flags.includes('autofillLike')) {
    results.push(
      pass(
        'interaction',
        'low-observation-submission',
        'interaction',
        'autofill-like',
        'Submission pattern is consistent with ordinary browser autofill'
      )
    );
    return results;
  }

  const corroborating = [form, session, keyboard].filter(d => d.score >= 0.25).length;
  const maxScore = Math.max(form.score, session.score, keyboard.score);
  const allFlags = [...form.flags, ...session.flags, ...keyboard.flags];

  if (corroborating === 0 || maxScore < 0.25) {
    results.push(
      pass(
        'interaction',
        'low-observation-submission',
        'interaction',
        'no-low-observation-anomaly',
        'No low-observation scripted submission pattern detected'
      )
    );
    return results;
  }

  const severity = severityFromCorroboration(maxScore, corroborating);
  const reason = reasonFromVector({ pointer: { score: 0, flags: [] }, keyboard, form, session, cdp: { score: 0, flags: [] } }, allFlags);

  results.push(
    finding(
      severity,
      'interaction',
      'low-observation-submission',
      'interaction',
      reason,
      `Low-observation submission with ${corroborating} corroborating behavioral dimensions and ${allFlags.length} flags`,
      {
        dimensions: ['form', 'session', 'keyboard'].filter((_, i) => [form, session, keyboard][i].score >= 0.25),
        flags: allFlags,
        formScore: Math.round(form.score * 100) / 100,
        sessionScore: Math.round(session.score * 100) / 100,
        keyboardScore: Math.round(keyboard.score * 100) / 100,
      }
    )
  );

  return results;
}

export function analyzeSuspiciousClientSideBehavior(): DetectionResult {
  if (!hasEnoughObservation()) {
    return pass(
      'interaction',
      'suspicious-client-side-behavior',
      'interaction',
      'insufficient-observation',
      'Waiting for more interaction data'
    );
  }

  const pointer = extractPointerFeatures(tracking);
  const session = extractSessionFeatures(tracking);
  const keyboard = extractKeyboardFeatures(tracking);

  const corroborating = [pointer, session, keyboard].filter(d => d.score >= 0.25).length;
  const maxScore = Math.max(pointer.score, session.score, keyboard.score);
  const allFlags = [...pointer.flags, ...session.flags, ...keyboard.flags];

  if (corroborating === 0 || maxScore < 0.25) {
    return pass(
      'interaction',
      'suspicious-client-side-behavior',
      'interaction',
      'no-suspicious-behavior',
      'No suspicious client-side behavior detected'
    );
  }

  const severity = severityFromCorroboration(maxScore, corroborating);
  const reason = reasonFromVector({ pointer, keyboard, form: { score: 0, flags: [] }, session, cdp: { score: 0, flags: [] } }, allFlags);

  return finding(
    severity,
    'interaction',
    'suspicious-client-side-behavior',
    'interaction',
    reason,
    `Suspicious client-side behavior: ${allFlags.slice(0, 3).join(', ')}`,
    {
      dimensions: ['pointer', 'session', 'keyboard'].filter((_, i) => [pointer, session, keyboard][i].score >= 0.25),
      behaviors: allFlags,
      pointerScore: Math.round(pointer.score * 100) / 100,
      sessionScore: Math.round(session.score * 100) / 100,
      keyboardScore: Math.round(keyboard.score * 100) / 100,
    }
  );
}

export function analyzeSuperHumanSpeed(): DetectionResult {
  if (!tracking.firstFocusTime || !tracking.submitTime) {
    return pass(
      'interaction',
      'super-human-speed',
      'interaction',
      'no-submit',
      'Form not submitted yet'
    );
  }

  if (tracking.totalKeystrokes === 0) {
    return pass(
      'interaction',
      'super-human-speed',
      'interaction',
      'no-keystrokes',
      'No keystrokes to measure'
    );
  }

  const keyboard = extractKeyboardFeatures(tracking);

  if (keyboard.score < 0.25) {
    return pass(
      'interaction',
      'super-human-speed',
      'interaction',
      'normal-typing-speed',
      'Typing speed is within human range'
    );
  }

  const totalTime = tracking.submitTime - tracking.firstFocusTime;
  const cps = tracking.totalKeystrokes / (totalTime / 1000);
  const severity = keyboard.score >= 0.8 ? 'strong' : keyboard.score >= 0.5 ? 'medium' : 'weak';

  return finding(
    severity,
    'interaction',
    'super-human-speed',
    'interaction',
    keyboard.flags[0] ?? 'super-human-typing',
    `Typing speed ${cps.toFixed(1)} CPS with ${keyboard.flags.join(', ')}`,
    {
      charsPerSecond: cps.toFixed(1),
      totalTime,
      keystrokes: tracking.totalKeystrokes,
      keyboardScore: Math.round(keyboard.score * 100) / 100,
      flags: keyboard.flags,
    }
  );
}

export function analyzeAdvancedInteractionSignals(): DetectionResult {
  if (!hasEnoughObservation()) {
    return pass(
      'interaction',
      'advanced-bot-signals',
      'interaction',
      'insufficient-observation',
      'Waiting for more interaction data'
    );
  }

  const pointer = extractPointerFeatures(tracking);
  const keyboard = extractKeyboardFeatures(tracking);
  const session = extractSessionFeatures(tracking);

  const allFlags = [...pointer.flags, ...keyboard.flags, ...session.flags];

  const corroborating = [pointer, keyboard, session].filter(d => d.score >= 0.25).length;
  const maxScore = Math.max(pointer.score, keyboard.score, session.score);

  if (corroborating === 0 || maxScore < 0.25) {
    return pass(
      'interaction',
      'advanced-bot-signals',
      'interaction',
      'no-advanced-signals',
      'No corroborated advanced interaction bot signals'
    );
  }

  const severity = severityFromCorroboration(maxScore, corroborating);

  return finding(
    severity,
    'interaction',
    'advanced-bot-signals',
    'interaction',
    'advanced-bot-signals',
    `Advanced interaction bot signals: ${allFlags.slice(0, 3).join(', ')}`,
    { signals: allFlags }
  );
}

function inputFidelityEvidenceFamily(result: DetectionResult): DetectionResult {
  result.evidenceFamily = 'cdp-input-synthesis';
  return result;
}

/**
 * Analyze structural input-event fidelity artifacts left by raw CDP input.
 * These checks never retain key/code values - only counts of structural shapes.
 */
export function analyzeCDPInputFidelity(): DetectionResult[] {
  const results: DetectionResult[] = [];

  if (tracking.trustedMousePointerDowns === 0) {
    results.push(
      notApplicable(
        'cdp',
        'cdp:pointer-pressure-zero',
        'interaction',
        'no-trusted-mouse-downs',
        'No trusted mouse pointerdown events are available for pressure analysis'
      )
    );
  } else if (tracking.zeroPressureTrustedMousePointerDowns > 0) {
    const total = tracking.trustedMousePointerDowns;
    const zero = tracking.zeroPressureTrustedMousePointerDowns;
    const ratio = zero / total;
    results.push(
      inputFidelityEvidenceFamily(finding(
        ratio >= 0.8 && total >= 2 ? 'medium' : 'weak',
        'cdp',
        'cdp:pointer-pressure-zero',
        'interaction',
        'mouse-pointerdown-pressure-zero',
        'Trusted mouse pointerdown events report pressure exactly 0 while a button is active',
        {
          zeroPressureCount: zero,
          trustedMousePointerDowns: total,
          ratio: Math.round(ratio * 100) / 100,
        }
      ))
    );
  } else {
    results.push(
      pass(
        'cdp',
        'cdp:pointer-pressure-zero',
        'interaction',
        'pointer-pressure-plausible',
        'Trusted mouse pointerdown events use nonzero pressure while pressed'
      )
    );
  }

  if (tracking.trustedKeyDownsWithKey === 0) {
    results.push(
      notApplicable(
        'cdp',
        'cdp:keyboard-code-missing',
        'interaction',
        'no-trusted-keydowns',
        'No trusted keydown events with a key value are available for code-shape analysis'
      )
    );
  } else if (tracking.trustedKeyDownsMissingCode > 0) {
    const total = tracking.trustedKeyDownsWithKey;
    const missing = tracking.trustedKeyDownsMissingCode;
    const missingWithZeroKeyCode = tracking.trustedKeyDownsMissingCodeAndKeyCode;
    const ratio = missing / total;
    results.push(
      inputFidelityEvidenceFamily(finding(
        'weak',
        'cdp',
        'cdp:keyboard-code-missing',
        'interaction',
        'keydown-key-without-code',
        'Trusted keydown events have a key value but an empty DOM code field',
        {
          missingCodeCount: missing,
          missingCodeAndKeyCodeZeroCount: missingWithZeroKeyCode,
          trustedKeyDownsWithKey: total,
          ratio: Math.round(ratio * 100) / 100,
          virtualKeyboardPossible: true,
        }
      ))
    );
  } else {
    results.push(
      pass(
        'cdp',
        'cdp:keyboard-code-missing',
        'interaction',
        'keyboard-code-present',
        'Trusted keydown events with key values also expose DOM code values'
      )
    );
  }

  if (tracking.trustedInputTimestampCount < 3) {
    results.push(
      notApplicable(
        'cdp',
        'cdp:input-timestamp-anomaly',
        'interaction',
        'insufficient-input-timestamps',
        'Not enough trusted input timestamps are available for clock-shape analysis'
      )
    );
  } else if (tracking.futureTrustedInputTimestamps > 0 || tracking.outOfOrderTrustedInputTimestamps > 0) {
    const total = tracking.trustedInputTimestampCount;
    const future = tracking.futureTrustedInputTimestamps;
    const outOfOrder = tracking.outOfOrderTrustedInputTimestamps;
    const futureRatio = future / total;
    results.push(
      inputFidelityEvidenceFamily(finding(
        future >= 2 && futureRatio >= 0.2 ? 'medium' : 'weak',
        'cdp',
        'cdp:input-timestamp-anomaly',
        'interaction',
        future > 0 ? 'future-input-timestamps' : 'out-of-order-input-timestamps',
        'Trusted input event timestamps are positive-future or non-monotonic relative to the page clock',
        {
          trustedInputTimestampCount: total,
          futureTrustedInputTimestamps: future,
          futureRatio: Math.round(futureRatio * 100) / 100,
          maxFutureInputTimestampMs: Math.round(tracking.maxFutureInputTimestampMs * 1000) / 1000,
          outOfOrderTrustedInputTimestamps: outOfOrder,
        }
      ))
    );
  } else {
    results.push(
      pass(
        'cdp',
        'cdp:input-timestamp-anomaly',
        'interaction',
        'input-timestamps-plausible',
        'Trusted input event timestamps are not positive-future or non-monotonic'
      )
    );
  }

  if (tracking.coalescedMouseMovesObserved < 20) {
    results.push(
      notApplicable(
        'cdp',
        'cdp:coalesced-pointer-single',
        'interaction',
        'insufficient-coalesced-pointer-data',
        'Not enough pointermove events with getCoalescedEvents data are available'
      )
    );
  } else {
    let rapidIntervals = 0;
    let intervalCount = 0;
    for (let i = 1; i < tracking.pointerMoveTimes.length; i++) {
      const delta = tracking.pointerMoveTimes[i] - tracking.pointerMoveTimes[i - 1];
      if (delta >= 0) {
        intervalCount++;
        if (delta <= 5) rapidIntervals++;
      }
    }
    const rapidRatio = intervalCount > 0 ? rapidIntervals / intervalCount : 0;
    if (tracking.coalescedMouseMovesMultiple === 0 && rapidRatio >= 0.7) {
      results.push(
        inputFidelityEvidenceFamily(finding(
          'weak',
          'cdp',
          'cdp:coalesced-pointer-single',
          'interaction',
          'rapid-moves-never-coalesced',
          'Very high-rate trusted mousemove stream never produces multi-event getCoalescedEvents batches',
          {
            observedMoves: tracking.coalescedMouseMovesObserved,
            singleMoveBatches: tracking.coalescedMouseMovesSingle,
            multiMoveBatches: tracking.coalescedMouseMovesMultiple,
            rapidIntervalRatio: Math.round(rapidRatio * 100) / 100,
          }
        ))
      );
    } else {
      results.push(
        pass(
          'cdp',
          'cdp:coalesced-pointer-single',
          'interaction',
          'coalesced-pointer-shape-plausible',
          'Pointermove coalesced-event shape is not uniformly single-event'
        )
      );
    }
  }

  return results;
}

export function analyzeCDPMouseLeak(): DetectionResult {
  const cdp = extractCDPFeatures(tracking);

  if (cdp.flags.includes('insufficientMouseData')) {
    return notApplicable(
      'cdp',
      'cdp:mouse-leak',
      'interaction',
      'insufficient-mouse-data',
      'Not enough mouse events to evaluate CDP leak in this interaction mode'
    );
  }

  const suspiciousChecks = tracking.cdpLeakChecks.filter(result => (result as CDPCheckResult).suspicious === true);
  const totalChecks = tracking.cdpLeakChecks.length;
  const ratio = totalChecks > 0 ? suspiciousChecks.length / totalChecks : 0;

  const windowScreenX = typeof window.screenX !== 'undefined' ? window.screenX : window.screenLeft || 0;
  const windowScreenY = typeof window.screenY !== 'undefined' ? window.screenY : window.screenTop || 0;
  const diagnosticEvidence = {
    cdpPatternRatio: ratio.toFixed(2),
    totalEvents: tracking.mouseEvents.filter(e => e.type === 'move').length,
    suspiciousChecks: suspiciousChecks.length,
    totalChecks,
    windowPosition: { x: windowScreenX, y: windowScreenY },
    outerInnerDelta: {
      width: window.outerWidth - window.innerWidth,
      height: window.outerHeight - window.innerHeight,
    },
  };

  if (ratio > 0.8 && hasBraveScreenFarblingGeometry()) {
    return notApplicable(
      'cdp',
      'cdp:mouse-leak',
      'interaction',
      'brave-screen-farbling',
      'Brave screen farbling rewrites window and pointer screen geometry, so screen/client coordinate equality is not discriminative for automation',
      diagnosticEvidence
    );
  }

  if (cdp.score === 0) {
    return pass(
      'cdp',
      'cdp:mouse-leak',
      'interaction',
      'no-cdp-leak',
      'No CDP screen coordinate leak pattern'
    );
  }

  const severity = cdp.score >= 0.8 ? 'medium' : 'weak';

  return finding(
    severity,
    'cdp',
    'cdp:mouse-leak',
    'interaction',
    'cdp-screen-offset-bug',
    `${(ratio * 100).toFixed(0)}% events show CDP screen coordinate bug (screenX === clientX with window offset)`,
    diagnosticEvidence
  );
}

export interface CoalescedFabricationAnalysis {
  sampleCount: number;
  evaluableSamples: number;
  uniformSizeRatio: number;
  collinearRatio: number;
  frameWindowRatio: number;
  signatures: string[];
}

/**
 * Analyze captured coalesced-event batch shapes for fabrication signatures.
 *
 * Documented fabrication (reference binary layer 3): batch sizes are always
 * 3-5, sub-event positions are exact uniform-fraction interpolations along the
 * previous-to-current movement vector with at most +-0.15px perpendicular
 * jitter, and sub-event timestamps spread evenly across the prior 16ms frame
 * window. Real hardware input has polling-rate timing quantization, natural
 * path curvature, and speed variance within frames, so all three properties
 * holding uniformly across many moves is not a human shape.
 */
export function analyzeCoalescedBatchShapes(
  samples: TrackingState['coalescedMoveSamples']
): CoalescedFabricationAnalysis {
  let evaluable = 0;
  let uniformSize = 0;
  let collinear = 0;
  let frameWindow = 0;

  for (const sample of samples) {
    const vectorLength = Math.hypot(sample.vx, sample.vy);
    if (vectorLength < 10 || sample.subs.length < 2) continue;
    evaluable++;

    if (sample.count >= 3 && sample.count <= 5) uniformSize++;

    // Collinearity and uniform-fraction progression: project each sub-event
    // onto the movement vector. rx/ry are relative to the main event, so the
    // projection fraction 0 means coincident with the main event and negative
    // values walk backwards toward the previous position.
    let collinearSubs = 0;
    let measuredSubs = 0;
    const fractions: number[] = [];
    for (const sub of sample.subs) {
      // Skip the final sub-event, which coincides with the main event in both
      // real and fabricated streams.
      if (Math.abs(sub.rx) < 1e-9 && Math.abs(sub.ry) < 1e-9) continue;
      measuredSubs++;
      const along = (sub.rx * sample.vx + sub.ry * sample.vy) / (vectorLength * vectorLength);
      const perp = Math.abs(sub.rx * sample.vy - sub.ry * sample.vx) / vectorLength;
      fractions.push(along);
      // Fabricated jitter is bounded at +-0.15px; allow a small margin.
      if (perp <= 0.25) collinearSubs++;
    }
    if (measuredSubs > 0 && collinearSubs / measuredSubs >= 0.8) collinear++;

    // Frame-window confinement: all sub-event timestamps within the prior
    // ~16.7ms, monotonically ascending toward the main event.
    const dts = sample.subs.map(s => s.dt).filter(dt => dt < -0.01);
    if (dts.length > 0) {
      const inWindow = dts.every(dt => dt >= -16.9 && dt < 0);
      const ascending = dts.every((dt, i) => i === 0 || dt >= dts[i - 1] - 0.01);
      if (inWindow && ascending) frameWindow++;
    }
  }

  const ratio = (n: number) => (evaluable > 0 ? n / evaluable : 0);
  const signatures: string[] = [];
  if (evaluable >= 8) {
    if (ratio(uniformSize) >= 0.9) signatures.push('uniformBatchSizes3to5');
    if (ratio(collinear) >= 0.85) signatures.push('lerpCollinearSubEvents');
    if (ratio(frameWindow) >= 0.9) signatures.push('frameWindowTimestamps');
  }

  return {
    sampleCount: samples.length,
    evaluableSamples: evaluable,
    uniformSizeRatio: ratio(uniformSize),
    collinearRatio: ratio(collinear),
    frameWindowRatio: ratio(frameWindow),
    signatures,
  };
}

/**
 * Detect fabricated coalesced-event batches. All three documented fabrication
 * signatures must corroborate before scoring; any subset passes quietly since
 * each property individually can occur in natural high-rate input.
 */
export function analyzeCoalescedFabrication(): DetectionResult {
  const artifactId = 'cdp:coalesced-fabrication';
  const analysis = analyzeCoalescedBatchShapes(tracking.coalescedMoveSamples);

  if (analysis.evaluableSamples < 8) {
    return notApplicable(
      'cdp',
      artifactId,
      'interaction',
      'insufficient-coalesced-batches',
      'Not enough multi-event coalesced pointer batches for fabrication analysis'
    );
  }

  if (analysis.signatures.length === 3) {
    const result = finding(
      'weak',
      'cdp',
      artifactId,
      'interaction',
      'fabricated-coalesced-batches',
      'Coalesced pointer batches match fabricated interpolation signatures: uniform 3-5 sizes, vector-lerp positions, and frame-window timestamps across the stream',
      {
        evaluableSamples: analysis.evaluableSamples,
        uniformSizeRatio: Math.round(analysis.uniformSizeRatio * 100) / 100,
        collinearRatio: Math.round(analysis.collinearRatio * 100) / 100,
        frameWindowRatio: Math.round(analysis.frameWindowRatio * 100) / 100,
        signatures: analysis.signatures,
      }
    );
    result.evidenceFamily = 'cdp-input-synthesis';
    return result;
  }

  return pass(
    'cdp',
    artifactId,
    'interaction',
    'coalesced-batches-natural',
    'Coalesced pointer batches do not uniformly match fabrication signatures',
    {
      evaluableSamples: analysis.evaluableSamples,
      uniformSizeRatio: Math.round(analysis.uniformSizeRatio * 100) / 100,
      collinearRatio: Math.round(analysis.collinearRatio * 100) / 100,
      frameWindowRatio: Math.round(analysis.frameWindowRatio * 100) / 100,
      signatures: analysis.signatures,
    }
  );
}

/**
 * Detect active-window emulation: window blur events fired during the session
 * while document.hasFocus() kept reporting foreground focus. Real browsers
 * always report focus loss once a blur settles; foreground-pinning stealth
 * patches decouple the two surfaces.
 */
export function analyzeFocusCoherence(): DetectionResult {
  const artifactId = 'focus:blur-coherence';

  if (tracking.windowBlurCount === 0) {
    return notApplicable(
      'browser-integrity',
      artifactId,
      'interaction',
      'no-blur-observed',
      'No window blur occurred during the session, so focus coherence cannot be evaluated'
    );
  }

  const evaluated = tracking.blursWithFocusRetained + tracking.blursWithFocusLost;
  if (evaluated === 0) {
    return notApplicable(
      'browser-integrity',
      artifactId,
      'interaction',
      'blurs-unresolved',
      'Window blur observations were interrupted by rapid refocus cycles'
    );
  }

  const evidence = {
    windowBlurCount: tracking.windowBlurCount,
    blursWithFocusRetained: tracking.blursWithFocusRetained,
    blursWithFocusLost: tracking.blursWithFocusLost,
  };

  if (tracking.blursWithFocusRetained > 0 && tracking.blursWithFocusLost === 0) {
    return finding(
      'weak',
      'browser-integrity',
      artifactId,
      'interaction',
      'focus-retained-across-blur',
      'Window blur events fired while document.hasFocus() kept reporting foreground focus - consistent with active-window emulation',
      evidence
    );
  }

  return pass(
    'browser-integrity',
    artifactId,
    'interaction',
    'focus-coherent-with-blur',
    'Focus state is coherent with observed window blur events',
    evidence
  );
}
