import { expect, test } from '@playwright/test';

test.describe('interaction input fidelity', () => {
  test('raw CDP input exposes pressure and keyboard-code fidelity artifacts', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'raw CDP injection is Chromium-specific');

    await page.goto('/interactions.html');
    const cdp = await page.context().newCDPSession(page);

    await page.focus('#password');
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a' });

    await page.fill('#email', 'test@example.com');
    await page.fill('#password', 'hunter2');

    const box = await page.locator('button[type="submit"]').boundingBox();
    if (!box) throw new Error('submit button not visible');
    const x = Math.round(box.x + box.width / 2);
    const y = Math.round(box.y + box.height / 2);

    await Promise.all(Array.from({ length: 24 }, (_, i) => cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: Math.max(1, x - (24 - i) * 4),
      y: Math.max(1, y - (24 - i) * 2),
    })));
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });

    // Even if the raw click does not activate the button in a future Chromium,
    // the input evidence has already been captured; requestSubmit only drives
    // the page's analysis phase.
    await page.evaluate(() => (document.getElementById('login-form') as HTMLFormElement).requestSubmit());
    await page.waitForFunction(
      () => Boolean((window as unknown as { lastInteractionScoring?: unknown }).lastInteractionScoring),
      undefined,
      { timeout: 10_000 }
    );

    const scoring = await page.evaluate(() => (window as unknown as {
      lastInteractionScoring: {
        tests: Record<string, { findings?: Array<{ status: string; severity?: string; reason?: string }> }>;
      };
    }).lastInteractionScoring);

    const inputFindings = scoring.tests.hasCDPInputFidelityIssue?.findings ?? [];
    const pressure = inputFindings.find(f => f.reason === 'mouse-pointerdown-pressure-zero');
    const keyboard = inputFindings.find(f => f.reason === 'keydown-key-without-code');

    expect(pressure?.status).toBe('finding');
    expect(['weak', 'medium']).toContain(pressure?.severity);
    expect(keyboard?.status).toBe('finding');
    expect(keyboard?.severity).toBe('weak');
  });

  test('ordinary high-level browser input does not trigger input-fidelity findings', async ({ page }) => {
    await page.goto('/interactions.html');

    await page.mouse.move(20, 20);
    for (let i = 1; i <= 8; i++) {
      await page.mouse.move(20 + i * 12, 20 + i * 7);
      await page.waitForTimeout(18);
    }

    await page.click('#email');
    await page.keyboard.type('test@example.com', { delay: 35 });
    await page.click('#password');
    await page.keyboard.type('hunter2', { delay: 45 });
    await page.mouse.move(120, 120);
    await page.click('button[type="submit"]');

    await page.waitForFunction(
      () => Boolean((window as unknown as { lastInteractionScoring?: unknown }).lastInteractionScoring),
      undefined,
      { timeout: 10_000 }
    );

    const scoring = await page.evaluate(() => (window as unknown as {
      lastInteractionScoring: {
        tests: Record<string, { findings?: Array<{ status: string; severity?: string; reason?: string }> }>;
      };
    }).lastInteractionScoring);

    const scoredInputFindings = (scoring.tests.hasCDPInputFidelityIssue?.findings ?? [])
      .filter(f => f.status === 'finding' && f.severity !== 'info');
    expect(scoredInputFindings).toEqual([]);
  });
});
