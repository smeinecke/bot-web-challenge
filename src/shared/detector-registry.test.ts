import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { getStaticDetectors, getAllDetectors, getInteractionDetectors, runDetectors } from './detector-registry';
import { TEST_DESCRIPTIONS } from './test-descriptions';
import { summarizeResults } from './scoring';
import { createResultElement } from './ui-rendering';
import { type NormalizedTestResult } from './detector-types';

describe('detector registry', () => {

  it('detector counts, descriptions, and documentation stay synchronized', () => {
    const staticCount = getStaticDetectors().length;
    const interactionCount = getAllDetectors().length - staticCount;
    const readme = readFileSync('README.md', 'utf8');
    const agents = readFileSync('AGENTS.md', 'utf8');

    expect(staticCount).toBe(62);
    expect(interactionCount).toBe(9);
    expect(readme).toContain('(62 bot detection signals)');
    expect(agents).toContain('62 static detectors and 9 interaction detectors');
    expect(agents).toContain('(62 static + 9 interaction)');

    const missingDescriptions = getAllDetectors()
      .map(d => d.id)
      .filter(id => !(id in TEST_DESCRIPTIONS));
    expect(missingDescriptions).toEqual([]);
  });

  it('static and interaction configurations contain the same static detector IDs', () => {
    const staticIds = new Set(getStaticDetectors().map(d => d.id));
    const interactionIds = new Set(getInteractionDetectors().map(d => d.id));
    for (const id of staticIds) {
      expect(interactionIds.has(id)).toBe(true);
    }
    expect(getAllDetectors().length).toBe(getStaticDetectors().length + (getInteractionDetectors().length - getStaticDetectors().length));
  });

  it('static and interaction configurations have the same static detector IDs in the same order', () => {
    const staticIds = getStaticDetectors().map(d => d.id);
    const interactionStaticIds = getInteractionDetectors()
      .filter(d => !['insufficientObservationWindow', 'lowObservationSubmission', 'suspiciousClientSideBehavior', 'superHumanSpeed', 'hasCDPMouseLeak', 'hasCDPInputFidelityIssue', 'hasCoalescedFabricationIssue', 'hasFocusCoherenceIssue', 'hasAdvancedBotSignals'].includes(d.id))
      .map(d => d.id);
    expect(interactionStaticIds).toEqual(staticIds);
  });

  it('passing automation-runtime checks use absence wording', async () => {
    const phantom = getStaticDetectors().find(d => d.id === 'isPhantom');
    expect(phantom).toBeDefined();
    const { findings } = await runDetectors([phantom!]);
    expect(findings[0].status).toBe('passed');
    expect(findings[0].description).toBe('No PhantomJS globals found');
  });

  it('legacy worker value comparison is subsumed by the cross-realm engine', () => {
    const staticIds = getStaticDetectors().map(d => d.id);
    expect(staticIds).not.toContain('hasInconsistentWorkerValues');
    expect(staticIds).toContain('hasCrossRealmInconsistency');
  });

  it('UI severity and scoring severity are identical', () => {
    const result: NormalizedTestResult = {
      status: 'finding',
      passed: false,
      severity: 'medium',
      category: 'cdp',
      artifactId: 'cdp:leak',
      context: 'main',
      countsAsIndicator: true,
      scoreContribution: 2,
      value: null,
      description: 'CDP leak detected',
    };

    const el = createResultElement('cdp-leak', result);
    const valueSpan = el.querySelector('.value');
    expect(valueSpan?.classList.contains('medium')).toBe(true);
    expect(valueSpan?.textContent).toBe('MEDIUM');

    const hard: NormalizedTestResult = { ...result, severity: 'hard', scoreContribution: 8 };
    const hardEl = createResultElement('hard-leak', hard);
    const hardSpan = hardEl.querySelector('.value');
    expect(hardSpan?.classList.contains('hard')).toBe(true);
    expect(hardSpan?.textContent).toBe('HARD');
  });

  it('a detector exception is inconclusive, not passed', async () => {
    const { rawResults, findings } = await runDetectors([
      {
        id: 'willThrow',
        artifactId: 'thrower',
        category: 'browser-integrity',
        context: 'main',
        critical: false,
        isAsync: false,
        run: () => { throw new Error('boom'); },
      },
    ]);
    const scoring = summarizeResults(rawResults, findings);
    expect(scoring.tests.willThrow.status).toBe('inconclusive');
    expect(scoring.tests.willThrow.passed).toBe(false);
  });

  it('detector timeout is inconclusive, not passed', async () => {
    const { rawResults, findings } = await runDetectors([
      {
        id: 'willTimeout',
        artifactId: 'timeout',
        category: 'browser-integrity',
        context: 'main',
        critical: false,
        isAsync: true,
        timeoutMs: 50,
        run: async () => new Promise(() => {}),
      },
    ]);
    const scoring = summarizeResults(rawResults, findings);
    expect(scoring.tests.willTimeout.status).toBe('inconclusive');
    expect(scoring.tests.willTimeout.passed).toBe(false);
    expect(findings[0].reason).toBe('detector-timeout');
  });

  it('a non-native thenable detector value is awaited, not normalized as an object', async () => {
    const { findings } = await runDetectors([
      {
        id: 'thenable',
        artifactId: 'thenable',
        category: 'browser-integrity',
        context: 'main',
        critical: false,
        isAsync: true,
        // A foreign-realm promise or custom thenable is not instanceof Promise.
        run: () => ({ then: (resolve: (v: unknown) => void) => resolve(true) }) as unknown as Promise<boolean>,
      },
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0].status).toBe('finding');
  });

  it('a notSupported result with unsupportedPolicy pass is not-applicable, not passed', async () => {
    const { findings } = await runDetectors([
      {
        id: 'unsupportedDet',
        artifactId: 'unsupported:thing',
        category: 'fingerprint',
        context: 'main',
        critical: false,
        isAsync: false,
        unsupportedPolicy: 'pass',
        run: () => ({ notSupported: true }),
      },
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0].status).toBe('not-applicable');
  });

  it('registry-level evidenceFamily is applied to normalized results', async () => {
    const { findings } = await runDetectors([
      {
        id: 'familyDet',
        artifactId: 'family:artifact',
        category: 'fingerprint',
        evidenceFamily: 'test-family',
        context: 'main',
        critical: false,
        isAsync: false,
        run: () => true,
      },
    ]);
    expect(findings[0].evidenceFamily).toBe('test-family');
  });

  it('legacy object evidenceFamily is propagated and kept out of evidence', async () => {
    const { findings } = await runDetectors([
      {
        id: 'dynamicFamilyDet',
        artifactId: 'dynamic-family:artifact',
        category: 'fingerprint',
        context: 'main',
        critical: false,
        isAsync: false,
        run: () => ({ severity: 'medium', evidenceFamily: 'dynamic-family', marker: 'kept' }),
      },
    ]);
    expect(findings[0].evidenceFamily).toBe('dynamic-family');
    expect(findings[0].evidence?.evidenceFamily).toBeUndefined();
    expect(findings[0].evidence?.marker).toBe('kept');
  });

});
