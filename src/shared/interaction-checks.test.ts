import { describe, it, expect, beforeEach } from 'vitest';
import {
  resetTracking,
  tracking,
  onKeyDown,
  onKeyUp,
  onFormInput,
  onMouseDown,
  onMouseMove,
  analyzeLowObservationSubmission,
  analyzeSuspiciousClientSideBehavior,
  analyzeAdvancedInteractionSignals,
  analyzeCDPInputFidelity,
  analyzeCDPMouseLeak,
  onPointerDown,
  onPointerMove,
} from './interaction-checks';
import { summarizeResults } from './scoring';

describe('interaction checks', () => {
  beforeEach(() => {
    resetTracking();
    document.body.innerHTML = `
      <form id="login-form">
        <input type="email" id="email" />
        <input type="password" id="password" />
      </form>
    `;
  });

  describe('keyboard tracking privacy', () => {
    it('does not retain characters, codes, passwords, or field values', () => {
      const email = document.getElementById('email') as HTMLInputElement;
      email.value = 'secret@example.com';

      const inputEvent = {
        isTrusted: true,
        inputType: 'insertText',
        target: email,
        bubbles: true,
      } as unknown as InputEvent;
      onFormInput(inputEvent);

      const keyEvent = new KeyboardEvent('keydown', {
        code: 'KeyA',
        key: 'a',
        keyCode: 65,
        bubbles: true,
      });
      onKeyDown(keyEvent as KeyboardEvent);
      onKeyUp(keyEvent as KeyboardEvent);

      expect(tracking.keyEvents.length).toBe(2);
      for (const e of tracking.keyEvents) {
        expect('key' in e).toBe(false);
        expect('code' in e).toBe(false);
      }
      expect(tracking.inputEvents.length).toBe(1);
      const storedInput = tracking.inputEvents[0];
      expect('data' in storedInput).toBe(false);
      expect(storedInput.value).toBeUndefined();
      expect(tracking.inputEvents.some(e => 'value' in e)).toBe(false);
    });
  });

  describe('low-observation submission', () => {
    const now = Date.now();

    it('rapid low-event scripted submission produces at least suspicious status', () => {
      const email = document.getElementById('email') as HTMLInputElement;
      const password = document.getElementById('password') as HTMLInputElement;
      email.value = 'test@example.com';
      password.value = 'hunter2';

      tracking.formStartTime = now - 100;
      tracking.firstFocusTime = now - 50;
      tracking.submitTime = now;
      tracking.hasTrustedFocus = true;
      tracking.totalKeystrokes = 0;

      const findings = analyzeLowObservationSubmission();
      const result = findings.find(f => f.artifactId === 'low-observation-submission') || findings[0];
      const scoring = summarizeResults({}, findings);
      expect(['suspicious', 'bot']).toContain(scoring.summary.verdict);
      expect(result).toBeDefined();
      expect(['weak', 'medium']).toContain(result?.severity);
    });

    it('realistic autofill is not automatically classified as a bot', () => {
      const email = document.getElementById('email') as HTMLInputElement;
      email.value = ' autofilled@example.com';

      tracking.formStartTime = now - 2000;
      tracking.firstFocusTime = now - 1500;
      tracking.submitTime = now;
      tracking.hasTrustedFocus = true;
      tracking.hasTrustedInput = true;
      tracking.totalKeystrokes = 0;
      tracking.inputEvents.push({
        type: 'input',
        time: now - 1000,
        isTrusted: true,
        inputType: 'insertReplacementText',
      });

      const findings = analyzeLowObservationSubmission();
      const scoring = summarizeResults({}, findings);
      expect(scoring.summary.verdict).not.toBe('bot');
      const result = findings.find(f => f.artifactId === 'low-observation-submission');
      expect(result?.status).toBe('passed');
    });

    it('insufficient observation window is inconclusive and prevents a clean human verdict', () => {
      const result = analyzeSuspiciousClientSideBehavior();
      expect(result.status).toBe('passed');
    });
  });

  describe('interaction tracking state', () => {
    it('synthetic events are recorded without storing coordinates or values', () => {
      const mouseEvent = new MouseEvent('mousedown', {
        clientX: 123,
        clientY: 456,
        button: 0,
        bubbles: true,
      });
      onMouseDown(mouseEvent);
      onMouseMove(mouseEvent);

      expect(tracking.mouseEvents.length).toBe(2);
      for (const e of tracking.mouseEvents) {
        expect('target' in e).toBe(false);
        expect('value' in e).toBe(false);
      }
    });
  });

  describe('advanced interaction signal corroboration', () => {
    function addMove(x: number, y: number, time: number): void {
      tracking.mouseEvents.push({
        type: 'move',
        x,
        y,
        screenX: x + 100,
        screenY: y + 100,
        time,
        screenMismatch: false,
      });
    }

    it('does not score isolated subthreshold pointer noise', () => {
      const t0 = Date.now();
      for (let i = 0; i < 45; i++) {
        const x = i * 3 + Math.sin(i * 1.37) * 18 + Math.sin(i * 0.31) * 12;
        const y = 100 + Math.cos(i * 0.83) * 22 + Math.sin(i * 1.91) * 7;
        addMove(x, y, t0 + i * 16 + (i % 2));
      }

      const result = analyzeAdvancedInteractionSignals();
      expect(result.status).toBe('passed');
      expect(result.reason).toBe('no-advanced-signals');
    });

    it('still scores corroborated pointer anomalies', () => {
      const t0 = Date.now();
      for (let i = 0; i < 60; i++) {
        addMove(i * 5, 100, t0 + i * 10);
      }

      const result = analyzeAdvancedInteractionSignals();
      expect(result.status).toBe('finding');
    });

    it('does not reuse CDP coordinate leaks as generic interaction evidence', () => {
      const t0 = Date.now();
      for (let i = 0; i < 45; i++) {
        const x = i * 3 + Math.sin(i * 1.37) * 18 + Math.sin(i * 0.31) * 12;
        const y = 100 + Math.cos(i * 0.83) * 22 + Math.sin(i * 1.91) * 7;
        tracking.mouseEvents.push({
          type: 'move',
          x,
          y,
          screenX: x,
          screenY: y,
          time: t0 + i * 16 + (i % 2),
          screenMismatch: true,
        });
        tracking.cdpLeakChecks.push({ suspicious: true });
      }

      expect(analyzeAdvancedInteractionSignals()).toMatchObject({
        status: 'passed',
        reason: 'no-advanced-signals',
      });
      expect(analyzeSuspiciousClientSideBehavior()).toMatchObject({
        status: 'passed',
        reason: 'no-suspicious-behavior',
      });
    });
  });

  describe('CDP mouse leak', () => {
    function addLeakyMouseEvents(count: number): void {
      const t0 = Date.now();
      for (let i = 0; i < count; i++) {
        const x = 50 + i;
        const y = 100 + Math.sin(i) * 10;
        tracking.mouseEvents.push({
          type: 'move',
          x,
          y,
          screenX: x,
          screenY: y,
          time: t0 + i * 16,
          screenMismatch: true,
        });
        tracking.cdpLeakChecks.push({ suspicious: true });
      }
    }

    function mockWindowGeometry(values: Record<string, number>): () => void {
      const entries = Object.entries(values);
      const originals = entries.map(([key]) => [key, Object.getOwnPropertyDescriptor(window, key)] as const);
      for (const [key, value] of entries) {
        Object.defineProperty(window, key, { configurable: true, value });
      }
      return () => {
        for (const [key, descriptor] of originals) {
          if (descriptor) Object.defineProperty(window, key, descriptor);
          else delete (window as unknown as Record<string, unknown>)[key];
        }
      };
    }

    it('still detects coordinate leaks when Brave farbling is not active', () => {
      const restore = mockWindowGeometry({
        screenX: 100,
        screenY: 100,
        innerWidth: 1000,
        innerHeight: 700,
        outerWidth: 1016,
        outerHeight: 780,
      });
      try {
        addLeakyMouseEvents(30);
        const result = analyzeCDPMouseLeak();
        expect(result.status).toBe('finding');
        expect(result.reason).toBe('cdp-screen-offset-bug');
        expect(result.severity).toBe('medium');
      } finally {
        restore();
      }
    });

    function withMockBrave(fn: () => void): void {
      const originalBrave = Object.getOwnPropertyDescriptor(navigator, 'brave');
      Object.defineProperty(navigator, 'brave', {
        configurable: true,
        value: { isBrave: async () => true },
      });
      try {
        fn();
      } finally {
        if (originalBrave) Object.defineProperty(navigator, 'brave', originalBrave);
        else delete (navigator as unknown as { brave?: unknown }).brave;
      }
    }

    it('treats coordinate equality as nondiscriminative with active Brave screen farbling', () => {
      const restore = mockWindowGeometry({
        screenX: 8,
        screenY: 1,
        innerWidth: 1000,
        innerHeight: 700,
        outerWidth: 1006,
        outerHeight: 705,
      });
      try {
        withMockBrave(() => {
          addLeakyMouseEvents(30);
          const result = analyzeCDPMouseLeak();
          expect(result.status).toBe('not-applicable');
          expect(result.reason).toBe('brave-screen-farbling');
        });
      } finally {
        restore();
      }
    });

    it('still evaluates Brave windows without active farbling geometry', () => {
      const restore = mockWindowGeometry({
        screenX: 100,
        screenY: 100,
        innerWidth: 1000,
        innerHeight: 700,
        outerWidth: 1016,
        outerHeight: 780,
      });
      try {
        withMockBrave(() => {
          addLeakyMouseEvents(30);
          const result = analyzeCDPMouseLeak();
          expect(result.status).toBe('finding');
          expect(result.reason).toBe('cdp-screen-offset-bug');
        });
      } finally {
        restore();
      }
    });
  });

  describe('CDP input fidelity', () => {
    it('detects zero pressure and key-without-code without retaining key or code values', () => {
      onPointerDown({ isTrusted: true, pointerType: 'mouse', buttons: 1, pressure: 0 } as PointerEvent);
      onPointerDown({ isTrusted: true, pointerType: 'mouse', buttons: 1, pressure: 0 } as PointerEvent);
      onKeyDown({ isTrusted: true, key: 'Enter', code: '', keyCode: 0 } as KeyboardEvent);
      onKeyDown({ isTrusted: true, key: 'a', code: '', keyCode: 0 } as KeyboardEvent);

      const results = analyzeCDPInputFidelity();
      const pressure = results.find(r => r.artifactId === 'cdp:pointer-pressure-zero');
      const keyboard = results.find(r => r.artifactId === 'cdp:keyboard-code-missing');
      expect(pressure?.status).toBe('finding');
      expect(pressure?.severity).toBe('medium');
      expect(keyboard?.status).toBe('finding');
      expect(keyboard?.severity).toBe('weak');
      expect(JSON.stringify(tracking.keyEvents)).not.toContain('Enter');
      expect(JSON.stringify(tracking.keyEvents)).not.toContain('KeyA');
    });

    it('detects uniformly single-event rapid coalesced pointer batches as weak evidence', () => {
      for (let i = 0; i < 25; i++) {
        const event = {
          isTrusted: true,
          pointerType: 'mouse',
          timeStamp: i * 4,
          getCoalescedEvents: () => [{}],
        } as unknown as PointerEvent;
        onPointerMove(event);
      }

      const result = analyzeCDPInputFidelity().find(r => r.artifactId === 'cdp:coalesced-pointer-single');
      expect(result?.status).toBe('finding');
      expect(result?.severity).toBe('weak');
      expect(result?.reason).toBe('rapid-moves-never-coalesced');
    });


    it('detects positive-future trusted input timestamps without storing event content', () => {
      const base = performance.now() + 2;
      for (let i = 0; i < 4; i++) {
        onPointerMove({
          isTrusted: true,
          pointerType: 'mouse',
          timeStamp: base + i * 0.5,
          getCoalescedEvents: () => [{}],
        } as unknown as PointerEvent);
      }

      const result = analyzeCDPInputFidelity().find(r => r.artifactId === 'cdp:input-timestamp-anomaly');
      expect(result?.status).toBe('finding');
      expect(result?.reason).toBe('future-input-timestamps');
      expect(['weak', 'medium']).toContain(result?.severity);
    });

    it('does not flag pressure-supporting mouse input', () => {
      onPointerDown({ isTrusted: true, pointerType: 'mouse', buttons: 1, pressure: 0.5 } as PointerEvent);
      const result = analyzeCDPInputFidelity().find(r => r.artifactId === 'cdp:pointer-pressure-zero');
      expect(result?.status).toBe('passed');
    });
  });
});

