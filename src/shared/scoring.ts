/**
 * Centralized evidence-fusion scoring module for detector results.
 *
 * The scoring engine consumes normalized `DetectionResult[]` values. It
 * deduplicates artifacts by identity, evaluates independent evidence groups,
 * applies cross-context corroboration, and produces a verdict and summary.
 */
import type {
  DetectionCategory,
  DetectionContext,
  DetectionResult,
  DetectionRisk,
  DetectionSeverity,
  DetectionStatus,
  DetectorResults,
  DetectorSummary,
  NormalizedTestResult,
  ScoringResult,
} from './detector-types';

// Severity point values for display score only. Verdict is rule-based.
const SEVERITY_SCORE: Record<DetectionSeverity, number> = {
  info: 0,
  weak: 0.5,
  medium: 2,
  strong: 4,
  hard: 8,
};

const CROSS_CONTEXT_BONUS_PER_EXTRA = 0.25;
const CROSS_CONTEXT_BONUS_MAX = 1.0;

// Verdict rule helpers
const DIRECT_AUTOMATION_CATEGORIES: DetectionCategory[] = ['webdriver', 'cdp', 'automation-global'];

function isDirectAutomationCategory(category: DetectionCategory): boolean {
  return DIRECT_AUTOMATION_CATEGORIES.includes(category);
}

function severityRank(severity: DetectionSeverity): number {
  const rank: Record<DetectionSeverity, number> = {
    info: 0,
    weak: 1,
    medium: 2,
    strong: 3,
    hard: 4,
  };
  return rank[severity];
}

function statusRank(status: DetectionStatus): number {
  const rank: Record<DetectionStatus, number> = {
    'not-applicable': 0,
    passed: 1,
    finding: 2,
    inconclusive: 3,
  };
  return rank[status];
}

/**
 * Deduplicate findings into unique scored artifacts.
 *
 * Artifact identity is `artifactId + ':' + context`. If the same artifact is
 * reported by several detectors, keep the most severe, clearest finding and
 * record all detector IDs. The raw observations are still preserved in the
 * per-detector raw map.
 */
function deduplicateArtifacts(findings: DetectionResult[]): DetectionResult[] {
  const byKey = new Map<string, DetectionResult>();
  // Detector IDs accumulate independently of which finding becomes the
  // representative, so a higher-severity replacement cannot drop reporters.
  const detectorIdsByKey = new Map<string, Set<string>>();
  const evidenceFamiliesByKey = new Map<string, Set<string>>();

  for (const f of findings) {
    if (f.status !== 'finding') continue;
    const key = `${f.artifactId}:${f.context}`;
    const existing = byKey.get(key);
    if (!existing || severityRank(f.severity) > severityRank(existing.severity)) {
      byKey.set(key, f);
    } else if (existing && severityRank(f.severity) === severityRank(existing.severity)) {
      // Keep the standalone one if tied, or the one with an explicit verdict impact.
      if (f.verdictImpact === 'standalone' && existing.verdictImpact !== 'standalone') {
        byKey.set(key, f);
      }
    }

    // Always accumulate detector IDs for the artifact, whether or not the
    // current finding becomes the representative one.
    if (f.detectorId) {
      const ids = detectorIdsByKey.get(key) ?? new Set<string>();
      ids.add(f.detectorId);
      detectorIdsByKey.set(key, ids);
    }
    if (typeof f.evidenceFamily === 'string' && f.evidenceFamily.length > 0) {
      const families = evidenceFamiliesByKey.get(key) ?? new Set<string>();
      families.add(f.evidenceFamily);
      evidenceFamiliesByKey.set(key, families);
    }
  }

  for (const [key, artifact] of byKey) {
    const ids = detectorIdsByKey.get(key);
    if (ids && ids.size > 0) artifact.detectorIds = Array.from(ids).sort();
    const families = evidenceFamiliesByKey.get(key);
    if (!artifact.evidenceFamily && families?.size === 1) {
      artifact.evidenceFamily = Array.from(families)[0];
    }
  }

  return Array.from(byKey.values());
}

/**
 * Compute a cross-context corroboration bonus: when the same artifactId is
 * observed in multiple independent contexts, a small score bonus is added,
 * capped so it cannot produce a bot verdict by itself.
 */
