/**
 * Detailed human-readable descriptions for each detector test.
 * These are shown in a modal when the user clicks the (?)
 * button next to a test result.
 */

export const TEST_DESCRIPTIONS: Record<string, string> = {
  hasBotUserAgent:
    'Scans the browser\'s User-Agent string for known automation frameworks, crawlers, scrapers, and headless browsers (e.g. HeadlessChrome, Selenium, Playwright, Puppeteer, PhantomJS, curl, python-requests). A match indicates the client is likely a bot rather than a real user.',

  hasWebdriverTrue:
    'Checks whether navigator.webdriver is set to true. This property is automatically enabled by Chrome when controlled by automation tools (Selenium, Chromedriver, etc.). In a normal browser it should be undefined.',

  hasWebdriverNull:
    'Checks whether navigator.webdriver is null. In a normal, unpatched browser this property is not null (it is either undefined when no automation is present, or true when the browser is under automation). A null value indicates a patched Chromium IDL returning C++ std::nullopt.',

  hasWebdriverInFrameTrue:
    'Creates a hidden iframe and checks if navigator.webdriver is true inside it. Some anti-detection scripts only patch the main window, leaving the iframe untouched, so this test can catch evasion attempts.',

  isPlaywright:
    'Looks for Playwright-specific JavaScript globals such as __pwInitScripts or __playwright__binding__ injected into the page during browser automation.',

  hasInconsistentChromeObject:
    'On Chromium-based browsers, verifies the presence and shape of window.chrome. Missing window.chrome or a shallow object without expected subobjects (runtime, app) suggests a spoofed or headless environment.',

  isPhantom:
    'Detects PhantomJS-specific globals like callPhantom, _phantom, or phantom. PhantomJS is an old headless browser often used in scraping.',

  isNightmare:
    'Searches for the __nightmare global introduced by the Nightmare.js high-level browser automation library.',

  isSequentum:
    'Checks window.external for the Sequentum string, a signature of the Sequentum enterprise web-scraping platform.',

  isSeleniumChromeDefault:
    'Searches the DOM and window object for the well-known ChromeDriver CDC markers (e.g. cdc_adoQpoasnfa76pfcZLmcfl_) that Chromedriver leaves behind in default configurations.',

  isHeadlessChrome:
    'Looks for headless-specific indicators: HeadlessChrome in the User-Agent, missing navigator.languages, or zero outerWidth/outerHeight values.',

  isWebGLInconsistent:
    'Queries the WebGL renderer and vendor strings via the WEBGL_debug_renderer_info extension. Flags software renderers (SwiftShader, llvmpipe) or missing info that are common in headless/VM environments.',

  isAutomatedWithCDP:
    'Scans the global scope for Chrome DevTools Protocol (CDP) evaluation markers such as __cdp_eval, __selenium_eval, and CDC variables left by automation tools.',

  hasInconsistentClientHints:
    'Compares the User-Agent Client Hints API (navigator.userAgentData) against the regular User-Agent string. Mismatches in brand or platform suggest UA spoofing or tampering. Also enforces the universal Chromium invariant that brands and platform are never empty - empty values are stripping artifacts (observed in live BotBrowser main realms).',

  hasInconsistentGPUFeatures:
    'Reads WebGL capability limits (MAX_TEXTURE_SIZE, MAX_VIEWPORT_DIMS). Very low limits indicate software rendering, which is typical for VMs and headless browsers.',

  isIframeOverridden:
    'Creates a hidden iframe and checks whether its navigator object is missing or its toString method has been tampered with. Anti-detection scripts sometimes override iframe behavior.',

  hasHighHardwareConcurrency:
    'Reads navigator.hardwareConcurrency. Values significantly above 16 cores are uncommon for consumer devices and may indicate a cloud/VM environment used for automation.',

  hasHeadlessChromeDefaultScreenResolution:
    'Checks if the screen resolution matches known headless Chrome defaults (e.g. 800x600) or has an implausible aspect ratio, suggesting a non-interactive environment.',

  hasMissingBrowserChrome:
    'Validates outerWidth/outerHeight relative to innerWidth/innerHeight. Zero outer dimensions are a strong classic-headless signal. outer < inner is a strong browser-consistency violation. Equal outer and inner dimensions are not scored because they occur in legitimate Firefox/Linux sessions and in Brave screen-fingerprinting protection.',

  hasScreenAvailabilityAnomaly:
    'On Windows desktop, checks whether screen.availWidth/Height equals screen.width/height. A missing taskbar difference suggests a remote desktop or headless session.',

  hasTouchInconsistency:
    'Cross-references touch capability: mobile User-Agent without touch support, or coarse pointer media query with zero maxTouchPoints. Inconsistencies indicate UA spoofing or emulation.',

  hasNavigatorIntegrityViolation:
    'Inspects property descriptors on navigator and Navigator.prototype. Flags non-native getters for webdriver, userAgent, languages, or plugins, plus own data properties on standard navigator attributes that should normally be prototype accessors — signs of anti-detection patching.',

  hasBrowserAPISurfaceMismatch:
    'Checks whether engine-specific browser APIs contradict the User-Agent engine claim. Firefox APIs such as InstallTrigger, oscpu, or buildID in a Chromium User-Agent, or Chromium APIs such as window.chrome and navigator.userAgentData in a non-Chromium User-Agent, indicate incomplete engine spoofing. Multiple independent contradictions are stronger evidence; missing APIs are not suspicious.',

  hasCanvasAvailabilityIssue:
    'Performs a canvas fingerprinting drawing routine twice and checks the resulting data URLs. Empty or very short data indicates a blocked, headless, or privacy-hardened canvas implementation. Different output across repeated identical renders or repeated getImageData reads is medium-severity evidence of canvas noise injection or output manipulation.',

  isAutomatedViaStackTrace:
    'Inspects Error.prepareStackTrace in the main realm and a clean same-origin iframe. Non-native handlers are classified by source: explicit automation markers (Selenium, WebDriver, Playwright, Puppeteer, CDP) are strong automation findings; DevTools or extension handlers are informational; unknown/obfuscated handlers are medium integrity findings. A mismatch between the main realm and a clean iframe is separate corroborating integrity evidence.',

  hasAudioFingerprintIssue:
    'Uses an OfflineAudioContext to render the same short audio buffer twice and sums sample magnitudes. Headless/sandboxed environments often produce a silent or near-zero sum due to missing audio subsystem. Different output across repeated identical renders is medium-severity evidence of audio noise injection or getChannelData manipulation.',

  isAutomatedWithCDPInWebWorker:
    'Runs inside a Web Worker to detect CDP automation markers that may be injected into worker globals by automation frameworks. Failed worker creation, timeout, or unsupported workers are reported as inconclusive, never as a pass.',

  hasBlobIframeCDPIssue:
    'Creates a blob-URL iframe and compares navigator properties (webdriver, userAgent, languages, chrome object) between the main frame and the isolated iframe. Mismatches reveal CDP or anti-detection manipulation. Iframe load errors, access failures, and timeouts are reported as inconclusive, not as a pass.',

  hasCrossRealmInconsistency:
    'Collects the same set of observations from the main window, a same-origin iframe, a blob-URL iframe, a Web Worker, and a SharedWorker when available, then compares values, property descriptors, and prototype tags. Each probe declares the realms in which it is valid (e.g. screen and devicePixelRatio are window-only, WebGL uses OffscreenCanvas in workers, low-entropy navigator.userAgentData is available in workers and SharedWorkers where supported). SharedWorker probe failures (unsupported, timeout, message error) are reported as inconclusive, and the message port and Blob URL are cleaned up. Inconsistencies across applicable realms suggest an environment that patched individual properties but failed to keep the fake state coherent everywhere. Probe evaluation errors in applicable realms are reported as inconclusive rather than a pass or mismatch.',

  hasSyntheticEventTrustedInvariant:
    'Creates a synthetic JavaScript Event and dispatches it on an isolated EventTarget. A script-created event must always have isTrusted === false. If the constructed or dispatched event reports isTrusted === true, the browser is violating a standards-level invariant.',

  hasRuntimeAPIIntegrityViolation:
    'Inspects a set of core browser runtime APIs in the main realm and a pristine same-origin about:blank iframe. High-value targets include window.Worker, Navigator.prototype.language/languages, navigator.permissions.query, navigator.mediaDevices.enumerateDevices, canvas toDataURL/getImageData, AudioBuffer.getChannelData, Date.prototype.getTimezoneOffset, Function.prototype.bind, WebGL/WebGL2 getParameter, Performance.now, and the Navigator.prototype.userAgentData getter. Lower-value/common-hook targets include console.log and speechSynthesis.getVoices. APIs that are only non-native in the main realm are page-local instrumentation and reported as info. Scored APIs are classified by diagnostic value and the output includes a structured scoredAPIs list. Severity follows high-value count: one high-value is medium; two high-value is strong; three or more high-value is hard. Any low-value finding (e.g., console.log only) stays medium. Missing or unsupported APIs are not suspicious.',

  hasMediaDeviceInfoIntegrity:
    'Queries navigator.mediaDevices.enumerateDevices() and checks whether returned entries structurally resemble native MediaDeviceInfo objects (prototype tag, constructor name, toJSON method, and property ownership/descriptors for deviceId, groupId, kind, label). Plain object literals are reported as medium. An empty list is not suspicious; permission-denied or unsupported mediaDevices is N/A.',

  hasHighEntropyClientHintsCoherence:
    'Requests high-entropy User-Agent Client Hints (architecture, bitness, platformVersion, fullVersionList, model) and checks them for internal coherence against low-entropy Client Hints and the User-Agent string. Contradictions are reported as medium severity. Missing or withheld high-entropy hints are N/A, not bot evidence.',

  hasWebGLWebGPUCoherence:
    'Requests a WebGPU adapter and compares adapter.info with the unmasked WebGL vendor/renderer. Only a clear contradiction is reported (e.g. WebGL claims a physical GPU while WebGPU explicitly identifies a software/fallback adapter). Missing or redacted WebGPU information is not suspicious.',

  hasWebGLContextCoherence:
    'Compares unmasked vendor/renderer information from WebGL and WebGL2 contexts. A vendor mismatch or physical-vs-software contradiction is medium severity; a renderer-only difference is weak because backend-dependent formatting can legitimately vary. Missing or redacted information is not suspicious.',

  hasSuspiciousWeakSignals:
    'Collects minor anomalies: missing devicePixelRatio, empty vendor on Chrome, forced navigator.webdriver=false, and tampered Function.prototype.toString. Two or more weak signals together raise suspicion.',

  hasPermissionsInconsistency:
    'Queries the Permissions API for notifications and compares it with Notification.permission. Mismatches are a weak independent finding. The structural integrity of the returned PermissionStatus object is also validated: it checks Object.prototype.toString, constructor name, instanceof, addEventListener, presence of onchange and state, and own vs. prototype property ownership. A plainly fabricated result object (e.g., a plain {state, onchange} literal) is reported as medium. Subtle browser-specific descriptor differences are reported as informational and not scored. Unsupported or blocked Permissions APIs and query rejections are N/A/inconclusive, not bot evidence.',

  hasPluginsMimeTypesIssue:
    'Validates navigator.plugins and navigator.mimeTypes on desktop Chrome. Zero plugins, patched getters, or mismatched prototype tags are signs of incognito/headless/privacy modes.',

  hasLocaleTimezoneIntlIssue:
    'Compares Intl.DateTimeFormat locale, timezone, navigator.language, and navigator.languages. navigator.language not being in navigator.languages, or different default locales across Intl objects, are treated as weak findings. A default Intl locale that merely differs from navigator.language is not scored because that combination is common on Linux and is not a reliable automation invariant.',

  hasViewportScreenCoherenceIssue:
    'Checks mobile screen orientation vs. dimensions, visual viewport scale, and inner vs. outer size ratios. Visual viewport dimensions are compared with the layout viewport rather than raw innerWidth/innerHeight so ordinary desktop scrollbars are not misclassified. Incoherent values can reveal mobile emulation, RDP scaling, or headless sizing artifacts.',

  hasAutomationGlobalsExtended:
    'Scans window and document for an extended list of automation globals (domAutomation, __webdriver_script_fn, __selenium_unwrapped, etc.).',

  suspiciousClientSideBehavior:
    'Analyzes captured mouse and keyboard events for bot-like patterns: >95% straight mouse lines, uniform event timing, instant form completion (<500ms), paste-only input, or insufficient mouse movement.',

  superHumanSpeed:
    'Calculates characters-per-second from keystroke timing. Values above 15 CPS or completing a >5-character form in under 500ms exceed realistic human typing speeds.',

  hasCDPMouseLeak:
    'Inspects mouse-move screen coordinates. In CDP-automated Chrome, screenX/Y often equal clientX/Y even when the window has a non-zero screen offset. A high ratio of these events indicates CDP control. In self-identifying Brave with active screen-farbling geometry, coordinate equality is treated as nondiscriminative because Brave intentionally rewrites window and pointer screen coordinates.',

  hasCrossRealmCanvasInconsistency:
    'Renders a fixed deterministic canvas scene in both the main thread and a worker OffscreenCanvas and compares byte-for-byte. Stock browsers produce bit-identical output across realms; per-realm noise implementations (e.g. ovobrowser 138 kernel, older reference kernels) diverge. Worker failures are inconclusive, not a pass.',

  hasTextMetricsIncoherence:
    'Checks two stock font-engine invariants: measureText width additivity (width(A+B) equals width(A)+width(B), exact in stock engines) and cross-surface coherence between canvas measureText and DOM layout width for long probe strings. Content-keyed noise breaks additivity; constant-factor noise applied only to the measurement path scales with string length while natural divergence stays constant. Requires corroboration across independent probes.',

  hasWebGLContextAttributeIncoherence:
    'Requests a WebGL context with alpha:false, clears with zero alpha, and compares the readback alpha channel against the alpha attribute reported by getContextAttributes(). Conformant browsers always report the actual drawing buffer state; profile-driven spoofing that overrides only the reported attributes (e.g. BotBrowser contextAttributes profiles) decouples report from behavior and is reported as medium.',

  hasWebGLAvailabilityIssue:
    'Probes whether any WebGL or WebGL2 context can be created at all. Real desktop browsers always expose some WebGL backend - hardware GL, ANGLE, or a software fallback such as SwiftShader. Complete absence on a desktop-class browser identity matches headless Chromium launched without software-GL fallback flags and is reported as medium (weak on mobile UAs).',

  hasAudioConstantDCNoise:
    'Renders a constant nonzero DC signal (0.5) through OfflineAudioContext and compares every output sample against the exact input constant. Digital rendering of a constant input is bit-exact on stock browsers; broadband deviations are evidence of audio noise injection that preserves digital silence but noises nonzero content.',

  hasSharpEdgeReadbackNoise:
    'Draws a hard two-tone edge at integer coordinates in Canvas 2D and WebGL (scissored clears - rasterization-independent) and compares every readback pixel against the exact tones. Real browsers produce exactly two pixel values; edge-confined single-bit deviations match content-aware anti-fingerprint noise that skips uniform fills but noises structured content. In self-identifying Brave, unit-delta noise is treated as nondiscriminative farbling.',

  hasSiblingLayoutIncoherence:
    'Measures a row of integer-width sibling elements at a fractional container position. Real layout is internally coherent: sibling positions differ by exactly their widths regardless of zoom or DPR. Independent per-position geometry noise breaks those exact offsets, which is reported as medium.',

  hasCanvasTranslationIncoherence:
    'Draws the same maximally non-flat opaque texture at two integer offsets, reads the whole canvas in one call, and compares the tiles bit-exactly. Hard-edged integer-positioned rasterization is translation-invariant on stock browsers, so any difference proves the readback depends on absolute position - the signature of position-keyed noise injection.',

  hasCanvasRedrawDependence:
    'Reads identical textured canvas content after one draw and after 64 identical redraws. A stock readback reflects only the current bitmap; any difference proves injection is metered by draw count - the adaptive-density shape noise designs use to stay sparse.',

  hasAudioPassthroughNoise:
    'Renders non-constant audio from a buffer source connected directly to the destination and compares output samples bit-exactly. Digital floating-point pipelines copy samples exactly on stock browsers - there is no analog stage or hardware variance. Any deviation at all, constant content or not, is positive proof of audio manipulation. This closes the audio noise surface entirely.',

  hasPopupGeometryIncoherence:
    'Opens a small probe popup and compares its geometry surfaces with the main window, then closes it immediately. CDP viewport emulation is per-target and never reaches new targets, so unpatched automation exposes contradictions: avail exceeding screen, popup screen dimensions differing from the main window, ignored size features resolving to the 800x600 headless default, or inconsistent browser-chrome deductions. It also compares a fixed canvas render between main and popup: stock browsers produce identical output in every window, while per-target noise seeds diverge. Popup blockers make the probe N/A, not a pass.',

  hasCDPConsoleSerializationCost:
    'Times console.log calls with a large object against calls with a trivial one, comparing per-call cost inside the same browser. When a DevTools-protocol client is attached (chromedriver enables Runtime for execution-context events, playwright serializes console arguments), every console call additionally pays synchronous remote-object serialization - inflating the trivial-object cost while the large-object cost stays bounded by the preview depth cap, so the cost ratio collapses (measured 13-14 attached vs 68-92 unattached on stock chromium). Chromium-only: Firefox consoles are lazy regardless, so the ratio is meaningless there. A real user with DevTools open shares the attached shape, so this is corroborating evidence at weak severity, never conviction.',

  hasCoalescedFabricationIssue:
    'Analyzes getCoalescedEvents batch shapes during mouse movement. Documented fabrication uses uniform 3-5 batch sizes, sub-event positions interpolated exactly along the movement vector, and timestamps spread across the prior 16ms frame window. Real input has polling-rate quantization, natural path curvature, and speed variance. All three signatures must corroborate across the stream before a weak finding is reported.',

  hasFocusCoherenceIssue:
    'Compares window blur events with document.hasFocus() after the blur settles. Stock browsers always report focus loss once unfocused; active-window emulation (foreground-pinning patches) keeps reporting focus, and the incoherence is evidence. Rapid out-and-back focus cycles are excluded. Sessions without any blur are N/A.',

  hasAdvancedBotSignals:
    'Looks for corroborated advanced interaction anomalies: synthetic (untrusted) events, clicks exactly at element center, clicks at (0,0), empty key-event codes, and unnaturally uniform keystroke intervals. Isolated low-weight behavioral noise below the anomaly threshold is not scored.',

  checkTimingIntegrity:
    'Collects performance.now() tight-loop samples across execution realms and analyzes them for call-frequency inflation, monotonicity, cross-realm coherence, real-delay clock drift, timeOrigin drift, requestAnimationFrame timestamp drift, and Event.timeStamp drift. Stock browser timing produces diagnostic data only; semantic contradictions (inflated or non-monotonic clocks, cross-realm mismatches) are scored as timing integrity findings. Unsupported or missing APIs are reported as not applicable rather than a pass.',

  hasCanvasSolidFillNoise:
    'Draws a controlled solid color into Canvas 2D and WebGL, then compares every readback pixel with the exact expected value. Sparse single-bit color-channel deviations with untouched alpha are medium-severity evidence of deterministic canvas/WebGL readback noise; broader exactness violations are weak evidence. Legitimate stock browser implementations return the solid color exactly. In self-identifying Brave, unit-delta readback noise is treated as nondiscriminative because it matches documented Brave anti-fingerprinting farbling.',

  hasAudioSilenceNoise:
    'Renders a digitally silent OfflineAudioContext buffer. Correct output is exactly zero in every sample. Broadband non-zero output is evidence of deterministic audio noise injection even when repeated noisy renders remain byte-identical and therefore pass the older non-determinism check.',

  hasGeometryReadbackNoise:
    'Measures several independent integer-positioned fixed elements. Browser zoom and HiDPI scaling do not make these logical coordinates fractional. A uniform nonzero 1-4/64px offset shared across positions is evidence of deterministic DOM geometry readback manipulation. Two-axis agreement is medium evidence; one axis is weak because zoom/platform compositing can expose legitimate fractional values. Position-dependent ordinary subpixel layout is not flagged.',

  hasScrollbarPlatformIncoherence:
    'Measures the layout width of forced-visible scrollbars and compares it with the platform claimed by the User-Agent. Classic scrollbars consume layout width (typically 10-20px); overlay scrollbars consume none. Overlay scrollbars are only legitimate on macOS, mobile platforms, and ChromeOS - stock Windows and desktop-Linux browsers always render classic scrollbars. A zero-width measurement on a Windows or desktop-Linux claim contradicts production platform behavior and matches the headless-shell backend shape, where scrollbars are overlay even when forced visible. Rare experimental browser flags can enable overlay scrollbars on desktop, so this evidence is weak and corroborating only.',

  hasScreenMediaQueryIncoherence:
    'Compares screen.width/height with the CSS device-width/device-height media features, with a narrow tolerance for fractional zoomed values. On desktop User-Agents these surfaces are expected to describe the same logical output-device geometry; disagreement indicates independently spoofed or incompletely patched screen geometry. Mobile environments are not evaluated. In self-identifying Brave, disagreement is treated as nondiscriminative because Brave screen farbling can intentionally separate these surfaces.',

  hasStorageQuotaAnomaly:
    'Checks navigator.storage.estimate() on desktop Chromium User-Agents. Quotas below 1 GiB are uncommon for normal disk-backed desktop profiles and can match normalized container/automation profiles. This is deliberately weak because small disks, private modes, and enterprise policies can produce the same shape.',

  hasNavigationTimingIncoherence:
    'Inspects the current PerformanceNavigationTiming entry for a narrow structural proxy signature: a fresh positive-duration connection, zero-duration DNS, and a positive gap between domainLookupEnd and connectStart. Loopback, IP literals, reused connections, collapsed entries, and zeroed timing fields are not applicable. This indicates proxy-like networking, not automation by itself.',

  hasSpeechVoiceCoherenceIssue:
    'For desktop Windows/macOS User-Agent claims, waits briefly for speechSynthesis.getVoices() and reports informational evidence when the inventory is completely empty. This catches some Linux/headless environments with a spoofed desktop platform, but speech-service customization makes it corroborating evidence only.',

  hasWebGLShaderBackendIncoherence:
    'When the unmasked WebGL renderer claims ANGLE/D3D11, validates shader precision and translated-shader backend shape. Reduced GLES-style low/medium float precision or SPIR-V debug output contradicts a D3D11 backend claim and suggests incomplete GPU identity spoofing. Non-D3D11 renderers are outside this detector scope.',

  hasCDPInputFidelityIssue:
    'Analyzes structural input-event fidelity without storing key or code values: whether trusted mouse pointerdown pressure is exactly zero while pressed, whether trusted keydown events have a key but an empty code field, whether very high-rate pointermove streams never produce multi-event getCoalescedEvents batches, and whether trusted input timestamps are positive-future or non-monotonic. The pressure/key shapes are characteristic of raw CDP-synthesized input; timestamp anomalies can expose imperfect input-clock patching, but virtual keyboards and low-rate devices make some signals weak corroboration.',

  insufficientObservationWindow:
    'Tracks whether enough interaction data has been collected to analyze behavior. If not, the result is inconclusive and prevents a clean human verdict.',

  lowObservationSubmission:
    'Analyzes submissions that occur with very little interaction data. It considers populated fields without trusted keyboard/input activity, extremely fast submit after focus, missing focus history, direct value assignment, and no pointer activity. Ordinary browser autofill is not classified as a bot without corroborating anomalies.',
};