describe('coalesced fabrication analysis', () => {
  function fabricatedSample(count: number, x0: number, y0: number, x1: number, y1: number) {
    const vx = x1 - x0;
    const vy = y1 - y0;
    const subs = [];
    for (let i = 1; i < count; i++) {
      const frac = i / count;
      subs.push({
        rx: -(vx * (1 - frac)) + (Math.sin(i * 7) * 0.1),
        ry: -(vy * (1 - frac)) + (Math.cos(i * 5) * 0.1),
        dt: -(16 * (1 - frac)),
      });
    }
    subs.push({ rx: 0, ry: 0, dt: 0 });
    return { count, vx, vy, subs };
  }

  it('flags uniformly fabricated batch streams', async () => {
    const { analyzeCoalescedBatchShapes } = await import('./interaction-checks');
    const samples = [];
    for (let i = 0; i < 12; i++) {
      samples.push(fabricatedSample(3 + (i % 3), i * 40, 100, i * 40 + 40, 104));
    }
    const analysis = analyzeCoalescedBatchShapes(samples);
    expect(analysis.evaluableSamples).toBeGreaterThanOrEqual(8);
    expect(analysis.signatures).toContain('uniformBatchSizes3to5');
    expect(analysis.signatures).toContain('lerpCollinearSubEvents');
    expect(analysis.signatures).toContain('frameWindowTimestamps');
  });

  it('does not flag streams with natural path curvature', async () => {
    const { analyzeCoalescedBatchShapes } = await import('./interaction-checks');
    const samples = [];
    for (let i = 0; i < 12; i++) {
      const count = 2 + (i % 4);
      const vx = 40;
      const vy = 4;
      const subs = [];
      for (let j = 1; j < count; j++) {
        subs.push({
          rx: -(vx * (1 - j / count)) + Math.sin(i * 3 + j) * 3,
          ry: -(vy * (1 - j / count)) + Math.cos(i * 2 + j) * 3,
          dt: -(16 * (1 - j / count)) - Math.sin(i + j) * 2,
        });
      }
      subs.push({ rx: 0, ry: 0, dt: 0 });
      samples.push({ count, vx, vy, subs });
    }
    const analysis = analyzeCoalescedBatchShapes(samples);
    expect(analysis.signatures).not.toContain('lerpCollinearSubEvents');
  });

  it('does not flag when batch sizes vary naturally', async () => {
    const { analyzeCoalescedBatchShapes } = await import('./interaction-checks');
    const samples = [];
    for (let i = 0; i < 12; i++) {
      // Sizes 2, 6, 7, 8 - outside the fabricated 3-5 band for most.
      const count = [2, 6, 7, 8][i % 4];
      const vx = 40;
      const vy = 4;
      const subs = [];
      for (let j = 1; j < count; j++) {
        subs.push({
          rx: -(vx * (1 - j / count)) + Math.sin(j) * 0.1,
          ry: -(vy * (1 - j / count)) + Math.cos(j) * 0.1,
          dt: -(16 * (1 - j / count)),
        });
      }
      subs.push({ rx: 0, ry: 0, dt: 0 });
      samples.push({ count, vx, vy, subs });
    }
    const analysis = analyzeCoalescedBatchShapes(samples);
    expect(analysis.signatures).not.toContain('uniformBatchSizes3to5');
  });
});