function crossContextBonus(scoredArtifacts: DetectionResult[]): number {
  const contextsByArtifact = new Map<string, Set<DetectionContext>>();
  for (const a of scoredArtifacts) {
    if (a.severity === 'info') continue;
    const set = contextsByArtifact.get(a.artifactId) ?? new Set<DetectionContext>();
    set.add(a.context);
    contextsByArtifact.set(a.artifactId, set);
  }

  let bonus = 0;
  for (const contexts of contextsByArtifact.values()) {
    const extra = Math.max(0, contexts.size - 1);
    bonus += Math.min(extra * CROSS_CONTEXT_BONUS_PER_EXTRA, CROSS_CONTEXT_BONUS_MAX);
  }
  return bonus;
}

interface IndependentEvidenceGroup {
  key: string;
  label: string;
  categories: DetectionCategory[];
  evidenceFamilies: string[];
  maxSeverity: DetectionSeverity;
  count: number;
}

/**
 * Collect independent evidence groups. Artifacts carrying an explicit evidence
 * family are grouped by family, because different manipulation pipelines
 * (canvas noise vs audio noise) require independent implementation effort even
 * when they surface in the same category - a browser does not accidentally
 * noise both. Family-less artifacts fall back to grouping by category, since
 * unannotated evidence within a category may share a root cause.
 *
 * False-positive control: canvas-output-manipulation and
 * geometry-output-manipulation are treated as ONE group, because legitimate
 * privacy browsers (Brave-style farbling) noise both surfaces together. Audio
 * output noise has no legitimate explanation in any stock or privacy browser,
 * so a canvas/geometry group plus an audio group remains decisive.
 */
const PRIVACY_CORRELATED_FAMILIES = new Set([
  'canvas-output-manipulation',
  'geometry-output-manipulation',
]);

function independenceKey(artifact: DetectionResult): string {
  const family = artifact.evidenceFamily;
  if (typeof family === 'string' && family.length > 0) {
    if (PRIVACY_CORRELATED_FAMILIES.has(family)) {
      return 'family:privacy-farbling-surfaces';
    }
    return `family:${family}`;
  }
  return `category:${artifact.category}`;
}

function collectIndependentEvidenceGroups(scoredArtifacts: DetectionResult[]): IndependentEvidenceGroup[] {
  const artifacts = scoredArtifacts.filter(
    a => a.status === 'finding' && a.severity !== 'info'
  );

  const byKey = new Map<string, DetectionResult[]>();
  for (const artifact of artifacts) {
    const key = independenceKey(artifact);
    const list = byKey.get(key) ?? [];
    list.push(artifact);
    byKey.set(key, list);
  }

  return Array.from(byKey.entries()).map(([key, groupArtifacts]) => {
    const categories = Array.from(new Set(groupArtifacts.map(a => a.category))).sort();
    const evidenceFamilies = Array.from(
      new Set(groupArtifacts.map(a => a.evidenceFamily).filter((f): f is string => typeof f === 'string' && f.length > 0))
    ).sort();
    const maxSeverity = groupArtifacts.reduce<DetectionSeverity>(
      (max, a) => severityRank(a.severity) > severityRank(max) ? a.severity : max,
      'info'
    );
    const label = key.startsWith('family:') ? key : categories[0];
    return {
      key,
      label,
      categories,
      evidenceFamilies,
      maxSeverity,
      count: groupArtifacts.length,
    };
  }).sort((a, b) =>
    severityRank(b.maxSeverity) - severityRank(a.maxSeverity)
  );
}

export interface VerdictDecision {
  verdict: 'human' | 'suspicious' | 'bot' | 'unknown';
  rule: string;
  score: number;
  displayScore: number;
}

function computeDisplayScore(scoredArtifacts: DetectionResult[]): number {
  return Math.round(
    (scoredArtifacts
      .filter(a => a.status === 'finding' && a.severity !== 'info')
      .reduce((sum, a) => sum + SEVERITY_SCORE[a.severity], 0) +
      crossContextBonus(scoredArtifacts)) *
      10
  ) / 10;
}

