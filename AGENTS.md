# Agent Notes

## Project

Static + interaction-based bot-detection frontend built with Vite and TypeScript.
Pages: `index.html` (landing), `static.html` (static fingerprinting),
`interactions.html` (behavioral form analysis), `challenge.html` (randomized
nonce-bound challenge mode). Entry points live in `src/pages/`.

## Verification

Run these in order before finishing work:

```bash
npm run typecheck
npm run test
npm run build
```

- `typecheck` runs `tsc --noEmit`.
- `test` runs `vitest run` in jsdom.
- `build` runs `vite build` and produces `dist/`.
- `test:browser` runs the Playwright real-browser matrix (Chromium, Firefox,
  WebKit). Run it after changes to browser-dependent detectors or scoring. Use
  `test:browser:chromium` for a faster smoke pass. If browser binaries are
  missing, run `npx playwright install chromium firefox webkit` once.
- Do not chain verification commands through pipes before `&&` (e.g.
  `npm run typecheck 2>&1 | tail -2 && npm run test`): the pipe's exit status
  is the last command's, so a failing typecheck is masked. Run each step
  separately or check `${PIPESTATUS[0]}`.

## Key Architecture

- `src/shared/detector-types.ts` — structured `DetectionResult` model (`status`, `severity`, `category`, `artifactId`, `context`) plus `pass()`/`finding()`/`inconclusive()`/`notApplicable()` helpers.
- `src/shared/scoring.ts` — evidence-fusion scoring engine with artifact deduplication and causal evidence-family independence. Verdicts: `human`, `suspicious`, `bot`, `unknown`.
- `src/shared/detector-registry.ts` — shared registry of all detectors (63 static + 9 interaction), normalization (`defaultNormalize` + per-detector overrides), and the `runDetectors` runner.
- `src/shared/browser-checks.ts` — static browser checks (webdriver, stack-trace, chrome, etc.).
- `src/shared/worker-checks.ts` — Web Worker probes (`runWorkerTests` is cached once per page load).
- `src/shared/interaction-checks.ts` — interaction tracking and analysis (privacy-preserving; never stores key/code/values).
- `src/shared/behavior-features.ts` — multi-dimensional behavioral feature extraction (pointer/keyboard/form/session/cdp) and fusion for interaction scoring.
- `src/shared/cross-realm.ts` — generalized cross-realm consistency engine (main, same-origin iframe, blob iframe, worker, shared worker) driven by `DEFAULT_PROBES`.
- `src/shared/gpu-coherence.ts` — WebGL/WebGPU and WebGL1/WebGL2 adapter coherence.
- `src/shared/output-noise-checks.ts` — exact solid-fill Canvas/WebGL, digital-silence,
  and integer-geometry readback probes for deterministic output noise, plus
  content-aware-noise probes: constant nonzero DC audio exactness, sharp-edge
  two-tone canvas/WebGL exactness, and sibling layout coherence.
- `src/shared/platform-coherence-checks.ts` — screen/media-query, storage-quota,
  navigation-timing, speech-voice, and popup/new-target geometry platform
  coherence heuristics.
- `src/shared/timing-checks.ts` — timing integrity subsystem (see below).
- `src/shared/challenge.ts` — Lab/Challenge mode planning and randomized detector subset selection.
- `src/shared/ui-rendering.ts` — renders `ScoringResult` to DOM using the scored severity; `test-descriptions.ts` feeds the per-test help modal.
- `src/shared/json-output.ts` — builds JSON output with `findings`, `scoredArtifacts`, and `summary`.
- `src/shared/build-info.ts` — build-time constants.
- `src/pages/static.ts`, `src/pages/interactions.ts`, `src/pages/challenge.ts` — page entry points using the registry.

## Detector Coverage

The registry currently contains 63 static detectors and 9 interaction detectors.
Check this inventory before adding techniques so existing coverage is not
duplicated. Names below are registry detector IDs.