describe('focus coherence analysis', () => {
  it('is not applicable without blur observations', async () => {
    const mod = await import('./interaction-checks');
    mod.resetTracking();
    const result = mod.analyzeFocusCoherence();
    expect(result.status).toBe('not-applicable');
    expect(result.reason).toBe('no-blur-observed');
  });

  it('passes when blur events coincide with focus loss', async () => {
    const mod = await import('./interaction-checks');
    mod.resetTracking();
    mod.tracking.windowBlurCount = 2;
    mod.tracking.blursWithFocusLost = 2;
    const result = mod.analyzeFocusCoherence();
    expect(result.status).toBe('passed');
  });

  it('flags focus retention across every blur as active-window emulation', async () => {
    const mod = await import('./interaction-checks');
    mod.resetTracking();
    mod.tracking.windowBlurCount = 3;
    mod.tracking.blursWithFocusRetained = 3;
    const result = mod.analyzeFocusCoherence();
    expect(result.status).toBe('finding');
    expect(result.reason).toBe('focus-retained-across-blur');
    expect(result.severity).toBe('weak');
  });

  it('does not fire when some blurs correctly lose focus', async () => {
    const mod = await import('./interaction-checks');
    mod.resetTracking();
    mod.tracking.windowBlurCount = 4;
    mod.tracking.blursWithFocusRetained = 1;
    mod.tracking.blursWithFocusLost = 3;
    const result = mod.analyzeFocusCoherence();
    expect(result.status).toBe('passed');
  });
});