function decideVerdict(
  scoredArtifacts: DetectionResult[],
  allFindings: DetectionResult[],
  evidenceGroups: IndependentEvidenceGroup[]
): VerdictDecision {
  const displayScore = computeDisplayScore(scoredArtifacts);

  // 0. Standalone strong/hard evidence is decisive on its own, regardless of
  //    the broad automation-category classification. This allows specific
  //    direct markers (e.g. iframe override, zero outer dimensions, real CDP
  //    marker in a blob iframe) to remain independently conclusive.
  const standalone = scoredArtifacts.filter(
    a => a.status === 'finding' && a.verdictImpact === 'standalone' && (a.severity === 'strong' || a.severity === 'hard')
  );
  if (standalone.length > 0) {
    const artifact = standalone.sort((a, b) => severityRank(b.severity) - severityRank(a.severity))[0];
    return {
      verdict: 'bot',
      rule: `standalone:${artifact.category}:${artifact.artifactId}`,
      score: displayScore,
      displayScore,
    };
  }

  const hard = scoredArtifacts.filter(a => a.severity === 'hard');
  const strongAutomation = scoredArtifacts.filter(
    a => a.severity === 'strong' && isDirectAutomationCategory(a.category)
  );

  // 1. Hard evidence is conclusive.
  if (hard.length > 0) {
    const artifact = hard[0];
    return {
      verdict: 'bot',
      rule: `hard:${artifact.category}:${artifact.artifactId}`,
      score: displayScore,
      displayScore,
    };
  }

  // 2. Strong direct automation evidence is sufficient on its own.
  if (strongAutomation.length > 0) {
    const artifact = strongAutomation[0];
    return {
      verdict: 'bot',
      rule: `strong-direct:${artifact.category}:${artifact.artifactId}`,
      score: displayScore,
      displayScore,
    };
  }

  const mediumPlusGroups = evidenceGroups.filter(
    e => e.maxSeverity === 'medium' || e.maxSeverity === 'strong' || e.maxSeverity === 'hard'
  );
  const weakGroups = evidenceGroups.filter(e => e.maxSeverity === 'weak');

  // 3. Two independent medium-or-strong categories.
  if (mediumPlusGroups.length >= 2) {
    return {
      verdict: 'bot',
      rule: `two-independent-medium-categories:${mediumPlusGroups.map(c => c.label).join(',')}`,
      score: displayScore,
      displayScore,
    };
  }

  // 4. One medium-or-stronger category plus at least two weak findings from
  //    independent categories (and those weak categories must not be the
  //    medium-plus category). Strong non-direct evidence must corroborate at
  //    least as strongly as medium evidence.
  if (mediumPlusGroups.length === 1) {
    const mediumGroup = mediumPlusGroups[0].key;
    const independentWeak = weakGroups.filter(w => w.key !== mediumGroup);
    if (independentWeak.length >= 2) {
      return {
        verdict: 'bot',
        rule: `medium-plus-weak:${mediumPlusGroups[0].label}+${independentWeak.map(w => w.label).join(',')}`,
        score: displayScore,
        displayScore,
      };
    }
  }

  // 5. Weak findings from several independent categories corroborate.
  if (weakGroups.length >= 3) {
    return {
      verdict: 'bot',
      rule: `weak-corroboration:${weakGroups.map(w => w.label).join(',')}`,
      score: displayScore,
      displayScore,
    };
  }

  // 6. Unknown / reduced detection coverage when critical checks are inconclusive.
  //    This is checked BEFORE the suspicious branch so an inconclusive critical
  //    detector is not obscured by a weaker unrelated finding.
  const criticalInconclusive = allFindings.filter(
    f => f.critical && f.status === 'inconclusive'
  ).length;
  if (criticalInconclusive > 0) {
    return {
      verdict: 'unknown',
      rule: 'critical-inconclusive',
      score: displayScore,
      displayScore,
    };
  }

  // 7. Suspicious: a single medium category, or weak findings from at least two
  //    independent categories, or one medium category plus any weak corroboration.
  if (mediumPlusGroups.length === 1) {
    return {
      verdict: 'suspicious',
      rule: `single-medium-category:${mediumPlusGroups.map(c => c.label).join(',')}`,
      score: displayScore,
      displayScore: displayScore,
    };
  }

  if (weakGroups.length >= 2) {
    return {
      verdict: 'suspicious',
      rule: `two-weak-categories:${weakGroups.map(w => w.label).join(',')}`,
      score: displayScore,
      displayScore: displayScore,
    };
  }

  // 8. No evidence of automation (a single weak finding is not enough).
  return {
    verdict: 'human',
    rule: 'no-automation-evidence',
    score: displayScore,
    displayScore,
  };
}