### Static detectors

- Automation/framework identity - `hasBotUserAgent`, `hasWebdriverTrue`,
  `hasWebdriverNull`, `hasWebdriverInFrameTrue`, `isPlaywright`, `isPhantom`,
  `isNightmare`, `isSequentum`, `isSeleniumChromeDefault`,
  `hasAutomationGlobalsExtended`: known bot User-Agent markers;
  `navigator.webdriver` true/null in main or iframe; Playwright, PhantomJS,
  Nightmare, Sequentum, Selenium/ChromeDriver CDC, and extended automation
  globals.
- CDP propagation - `isAutomatedWithCDP`, `isAutomatedWithCDPInWebWorker`,
  `hasBlobIframeCDPIssue`: automation/CDP globals in the main realm, workers,
  and blob iframes.
- Browser/environment shape - `hasInconsistentChromeObject`, `isHeadlessChrome`,
  `hasHighHardwareConcurrency`, `hasHeadlessChromeDefaultScreenResolution`,
  `hasMissingBrowserChrome`, `hasScreenAvailabilityAnomaly`,
  `hasTouchInconsistency`, `hasViewportScreenCoherenceIssue`,
  `hasScreenMediaQueryIncoherence`, `hasStorageQuotaAnomaly`,
  `hasNavigationTimingIncoherence`, `hasSpeechVoiceCoherenceIssue`,
  `hasScrollbarPlatformIncoherence`,
  `hasPopupGeometryIncoherence`: `window.chrome`
  shape; headless-Chrome indicators; very high core counts; default/extreme
  screen geometry; missing browser chrome; screen availability anomalies;
  touch/UA, viewport/screen/DPR/orientation coherence; screen/CSS media-query
  geometry coherence; unusually small desktop Chromium quotas; narrow
  zero-DNS/connect-gap navigation timing shapes; desktop speech-voice presence;
  forced-visible scrollbar layout width versus the platform claim (overlay
  scrollbars on a Windows/desktop-Linux claim match the headless-shell backend
  shape; macOS, mobile, and ChromeOS claims are nondiscriminative);
  popup/new-target geometry coherence with the main window (CDP viewport
  emulation never reaches new targets) plus cross-target canvas output
  comparison - stock browsers render identical output in every window, while
  per-target noise seeds diverge.
- Navigator/engine integrity - `hasNavigatorIntegrityViolation`,
  `hasBrowserAPISurfaceMismatch`, `hasPluginsMimeTypesIssue`,
  `hasLocaleTimezoneIntlIssue`, `hasSyntheticEventTrustedInvariant`: native
  navigator getters/descriptors and own data-property overrides;
  Firefox/Chromium API-surface contradictions with the UA engine claim;
  plugins/mimeTypes anomalies; locale/timezone/Intl coherence; synthetic-event
  `isTrusted` invariants.
- Stack and weak-signal integrity - `isAutomatedViaStackTrace`,
  `hasSuspiciousWeakSignals`: non-native `Error.prepareStackTrace` handlers,
  automation-looking stack-handler sources, main/iframe mismatch, missing DPR,
  missing vendor, data-property `webdriver=false`, `webdriver=null`, and
  `Function.prototype.toString` tampering.
- Client hints - `hasInconsistentClientHints`,
  `hasHighEntropyClientHintsCoherence`: low-entropy and high-entropy User-Agent
  Client Hints coherence with the UA and with each other, including the
  stripping invariants that real Chromium always exposes a non-empty brand list
  and non-empty platform (empty values are profile-strip artifacts observed in
  live BotBrowser).
