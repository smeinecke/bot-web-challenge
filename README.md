# Bot Detection Challenge

A standalone bot detection challenge for testing browser automation stealth capabilities.

**[Live Demo](https://smeinecke.github.io/bot-web-challenge/)**

## Overview

This project has been migrated to TypeScript with Vite for improved developer experience and build-time metadata injection. It now uses a **structured detector-result model** and an **evidence-fusion scoring engine** to classify the browser as `human`, `suspicious`, or `bot`. Findings carry a stable `artifactId` (the object of evidence) and a severity (`info`, `weak`, `medium`, `strong`, `hard`) in a context (`main`, `iframe`, `worker`, `blob-iframe`, `interaction`).

The scoring engine deduplicates artifacts, treats the same artifact reported from multiple detectors as a single piece of evidence, and applies cross-category rules. Direct automation evidence (`hard`/`strong` in `webdriver`, `cdp`, or `automation-global`) is sufficient for a `bot` verdict. Two independent medium+ categories or several independent weak categories can corroborate into a `bot` verdict. A single weak category remains `suspicious` and cannot produce a `bot` verdict on its own.

### Tech Stack

- **TypeScript** - Type-safe JavaScript with modern language features
- **Vite** - Fast build tool with hot module replacement
- **Vitest** + **jsdom** - Unit and regression testing
- **GitHub Actions** - Automated CI/CD and GitHub Pages deployment

### Build Info

The JSON output now includes build metadata:

```json
{
  "detector": {
    "name": "bot-web-challenge",
    "version": "0.1.0",
    "schemaVersion": 4,
    "buildTime": "2026-04-30T12:34:56.000Z",
    "gitCommit": "abc1234",
    "gitBranch": "main"
  }
}
```

These pages implement bot detection techniques similar to [deviceandbrowserinfo.com](https://deviceandbrowserinfo.com/are_you_a_bot) but run locally for faster, more reliable testing.

### Pages

- **`index.html`** - Landing page linking to all three modes
- **`static.html`** - Static fingerprinting tests (63 bot detection signals)
- **`interactions.html`** - Interaction-based tests (mouse, typing, timing analysis)
- **`challenge.html`** - Adversarial mode: randomized, nonce-bound detector subset; only the fused risk/coverage summary is disclosed

### Static Detection Tests

| Test | Description |
|------|-------------|
| `hasBotUserAgent` | Detects known bot patterns in User-Agent |
| `hasWebdriverTrue` | Checks `navigator.webdriver === true` |
| `hasWebdriverNull` | Checks `navigator.webdriver === null` (patched Chromium IDL) |
| `hasWebdriverInFrameTrue` | Checks webdriver in iframe context |
| `isPlaywright` | Detects Playwright-specific globals |
| `hasInconsistentChromeObject` | Validates `window.chrome` properties |
| `isPhantom` | Detects PhantomJS |
| `isNightmare` | Detects Nightmare.js |
| `isSequentum` | Detects Sequentum scraping tool |
| `isSeleniumChromeDefault` | Detects Selenium `cdc_` markers |
| `isHeadlessChrome` | Detects headless-specific features |
| `isWebGLInconsistent` | Detects SwiftShader/llvmpipe renderers |
| `isAutomatedWithCDP` | Detects CDP automation markers |
| `isAutomatedViaStackTrace` | Classifies `Error.prepareStackTrace` handlers |
| `hasCanvasAvailabilityIssue` | Validates canvas API availability and repeated-output stability |
| `hasCanvasSolidFillNoise` | Detects deterministic unit-delta noise in exact solid-fill Canvas/WebGL readbacks |
| `hasAudioFingerprintIssue` | Detects headless audio output and repeated-render instability |
| `hasAudioSilenceNoise` | Detects non-zero samples in digitally silent offline audio |
| `hasInconsistentClientHints` | Checks low-entropy User-Agent Client Hints consistency |
| `hasHighEntropyClientHintsCoherence` | Checks high-entropy User-Agent Client Hints coherence (contradictions are medium) |
| `hasInconsistentGPUFeatures` | Detects software rendering |
| `hasWebGLWebGPUCoherence` | Compares WebGL and WebGPU adapter information |
| `hasWebGLContextCoherence` | Compares WebGL/WebGL2 vendor and renderer coherence |
| `hasWebGLShaderBackendIncoherence` | Compares claimed D3D11 renderer identity with shader precision/backend shape |
| `isIframeOverridden` | Detects anti-detection scripts |
| `hasBlobIframeCDPIssue` | Detects CDP/automation leaks via blob URL iframe |
| `isAutomatedWithCDPInWebWorker` | Detects CDP markers in Web Workers |
| `hasCrossRealmInconsistency` | Cross-realm consistency (main, iframe, blob, worker, SharedWorker) with realm-aware probes including low-entropy Client Hints |
| `hasHighHardwareConcurrency` | Detects VM/cloud environments (>16 cores) |
| `hasHeadlessChromeDefaultScreenResolution` | Detects headless resolutions |
| `hasMissingBrowserChrome` | Validates `outerWidth/outerHeight` vs `innerWidth/innerHeight` |
| `hasScreenAvailabilityAnomaly` | Detects missing taskbar dimensions on Windows desktops |
| `hasTouchInconsistency` | Detects touch capability inconsistent with User-Agent |
| `hasSuspiciousWeakSignals` | Collective weak signal analysis |
| `hasNavigatorIntegrityViolation` | Inspects navigator property descriptors for tampering |
| `hasBrowserAPISurfaceMismatch` | Detects Firefox/Chromium API surface contradictions with the User-Agent engine claim |
| `hasRuntimeAPIIntegrityViolation` | Detects non-native runtime API tampering, scored by high/low diagnostic value |
| `hasPermissionsInconsistency` | Checks Permissions API state and validates PermissionStatus object integrity |
| `hasMediaDeviceInfoIntegrity` | Validates MediaDeviceInfo object semantics and property descriptors |
| `hasSyntheticEventTrustedInvariant` | Verifies synthetic `Event.isTrusted` is always `false` |
| `hasPluginsMimeTypesIssue` | Validates `navigator.plugins`/`navigator.mimeTypes` on desktop Chrome |
| `hasLocaleTimezoneIntlIssue` | Checks locale, timezone, and Intl coherence |
| `hasViewportScreenCoherenceIssue` | Checks viewport, screen, DPR, and mobile orientation coherence |
| `hasScreenMediaQueryIncoherence` | Checks screen dimensions against CSS device-width/device-height media queries |
| `hasGeometryReadbackNoise` | Detects uniform subpixel shifts in integer DOM geometry readbacks |
| `hasStorageQuotaAnomaly` | Flags unusually small desktop Chromium storage quotas (weak) |
| `hasNavigationTimingIncoherence` | Detects a narrow zero-DNS/connect-gap proxy-like navigation timing shape (weak) |
| `hasScrollbarPlatformIncoherence` | Compares forced-visible scrollbar layout width with the platform claim; overlay scrollbars on a Windows/desktop-Linux claim match the headless-shell backend shape |
| `hasSpeechVoiceCoherenceIssue` | Reports empty desktop platform speech-voice inventories as informational evidence |
| `hasAutomationGlobalsExtended` | Detects extended automation globals (`domAutomation`, `__webdriver_*`, etc.) |
| `checkTimingIntegrity` | Cross-realm `performance.now()` tight-loop and clock-coherence analysis |

> **Important Note on Weak Signals**
>
> Some checks are weak corroborating signals and may trigger in privacy-hardened, enterprise, remote desktop, VM, accessibility, or mobile environments. Do not treat a single weak signal as proof of automation. Weak signals include:
> - `hasScreenAvailabilityAnomaly`
> - `hasTouchInconsistency`
> - `hasSuspiciousWeakSignals`
> - `hasCanvasAvailabilityIssue`
> - `hasAudioFingerprintIssue`
> - `hasHighHardwareConcurrency`
> - `hasStorageQuotaAnomaly`
> - `hasNavigationTimingIncoherence`
>
> These should be interpreted as supporting evidence only when combined with stronger indicators like `navigator.webdriver`, known bot user agents, or CDP markers.
>
> Stock privacy-browser protections are handled separately: when Brave identifies itself through supported web APIs, documented Brave canvas/screen farbling is treated as nondiscriminatory rather than automation evidence.

### Interaction Detection Tests

| Test | Description |
|------|-------------|
| `insufficientObservationWindow` | Reports inconclusive when not enough data is collected |
| `lowObservationSubmission` | Detects script-like submissions with little trusted interaction |
| `suspiciousClientSideBehavior` | Mouse path analysis, form timing |
| `superHumanSpeed` | Typing speed > 15 CPS |
| `hasCDPMouseLeak` | Detects CDP screen coordinate leak |
| `hasCDPInputFidelityIssue` | Detects input-fidelity artifacts: zero mouse pressure, missing keyboard code shape, single-event coalescing in very high-rate input, and impossible input timestamps |
| `hasAdvancedBotSignals` | Synthetic events, exact-center clicks, uniform keystrokes |

### Privacy Note for Interaction Tracking

Interaction tracking intentionally does **not** store any of the following:

- Typed characters / `KeyboardEvent.key`
- `KeyboardEvent.code` / `KeyboardEvent.keyCode`
- Input field values, passwords, or pasted text
- Clipboard contents
- `MouseEvent.target` references

Only timing, event-trust flags, and structural observations (e.g. `inputType`, mouse coordinates, click position) are retained for analysis.

## Development

### Prerequisites

- Node.js 22+
- npm

### Setup

```bash
npm install
```

### Development Server

```bash
npm run dev
```

Runs the dev server on `http://localhost:5173`.

### Test & Build

```bash
npm run typecheck
npm run test
npm run build
```

Real-browser regression tests are also available. Install the Playwright
browser binaries once, then run either the full matrix or the Chromium smoke
project:

```bash
npx playwright install chromium firefox webkit
npm run test:browser
npm run test:browser:chromium
```

The built site will be in the `dist/` directory.

## Deployment

### GitHub Pages (Automatic)

The project is configured for automatic deployment to GitHub Pages:

1. **Repository Settings** → **Pages**
   - Source: **GitHub Actions**

2. On every push to `main`:
   - CI runs `npm run typecheck`, `npm run test`, and `npm run build`
   - The `dist/` folder is automatically deployed

3. Manual deployment: Trigger the `deploy-pages.yml` workflow via **Actions** tab

### GitHub Pages Base Path

The Vite config automatically detects GitHub Pages environment via `GITHUB_PAGES` and `GITHUB_REPOSITORY` environment variables. For project pages (e.g. `https://username.github.io/repo-name/`), the base path is set automatically.

### Manual Deployment

Copy the contents of `dist/` to your web server. The project is a static site with no backend requirements.

## Usage

### Manual Testing

1. Open `static.html` in a browser to see static detection results
2. Open `interactions.html`, fill the form, and submit to see interaction analysis
3. Use the "Simulate bot" checkbox to test detection accuracy

### Programmatic Access

Click "Show JSON Output" or "Copy JSON" to get machine-readable results:

```json
{
  "detector": {
    "name": "bot-web-challenge",
    "version": "0.1.0",
    "schemaVersion": 4,
    "buildTime": "...",
    "gitCommit": "...",
    "gitBranch": "..."
  },
  "timestamp": "2026-04-30T12:34:56.000Z",
  "userAgent": "...",
  "url": "...",
  "tests": {
    "hasWebdriverTrue": {
      "status": "finding",
      "passed": false,
      "severity": "hard",
      "category": "webdriver",
      "artifactId": "webdriver:true",
      "description": "navigator.webdriver === true"
    },
    "isAutomatedViaStackTrace": {
      "status": "passed",
      "passed": true,
      "severity": "info",
      "category": "browser-integrity",
      "artifactId": "prepare-stack-trace:main",
      "description": "Error.prepareStackTrace is native"
    }
  },
  "findings": [...],
  "scoredArtifacts": [...],
  "summary": {
    "totalTests": 30,
    "passed": 28,
    "finding": 1,
    "inconclusive": 1,
    "infoFindings": 29,
    "weakFindings": 0,
    "mediumFindings": 0,
    "strongFindings": 0,
    "hardFindings": 1,
    "score": 8,
    "verdict": "bot",
    "risk": "confirmed",
    "confidence": 1,
    "botDetected": true,
    "suspicious": false,
    "verdictRule": "hard:webdriver:webdriver:true",
    "uniqueEvidenceCount": 1,
    "independentCategoryCount": 1,
    "coverage": 100,
    "criticalChecksTotal": 8,
    "criticalChecksCompleted": 8,
    "criticalChecksInconclusive": 0
  }
}
```

## References

- Based on detection techniques from [deviceandbrowserinfo.com](https://deviceandbrowserinfo.com/are_you_a_bot)
- Audio fingerprinting based on [fingerprintjs2](https://github.com/Valve/fingerprintjs2)
- CDP detection via [puppeteer-extra-stealth](https://github.com/berstend/puppeteer-extra) evasion techniques