function computeRisk(
  verdict: 'human' | 'suspicious' | 'bot' | 'unknown',
  scoredArtifacts: DetectionResult[]
): DetectionRisk {
  const evidence = scoredArtifacts.filter(a => a.status === 'finding' && a.severity !== 'info');
  const hasHard = evidence.some(a => a.severity === 'hard');

  if (verdict === 'bot') {
    // Confirmed is reserved for hard-automation evidence; other bot verdicts are high risk.
    return hasHard ? 'confirmed' : 'high';
  }

  if (verdict === 'unknown') {
    return 'medium';
  }

  if (verdict === 'suspicious') {
    return 'medium';
  }

  return 'low';
}

function computeConfidence(displayScore: number, coverage: number): number {
  // Confidence that the (risk, coverage) tuple is accurate. Full coverage with no
  // evidence is considered high confidence; strong evidence partially compensates
  // for reduced coverage but the formula is deliberately conservative.
  const evidenceConfidence = Math.min(1, displayScore / SEVERITY_SCORE.hard);
  return Math.round((coverage + (1 - coverage) * evidenceConfidence) * 100) / 100;
}

/**
 * Build per-detector test view from the raw map and the flat findings list.
 */
function buildTests(
  rawResults: DetectorResults,
  findings: DetectionResult[],
  scoredArtifacts: DetectionResult[]
): Record<string, NormalizedTestResult> {
  const byDetector = new Map<string, DetectionResult[]>();
  for (const f of findings) {
    const id = f.detectorId ?? 'unknown';
    const list = byDetector.get(id) ?? [];
    list.push(f);
    byDetector.set(id, list);
  }

  const tests: Record<string, NormalizedTestResult> = {};
  for (const [detectorId, raw] of Object.entries(rawResults)) {
    const detectorFindings = byDetector.get(detectorId) ?? [];

    // Select the most severe non-passed result for this detector. Not-applicable
    // has lower precedence than finding/inconclusive because it means the detector
    // could not evaluate this environment.
    const sorted = [...detectorFindings].sort((a, b) => {
      if (a.status === 'finding' && b.status !== 'finding') return -1;
      if (b.status === 'finding' && a.status !== 'finding') return 1;
      if (a.status === 'finding' && b.status === 'finding') {
        return severityRank(b.severity) - severityRank(a.severity);
      }
      return statusRank(b.status) - statusRank(a.status);
    });
    const primary = sorted[0];

    const status: DetectionStatus = primary?.status ?? 'passed';
    const passed = status === 'passed' || status === 'not-applicable';

    // Use the most severe result for the per-detector display; if all passed,
    // the helper status is 'info'.
    let severity: DetectionSeverity = primary?.severity ?? 'info';
    if (status === 'passed' || status === 'not-applicable') severity = 'info';

    // Score contribution is derived from the deduplicated artifacts that this
    // detector reported. If the detector reported a finding that was merged into
    // a shared artifact, it still receives that artifact's contribution.
    const contributedArtifacts = scoredArtifacts.filter(a =>
      a.detectorId === detectorId || (a.detectorIds?.includes(detectorId))
    );
    const scoreContribution = contributedArtifacts
      .filter(a => a.status === 'finding' && a.severity !== 'info')
      .reduce((sum, a) => sum + SEVERITY_SCORE[a.severity], 0);

    tests[detectorId] = {
      status,
      passed,
      severity,
      category: primary?.category,
      artifactId: primary?.artifactId,
      context: primary?.context,
      countsAsIndicator: status === 'finding' && severity !== 'info',
      scoreContribution,
      value: raw,
      description: (primary?.description) ?? null,
      findings: detectorFindings,
    };
  }

  return tests;
}

/**
 * Summarize normalized detection results into a scoring result.
 *
 * `rawResults` preserves the legacy per-detector map for JSON/debug output.
 * `findings` is the flat list of structured results emitted by the runner.
 */