- Runtime/API object integrity - `hasRuntimeAPIIntegrityViolation`,
  `hasPermissionsInconsistency`, `hasMediaDeviceInfoIntegrity`: native-ness of
  high-value runtime APIs in main vs a pristine same-origin iframe; Permissions
  API state/result object semantics; MediaDeviceInfo prototype/object shape.
  Runtime API inventory currently includes Worker, permissions, mediaDevices,
  speechSynthesis, canvas `toDataURL`/`getImageData`, audio `getChannelData`,
  timezone offset, `Function.prototype.bind`, WebGL/WebGL2 `getParameter`,
  navigator language/languages/userAgentData getters, `performance.now`, plus
  low-value console instrumentation.
- Fingerprint rendering and GPU/media coherence - `isWebGLInconsistent`,
  `hasInconsistentGPUFeatures`, `hasCanvasAvailabilityIssue`,
  `hasAudioFingerprintIssue`, `hasCanvasSolidFillNoise`, `hasAudioSilenceNoise`,
  `hasGeometryReadbackNoise`, `hasWebGLWebGPUCoherence`,
  `hasWebGLContextCoherence`, `hasWebGLShaderBackendIncoherence`,
  `hasWebGLAvailabilityIssue`, `hasWebGLContextAttributeIncoherence`,
  `hasAudioConstantDCNoise`, `hasTextMetricsIncoherence`,
  `hasCanvasTranslationIncoherence`, `hasCanvasRedrawDependence`,
  `hasAudioPassthroughNoise`, `hasCrossRealmCanvasInconsistency`,
  `hasSharpEdgeReadbackNoise`, `hasSiblingLayoutIncoherence`,
  `hasCanvasTranslationIncoherence`, `hasCanvasRedrawDependence`,
  `hasAudioPassthroughNoise`: WebGL vendor/renderer inconsistencies and very low
  GPU limits; blocked/malformed canvas output and non-deterministic canvas
  `toDataURL`/`getImageData` reads; silent audio and non-deterministic repeated
  offline-audio renders; deterministic solid-fill/digital-silence noise;
  uniform subpixel geometry shifts; WebGL vs WebGPU, WebGL1 vs WebGL2, and
  claimed-D3D11 shader-backend coherence; complete absence of WebGL context
  creation on a desktop-class browser (headless server shape); WebGL context
  attribute reports contradicting actual drawing buffer behavior (profile-driven
  attribute spoofing); font-metrics additivity violations and measureText/layout
  divergence on long probe strings (content-keyed or constant-factor text noise);
  rasterization translation invariance, redraw-history independence, bit-exact
  audio passthrough, and main-thread versus worker canvas output consistency
  (per-realm noise misalignment in older stealth kernels); deviating samples
  in constant nonzero DC audio renders; edge-confined deviations in exact
  sharp-edge two-tone canvas/WebGL readbacks; position-keyed geometry noise
  breaking exact sibling layout offsets; position-keyed canvas noise breaking
  rasterization translation invariance; redraw-history-dependent canvas readbacks
  from adaptive noise metering; and non-bit-exact direct buffer-source audio
  rendering, which closes the audio noise surface entirely since digital
  pipelines have no natural variance.
- Cross-realm consistency - `hasCrossRealmInconsistency`: compares main,
  same-origin iframe, blob iframe, worker, and shared worker observations for
  UA, platform, languages, hardwareConcurrency, low-entropy userAgentData,
  deviceMemory, maxTouchPoints, vendor, screen dimensions, DPR, WebGL
  vendor/renderer, Intl locale/timezone, webdriver/userAgent descriptors, and
  navigator prototype tags.
- Timing integrity - `checkTimingIntegrity`: tight-loop `performance.now`
  inflation, non-monotonic clocks, real-delay drift, timeOrigin drift, rAF
  timestamp/callback drift, event timestamp drift, and cross-realm timing
  mismatches.

### Interaction detectors

- `insufficientObservationWindow`: whether enough interaction evidence exists
  to analyze at all; insufficient evidence is inconclusive, not a pass.
- `lowObservationSubmission`: low-observation scripted submissions while
  explicitly treating ordinary autofill-like behavior as a pass.
