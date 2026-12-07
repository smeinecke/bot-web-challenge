import { describe, it, expect, beforeEach } from 'vitest';
import { resetTracking, tracking, onFormInput, onFormFocus } from './interaction-checks';
import {
  computeBehavioralFeatureVector,
  extractPointerFeatures,
  extractKeyboardFeatures,
  extractFormFeatures,
  extractCDPFeatures,
  summarizeBehavioralAnomaly,
} from './behavior-features';

function addMouseMove(x: number, y: number, time: number, screenX = x, screenY = y): void {
  const screenMismatch = Math.abs(screenX - x) < 5 && Math.abs(screenY - y) < 5;
  tracking.mouseEvents.push({
    type: 'move',
    x,
    y,
    screenX,
    screenY,
    time,
    screenMismatch,
  });
  tracking.lastMousePos = { x, y };
  tracking.lastActivityTime = time;
  if (screenMismatch) {
    tracking.cdpLeakChecks.push({ suspicious: true });
  } else {
    tracking.cdpLeakChecks.push({ suspicious: false });
  }
}

function addKeystroke(time: number): void {
  tracking.keyEvents.push({
    type: 'down',
    time,
    isTrusted: true,
    hasKeyCode: true,
  });
  tracking.keyEvents.push({
    type: 'up',
    time,
    isTrusted: true,
    hasKeyCode: true,
  });
  tracking.keystrokeTimes.push(time);
  tracking.totalKeystrokes++;
  tracking.lastActivityTime = time;
}

describe('behavioral feature extraction', () => {
  beforeEach(() => {
    resetTracking();
    tracking.formStartTime = Date.now();
    tracking.firstFocusTime = Date.now();
  });

  it('produces a feature vector with five dimensions', () => {
    const vector = computeBehavioralFeatureVector(tracking);
    expect(vector.pointer).toBeDefined();
    expect(vector.keyboard).toBeDefined();
    expect(vector.form).toBeDefined();
    expect(vector.session).toBeDefined();
    expect(vector.cdp).toBeDefined();
  });

  it('detects uniform mouse timing and straight lines as pointer anomalies', () => {
    const t0 = Date.now();
    for (let i = 0; i < 60; i++) {
      // straight line right, paced at a non-refresh interval (10ms)
      addMouseMove(i * 5, 100, t0 + i * 10);
    }

    const pointer = extractPointerFeatures(tracking);
    expect(pointer.score).toBeGreaterThanOrEqual(0.25);
    expect(pointer.flags).toContain('tooManyStraightLines');
    expect(pointer.flags).toContain('uniformEventTiming');
  });

  it('does not flag frame-paced delivery timing as uniformEventTiming', () => {
    const t0 = Date.now();
    for (let i = 0; i < 60; i++) {
      // Alternating 16/17ms delivery like a real 60Hz refresh cadence, with a
      // wandering path so straightness is not a factor.
      addMouseMove(i * 5 + Math.sin(i * 0.8) * 12, 100 + Math.cos(i * 0.6) * 10, t0 + i * 16 + (i % 2));
    }

    const pointer = extractPointerFeatures(tracking);
    expect(pointer.flags).not.toContain('uniformEventTiming');
  });

  it('curved, jittered human-like movement is not flagged as straight lines', () => {
    const t0 = Date.now();
    for (let i = 0; i < 60; i++) {
      // A meandering path with sub-pixel scale wobble; deltas stay small like
      // real pointer input.
      const x = i * 4 + Math.sin(i * 0.7) * 15 + (i % 3);
      const y = 100 + Math.sin(i * 0.4) * 20 + Math.cos(i * 1.3) * 3;
      addMouseMove(x, y, t0 + i * 17);
    }

    const pointer = extractPointerFeatures(tracking);
    expect(pointer.flags).not.toContain('tooManyStraightLines');
    expect(pointer.flags).not.toContain('uniformPointerVelocity');
  });

  it('does not treat absence of overshoots as automation evidence', () => {
    const t0 = Date.now();
    for (let i = 0; i < 45; i++) {
      const x = 20 + i * 4;
      const y = 80 + i * 1.5 + Math.pow(i / 8, 2);
      addMouseMove(x, y, t0 + i * 16 + (i % 2));
    }

    const pointer = extractPointerFeatures(tracking);
    expect(pointer.flags).not.toContain('noOvershoots');
  });

  it('zigzag direction reversals are not flagged as straight lines', () => {
    const t0 = Date.now();
    for (let i = 0; i < 60; i++) {
      const x = i * 4;
      const y = 100 + (i % 2 === 0 ? 0 : 30);
      addMouseMove(x, y, t0 + i * 20);
    }

    const pointer = extractPointerFeatures(tracking);
    expect(pointer.flags).not.toContain('tooManyStraightLines');
  });

  it('detects super-human typing speed as a keyboard anomaly', () => {
    const t0 = Date.now();
    tracking.firstFocusTime = t0;
    tracking.submitTime = t0 + 250;
    for (let i = 0; i < 20; i++) {
      addKeystroke(t0 + i * 10);
    }

    const keyboard = extractKeyboardFeatures(tracking);
    expect(keyboard.score).toBeGreaterThanOrEqual(0.25);
    expect(keyboard.flags).toContain('superHumanCps');
    expect(keyboard.flags).toContain('tooFastCompletion');
  });

  it('classifies autofill-like patterns as human-like', () => {
    document.body.innerHTML = `
      <form id="login-form">
        <input type="email" id="email" value="autofilled@example.com" />
        <input type="password" id="password" />
      </form>
    `;
    onFormFocus({ isTrusted: true } as unknown as FocusEvent);
    const inputEvent = {
      isTrusted: true,
      inputType: 'insertReplacementText',
      target: document.getElementById('email'),
      bubbles: true,
    } as unknown as InputEvent;
    onFormInput(inputEvent);
    tracking.hasTrustedInput = true;
    tracking.totalKeystrokes = 0;
    tracking.firstFocusTime = Date.now() - 1500;
    tracking.submitTime = Date.now();

    const form = extractFormFeatures(tracking);
    expect(form.score).toBe(0);
    expect(form.flags).toContain('autofillLike');
  });

  it('requires corroboration before flagging a high anomaly summary', () => {
    const t0 = Date.now();
    for (let i = 0; i < 20; i++) {
      addMouseMove(i * 5, 100, t0 + i * 16);
    }
    const vector = computeBehavioralFeatureVector(tracking);
    const summary = summarizeBehavioralAnomaly(vector);
    expect(summary.corroboratingDimensions).toBeGreaterThanOrEqual(1);
    expect(summary.maxScore).toBe(vector.pointer.score);
  });

  it('detects CDP mouse leak when screenX equals clientX with window offset', () => {
    Object.defineProperty(window, 'screenX', { value: 100, configurable: true });
    Object.defineProperty(window, 'screenY', { value: 100, configurable: true });

    for (let i = 0; i < 50; i++) {
      addMouseMove(50, 50, Date.now() + i * 16, 50, 50);
    }

    const cdp = extractCDPFeatures(tracking);
    expect(cdp.score).toBeGreaterThanOrEqual(0.5);
    expect(cdp.flags).toContain('cdpScreenCoordinateLeak');
  });
});