export function summarizeResults(
  rawResults: DetectorResults,
  findings: DetectionResult[]
): ScoringResult {
  const scoredArtifacts = deduplicateArtifacts(findings);
  const evidenceGroups = collectIndependentEvidenceGroups(scoredArtifacts);

  const { verdict, rule, score, displayScore } = decideVerdict(scoredArtifacts, findings, evidenceGroups);

  const counts = {
    info: 0,
    weak: 0,
    medium: 0,
    strong: 0,
    hard: 0,
  };
  let passedCount = 0;
  let findingCount = 0;
  let inconclusiveCount = 0;
  let notApplicableCount = 0;

  for (const f of findings) {
    if (f.status === 'passed') {
      passedCount++;
      counts.info++;
    } else if (f.status === 'inconclusive') {
      inconclusiveCount++;
      counts.info++;
    } else if (f.status === 'not-applicable') {
      notApplicableCount++;
      counts.info++;
    } else {
      findingCount++;
      counts[f.severity]++;
    }
  }

  // Coverage is grouped by detector ID, not by individual finding. A detector is
  // complete when it has no inconclusive required (non-not-applicable) results.
  const byDetector = new Map<string, DetectionResult[]>();
  for (const f of findings) {
    if (!f.detectorId) continue;
    const list = byDetector.get(f.detectorId) ?? [];
    list.push(f);
    byDetector.set(f.detectorId, list);
  }

  let criticalTotal = 0;
  let criticalCompleted = 0;
  let criticalInconclusive = 0;
  let criticalNotApplicable = 0;

  for (const [_, list] of byDetector) {
    const primary = list.find(f => f.critical);
    if (!primary) continue;
    criticalTotal++;
    const hasInconclusive = list.some(f => f.critical && f.status === 'inconclusive');
    const allNotApplicable = list.every(f => f.critical && f.status === 'not-applicable');
    if (hasInconclusive) {
      criticalInconclusive++;
    } else if (allNotApplicable) {
      criticalNotApplicable++;
      // Count not-applicable critical detectors as completed for coverage, because
      // they cannot run in this environment/mode.
      criticalCompleted++;
    } else {
      criticalCompleted++;
    }
  }

  const coverage = criticalTotal > 0 ? criticalCompleted / criticalTotal : 1;

  const uniqueEvidenceCount = scoredArtifacts.filter(
    a => a.status === 'finding' && a.severity !== 'info'
  ).length;
  const independentCategoryCount = new Set(
    scoredArtifacts
      .filter(a => a.status === 'finding' && a.severity !== 'info')
      .map(a => a.category)
  ).size;
  const independentEvidenceGroupCount = evidenceGroups.length;

  const risk = computeRisk(verdict, scoredArtifacts);
  const confidence = computeConfidence(displayScore, coverage);

  const summary: DetectorSummary = {
    totalTests: Object.keys(rawResults).length,
    passed: passedCount,
    finding: findingCount,
    inconclusive: inconclusiveCount,
    notApplicable: notApplicableCount,
    infoFindings: counts.info,
    weakFindings: counts.weak,
    mediumFindings: counts.medium,
    strongFindings: counts.strong,
    hardFindings: counts.hard,
    score,
    verdict,
    risk,
    confidence,
    botDetected: verdict === 'bot',
    suspicious: verdict === 'suspicious',
    coverage: Math.round(coverage * 100),
    criticalChecksTotal: criticalTotal,
    criticalChecksCompleted: criticalCompleted,
    criticalChecksInconclusive: criticalInconclusive,
    criticalChecksNotApplicable: criticalNotApplicable,
    uniqueEvidenceCount,
    independentCategoryCount,
    independentEvidenceGroupCount,
    verdictRule: rule,
  };

  let statusClass: string;
  let statusText: string;
  if (verdict === 'bot') {
    statusClass = 'bot';
    statusText = `${risk.toUpperCase()} BOT (score: ${score}, coverage: ${Math.round(coverage * 100)}%)`;
  } else if (verdict === 'suspicious') {
    statusClass = 'pending';
    statusText = `${risk.toUpperCase()} RISK / ${Math.round(coverage * 100)}% COVERAGE (score: ${score})`;
  } else if (verdict === 'unknown') {
    statusClass = 'pending';
    statusText = `${risk.toUpperCase()} RISK / ${Math.round(coverage * 100)}% COVERAGE (reduced coverage)`;
  } else {
    statusClass = 'human';
    statusText = `${risk.toUpperCase()} RISK / ${Math.round(coverage * 100)}% COVERAGE — no automation detected`;
  }

  return {
    tests: buildTests(rawResults, findings, scoredArtifacts),
    findings,
    scoredArtifacts,
    summary,
    uiStatus: { statusClass, statusText },
  };
}