- `suspiciousClientSideBehavior` and `hasAdvancedBotSignals`: fused pointer,
  keyboard, form, and session anomalies. Pointer features include straight-line
  ratio, velocity uniformity, pauses, event pacing, exact-center or
  zero-coordinate clicks, and mouse-movement sufficiency. Keyboard features
  include characters-per-second, completion speed, timing uniformity, entropy,
  bursts, pauses, and synthetic key-event shape. Session features include
  untrusted events, event density, regular sampling, and pointer/keyboard
  sequence anomalies.
- `superHumanSpeed`: typing speed and completion-time anomalies.
- `hasCDPMouseLeak`: CDP screen-coordinate leak where mouse screen coordinates
  equal client coordinates despite a real browser-window offset. In Brave with
  active screen-farbling geometry this coordinate shape is nondiscriminative.
- `hasCDPInputFidelityIssue`: raw CDP input-event fidelity artifacts - zero
  mouse pointerdown pressure, trusted keydown events with key but empty DOM
  code, very high-rate pointermove streams that never coalesce, and positive-future or
  non-monotonic trusted input timestamps - tracked without storing key/code
  values.
- `hasCoalescedFabricationIssue`: fabricated coalesced-event batch signatures -
  uniform 3-5 batch sizes, sub-event positions interpolated exactly along the
  movement vector, and timestamps spread across the prior 16ms frame window -
  corroborated across the stream before a weak finding is reported.
- `hasFocusCoherenceIssue`: window blur events while document.hasFocus() keeps
  reporting foreground focus - active-window emulation evidence. Validated in
  real X11 Chrome: hasFocus() is false at blur in stock browsers while
  visibilityState correctly stays visible for unfocused-but-onscreen windows.
  Rapid out-and-back focus cycles are excluded; sessions without blur are N/A.

### Not currently covered

- Network-layer or server-side signals: IP/TLS/HTTP fingerprinting, proxy or VPN
  detection, WebRTC address leakage, latency measurement, and infrastructure
  reputation.
- Font enumeration/metric fingerprinting, battery status, device-motion or
  device-orientation sensors, detailed speech/voice inventory comparison, and
  gamepad inventory.
- Persistent cross-session or cross-page identity comparisons.

## Validated Adversary Testing

Empirical results from live testing of stealth browsers/scrapers against the
suite (harnesses in `/tmp` are ephemeral; rebuild from the project history):

- **BotBrowser v149** (Chromium kernel, dockerized): verdict `bot` via 6+
  independent evidence categories - client-hints stripping (main-realm empty
  brands/platform while workers still see populated hints), cross-realm
  locale/timezone mismatch, rAF timestamps ~600ms in the future, popup
  cross-target geometry, headless environment shape, CDP input fidelity.
  Demo profiles apply no output noise; premium noise untested.
- **trawl/Camoufox v158** (Firefox kernel, Juggler automation):
  - Identity-match mode (Linux profile on Linux host): complete static
    evasion - nothing is spoofed, so no contradiction exists to catch.
    `navigator.webdriver` is removed at C++ level even under automation.
    This is a genuine ceiling for static fingerprinting, not a coverage gap.
  - Identity-mismatch mode (Windows/macOS profile on Linux host): verdict
    `suspicious` (score ~10) - RFP-mode canvas noise fires
    nonDeterministicCanvas, solid-fill, sharp-edge, redraw-history, and
    cross-realm canvas detectors. Capped at suspicious because the shape is
    shared with legitimate Tor/LibreWolf users (privacy-browser collision).
  - Interaction layer: Juggler-synthesized input shows the same
    `rapid-moves-never-coalesced` fidelity artifact as CDP input - the
    detector generalizes across both automation protocols.
  - Operational trap: Camoufox isolates automation scripts in a separate
    compartment - page `window` expandos (e.g. `lastStaticScoring`) are
    invisible to Playwright `evaluate`. Scoring completes fine; extract
    results from the rendered DOM or the JSON-output `<pre>` instead.
- **CloakBrowser v146** (Chromium kernel, keyless legacy build, noise on by
  default - the only adversary tested with production noise active):
  - Static page: `suspicious` (score ~15.5). Every classic automation signal
    is clean (webdriver false, no UA markers, coherent chrome object/plugins,
    no headless indicators), but the noise battery fires at every layer:
    solid-fill, sharp-edge, geometry uniform-shift, silence, constant-DC,
    passthrough, and translation-invariance - their noise is deterministic
    and cross-realm consistent but NOT content-aware, so even the original
    solid-fill/silence probes catch it.
  - Interactions page: `bot` (score 18). Their CDP-input mimicking patches
    introduce NEW artifacts absent from unpatched CDP input:
    `future-input-timestamps` (their fabricated timestamps run ahead of the
    page clock) and `fabricated-coalesced-batches` (they synthesize coalesced
    event batches to mimic real input, and the layer-3 fabrication detector
    catches the pattern). Control: stock chromium+playwright shows neither.
  - Lessons: input-mimicking patches can make detection worse for the
    adversary than unpatched CDP; content-aware noise design is the only
    noise design worth implementing, and even then translation/passthrough
    invariants remain.
- **Dead ends checked** (do not implement): `navigator.buildID` frozen at
  `20181001000000` is stock Firefox behavior, not an RFP artifact;
  `-moz-osx-font-smoothing` and Arial/Helvetica metric comparisons are
  FP-risky without real-device controls.

## Privacy-Browser False-Positive Policy

Stock privacy protections are not automation evidence. When Brave identifies
itself through `navigator.brave.isBrave` or a Brave client-hints brand, unit-delta
canvas readback noise, screen/media-geometry disagreement, and active screen-farbling
pointer/window coordinate shapes are treated as nondiscriminative. Firefox
resistFingerprinting reports each document's own inner size as its screen
dimensions, so per-realm and per-popup screen.width/height divergence is
nondiscriminative when the RFP shape (screen exactly equal to inner window
dimensions in a Firefox-engine browser) is present because they match
documented Brave farbling. Coordinate evidence additionally requires the small
0-8 window-position and outer/inner-delta geometry produced by active Brave screen
farbling, so shields-down Chromium geometry is still evaluated normally. This is a
narrow false-positive control, not a general Brave allowlist: all unrelated automation,
runtime-integrity, timing, and interaction checks still run normally.

## The Exactness/Invariance Frontier (noise-design constraints)

The output-noise probe suite encodes the universal stock-browser properties a
single-machine observer can exploit. They define what readback noise can ever
survive, independent of implementation:

- **Audio is permanently closed.** Direct buffer-source rendering is bit-exact
  on every engine (validated across Chromium/Firefox/WebKit). Digital pipelines
  have no analog stage and no hardware variance, so ANY deviation on ANY
  content - constant or not - is positive proof of manipulation
  (`hasAudioPassthroughNoise`). There is no natural variance to hide in.
- **Geometry is closed for practical purposes.** Internal layout coherence
  (sibling offsets fixed exactly by widths) plus external frame coherence mean
  position noise must break one or the other; coherent whole-frame shifts are
  uniform-shift detectable.
- **Exact canvas content is closed**: solid fills, digital silence, sharp
  two-tone edges - deviations are exactness violations.
- **Position-keyed noise is closed**: identical integer-positioned content
  rasterizes bit-identically at every offset, so position-dependence is proof
  of injection (`hasCanvasTranslationIncoherence`). Noise must key on content
  alone.
- **Redraw-metered noise is closed**: readbacks may depend only on the current
  bitmap, never on draw history (`hasCanvasRedrawDependence`).

The surviving design space - if any - is complex textured canvas/WebGL pixels
with noise keyed purely on content, deterministic across repeated reads, and
sparse enough to plausibly resemble rasterization variance. Known future probe
generations against even that: cross-readback-path consistency (`getImageData`
vs `toDataURL` vs `drawImage` re-upload must agree on one bitmap) and
noise-structure analysis (bit-flip signatures vs hardware-variance structure).

## Evidence Families and Scoring Independence

`DetectionResult.evidenceFamily` marks causally related evidence. Scoring first
deduplicates artifacts, then builds independent-evidence groups keyed by family:
artifacts in the same evidence family are correlated even across categories,
while artifacts in DIFFERENT families are independent even within one category -
different manipulation pipelines (canvas noise vs audio noise) require
independent implementation effort. Family-less artifacts group by category.
False-positive control: canvas-output-manipulation and
geometry-output-manipulation count as one group, because legitimate privacy
browsers noise both surfaces together; audio output noise has no legitimate
explanation in any browser, so it always stands alone. Direct hard/standalone or
strong direct-automation evidence remains decisive regardless of families;
families only affect corroboration rules. `summary.independentCategoryCount`
counts distinct categories, while `summary.independentEvidenceGroupCount` counts
the groups actually used for independence.

Current families include `browser-identity-spoofing`,
`canvas-output-manipulation`, `audio-output-manipulation`,
`text-metrics-manipulation`,
`webgl-adapter-manipulation`, `geometry-output-manipulation`,
`cdp-input-synthesis`, `permissions-manipulation`,
`media-devices-manipulation`, `timezone-spoofing`, and `timing-manipulation`.
Runtime API findings receive a family only when their high-value modified APIs
map to exactly one family; mixed or unmapped runtime tampering stays ungrouped.

## Testing

- Tests are in `src/**/*.test.ts` and run with Vitest + jsdom.
- Regression fixtures live in `src/shared/__fixtures__/regression-fixtures.ts`.
- jsdom does not implement `HTMLCanvasElement.prototype.getContext` (stubbed to throw in `vitest.setup.ts`), so unmocked canvas/WebGL/GPU checks return `inconclusive` or `not-applicable` in tests; canvas/WebGL tests need explicit prototype mocks or real-browser validation.
- `cross-realm.ts` contains a jsdom-specific `patchJsdomCanvas` hack keyed on `navigator.userAgent` containing `jsdom` — production code, test-only behavior.
- Playwright browser regression tests live in `tests/e2e/` and are configured by
  `playwright.config.ts`. They validate clean-browser false positives and
  injected canvas/audio/UA/WebGL tampering in real Chromium, Firefox, and WebKit.
  CI runs the full matrix after installing and caching Playwright browsers.

## Timing Integrity

- `src/shared/timing-checks.ts` collects `performance.now()` tight-loop samples across main, same-origin iframe, blob iframe, worker, and shared worker.
- Raw resolution and zero-delta counts are diagnostic only; only semantic contradictions (call-frequency inflation, non-monotonic clocks, cross-realm timing mismatches, real-delay/timeOrigin/rAF/event-timestamp drift) are scored.
- All scored timing artifacts use `category: 'timing'` so the fusion engine treats them as one category.
- External detector values or site-specific fingerprints are never copied; unsupported APIs are reported as not applicable rather than a pass.

## Conventions

- Detector results use the structured `DetectionResult` model; emit `finding`/`inconclusive`/`notApplicable` rather than boolean where a check cannot run.
- Unsupported APIs should produce `not-applicable`, not `passed`.
- Interaction tracking is privacy-preserving by design: never store key codes, characters, input values, clipboard data, or DOM targets — only structural/timing metadata.
- The challenge token (`buildChallengeToken`) is unsigned base64 JSON — a display/demo artifact, not a verifiable credential.

## Build Constants

`vite.config.ts` injects `__SCHEMA_VERSION__` (currently `4`), `__APP_NAME__`,
`__APP_VERSION__` (from `npm_package_version` — `0.0.0` when run outside npm),
`__BUILD_TIME__`, `__GIT_COMMIT__`, `__GIT_BRANCH__`.
