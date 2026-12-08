/**
 * WebGL / WebGPU adapter coherence.
 *
 * This module is intentionally isolated so that future changes to WebGPU
 * support (adapter info shape, fallback markers, etc.) can be adjusted without
 * touching the rest of the detection pipeline.
 */
import { finding, inconclusive, notApplicable, pass, type DetectionResult } from './detector-types';

const SOFTWARE_RENDERERS = ['SwiftShader', 'llvmpipe', 'software', 'Google SwiftShader'];

interface WebGLRendererInfo {
  vendor?: string;
  renderer?: string;
}

function getWebGLUnmaskedInfo(contextType: 'webgl' | 'webgl2' = 'webgl'): WebGLRendererInfo | null {
  try {
    const canvas = document.createElement('canvas');
    const gl = (contextType === 'webgl2'
      ? canvas.getContext('webgl2')
      : canvas.getContext('webgl') || canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (!gl) return null;

    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (!ext) return null;

    const vendor = gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) as string | null;
    const renderer = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) as string | null;
    return { vendor: vendor ?? undefined, renderer: renderer ?? undefined };
  } catch {
    return null;
  }
}

function looksLikePhysicalGPU(info: WebGLRendererInfo): boolean {
  if (!info.vendor || !info.renderer) return false;
  const text = `${info.vendor} ${info.renderer}`.toLowerCase();
  return !SOFTWARE_RENDERERS.some((s) => text.includes(s.toLowerCase()));
}

function looksLikeSoftwareAdapter(info: GPUAdapterInfo): boolean {
  if (info.isFallbackAdapter === true) return true;
  const text = `${info.vendor ?? ''} ${info.architecture ?? ''} ${info.device ?? ''} ${info.description ?? ''}`.toLowerCase();
  return SOFTWARE_RENDERERS.some((s) => text.includes(s.toLowerCase())) || text.includes('fallback');
}

export function checkWebGLContextCoherence(): DetectionResult | false {
  const artifactId = 'gpu:webgl-context-coherence';
  try {
    const webgl = getWebGLUnmaskedInfo('webgl');
    const webgl2 = getWebGLUnmaskedInfo('webgl2');

    if (!webgl || !webgl2) {
      return notApplicable(
        'fingerprint',
        artifactId,
        'main',
        'webgl-context-missing',
        'WebGL or WebGL2 is not available for context coherence comparison'
      );
    }

    if (!webgl.vendor || !webgl.renderer || !webgl2.vendor || !webgl2.renderer) {
      return notApplicable(
        'fingerprint',
        artifactId,
        'main',
        'webgl-info-missing',
        'WebGL vendor/renderer information is missing or redacted'
      );
    }

    const vendorMismatch = webgl.vendor !== webgl2.vendor;
    const rendererMismatch = webgl.renderer !== webgl2.renderer;
    const softwareMismatch = looksLikePhysicalGPU(webgl) !== looksLikePhysicalGPU(webgl2);

    if (vendorMismatch || rendererMismatch) {
      return finding(
        vendorMismatch || softwareMismatch ? 'medium' : 'weak',
        'fingerprint',
        artifactId,
        'main',
        vendorMismatch ? 'webgl-vendor-mismatch' : 'webgl-renderer-mismatch',
        'WebGL and WebGL2 report inconsistent adapter information',
        { webgl, webgl2, vendorMismatch, rendererMismatch, softwareMismatch }
      );
    }

    return false;
  } catch (e) {
    return inconclusive(
      'fingerprint',
      artifactId,
      'main',
      'webgl-context-inspection-error',
      `WebGL context coherence check failed: ${(e as Error).message}`
    );
  }
}

function inferVendorFamily(text: string): string | null {
  const value = text.toLowerCase();
  if (/nvidia|geforce|quadro|rtx\b|gtx\b/.test(value)) return 'nvidia';
  if (/\bamd\b|\bati\b|radeon/.test(value)) return 'amd';
  if (/intel|iris|uhd graphics|hd graphics/.test(value)) return 'intel';
  if (/apple|\bmetal\b/.test(value)) return 'apple';
  if (/qualcomm|adreno/.test(value)) return 'qualcomm';
  if (/\barm\b|\bmali\b/.test(value)) return 'arm';
  if (/powervr|imagination/.test(value)) return 'imagination';
  return null;
}

interface ShaderPrecisionObservation {
  shader: 'vertex' | 'fragment';
  precision: 'lowFloat' | 'mediumFloat' | 'highFloat';
  rangeMin: number;
  rangeMax: number;
  precisionBits: number;
}

function readShaderPrecision(
  gl: WebGLRenderingContext,
  shaderType: number,
  precisionType: number,
  shader: 'vertex' | 'fragment',
  precision: 'lowFloat' | 'mediumFloat' | 'highFloat'
): ShaderPrecisionObservation | null {
  try {
    const format = gl.getShaderPrecisionFormat(shaderType, precisionType);
    if (!format) return null;
    return {
      shader,
      precision,
      rangeMin: format.rangeMin,
      rangeMax: format.rangeMax,
      precisionBits: format.precision,
    };
  } catch {
    return null;
  }
}

function probeTranslatedShaderBackend(gl: WebGLRenderingContext): 'spirv' | 'other' | 'unavailable' {
  try {
    const ext = gl.getExtension('WEBGL_debug_shaders');
    if (!ext) return 'unavailable';
    const shader = gl.createShader(gl.VERTEX_SHADER);
    if (!shader) return 'unavailable';
    try {
      gl.shaderSource(shader, 'attribute vec4 p; void main(){gl_Position=p;}');
      gl.compileShader(shader);
      const source = ext.getTranslatedShaderSource(shader) || '';
      return /spir-v|spirv/i.test(source) ? 'spirv' : 'other';
    } finally {
      gl.deleteShader(shader);
    }
  } catch {
    return 'unavailable';
  }
}

/**
 * Compare a claimed ANGLE/D3D11 renderer with shader-backend properties.
 * D3D11 does not expose reduced mediump/lowp float precision to WebGL;
 * reduced GLES-style precision or a SPIR-V translated shader contradicts the
 * D3D11 renderer claim. Other renderer backends are intentionally out of scope.
 */
export function checkWebGLShaderBackendCoherence(): DetectionResult | false {
  const artifactId = 'webgl:shader-backend-coherence';
  try {
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
    if (!gl) {
      return notApplicable(
        'fingerprint',
        artifactId,
        'main',
        'webgl-missing',
        'WebGL is not available for shader backend coherence inspection'
      );
    }

    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    if (!debugInfo) {
      return notApplicable(
        'fingerprint',
        artifactId,
        'main',
        'webgl-debug-info-missing',
        'Unmasked WebGL renderer information is not available'
      );
    }

    const renderer = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) as string | null;
    if (!renderer) {
      return notApplicable(
        'fingerprint',
        artifactId,
        'main',
        'webgl-renderer-missing',
        'Unmasked WebGL renderer information is empty or redacted'
      );
    }

    if (!/direct3d11|\bd3d11\b/i.test(renderer)) return false;

    const observations: ShaderPrecisionObservation[] = [];
    const shaderTypes: Array<[number, 'vertex' | 'fragment']> = [
      [gl.VERTEX_SHADER, 'vertex'],
      [gl.FRAGMENT_SHADER, 'fragment'],
    ];
    const precisionTypes: Array<[number, 'lowFloat' | 'mediumFloat' | 'highFloat']> = [
      [gl.LOW_FLOAT, 'lowFloat'],
      [gl.MEDIUM_FLOAT, 'mediumFloat'],
      [gl.HIGH_FLOAT, 'highFloat'],
    ];

    for (const [shaderType, shader] of shaderTypes) {
      for (const [precisionType, precision] of precisionTypes) {
        const observation = readShaderPrecision(gl, shaderType, precisionType, shader, precision);
        if (observation) observations.push(observation);
      }
    }

    const reduced = observations.filter(o => o.rangeMin < 100 || o.rangeMax < 100 || o.precisionBits < 23);
    const reducedLow = reduced.filter(o => o.precision === 'lowFloat');
    const reducedMedium = reduced.filter(o => o.precision === 'mediumFloat');
    const translatedBackend = probeTranslatedShaderBackend(gl);
    const precisionContradiction = reducedLow.length > 0 && reducedMedium.length > 0;
    const spirvContradiction = translatedBackend === 'spirv';

    if (precisionContradiction || spirvContradiction) {
      const result = finding(
        'medium',
        'fingerprint',
        artifactId,
        'main',
        'd3d11-claim-with-non-d3d-shader-backend',
        'WebGL renderer claims ANGLE/D3D11 while shader precision or translated shader output exposes a different backend',
        {
          renderer,
          precisionContradiction,
          spirvContradiction,
          translatedBackend,
          reducedPrecisionCount: reduced.length,
          reducedPrecisions: reduced,
        }
      );
      result.evidenceFamily = 'webgl-adapter-manipulation';
      return result;
    }

    return false;
  } catch (e) {
    return inconclusive(
      'fingerprint',
      artifactId,
      'main',
      'webgl-shader-backend-inspection-error',
      `WebGL shader backend coherence check failed: ${(e as Error).message}`
    );
  }
}

/**
 * Request a WebGPU adapter and compare its reported info with the unmasked
 * WebGL vendor/renderer.
 *
 * Only a clear contradiction is reported: WebGL claims a physical GPU while
 * WebGPU explicitly identifies a software/fallback adapter. Missing or redacted
 * WebGPU information is never treated as suspicious.
 */
export async function checkWebGLWebGPUCoherence(): Promise<DetectionResult | false | null> {
  try {
    if (!navigator.gpu || typeof navigator.gpu.requestAdapter !== 'function') {
      return notApplicable('fingerprint', 'gpu:webgl-webgpu', 'main', 'webgpu-missing', 'WebGPU API is not available in this environment');
    }

    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter || !adapter.info) {
      return notApplicable('fingerprint', 'gpu:webgl-webgpu', 'main', 'webgpu-no-adapter', 'WebGPU adapter or adapter info is not available');
    }

    const webglInfo = getWebGLUnmaskedInfo();
    if (!webglInfo || !webglInfo.vendor || !webglInfo.renderer) {
      // WebGL info is missing/redacted, so no meaningful comparison is possible.
      return notApplicable('fingerprint', 'gpu:webgl-webgpu', 'main', 'webgl-info-missing', 'WebGL vendor/renderer information is not available');
    }

    const gpuInfo = adapter.info;
    const hasGpuInfo = gpuInfo.vendor || gpuInfo.architecture || gpuInfo.device || gpuInfo.description || gpuInfo.isFallbackAdapter === true;
    if (!hasGpuInfo) {
      return notApplicable('fingerprint', 'gpu:webgl-webgpu', 'main', 'webgpu-info-redacted', 'WebGPU adapter info is empty or redacted');
    }

    const webglPhysical = looksLikePhysicalGPU(webglInfo);
    const webgpuSoftware = looksLikeSoftwareAdapter(gpuInfo);

    if (webglPhysical && webgpuSoftware) {
      return finding(
        'medium',
        'fingerprint',
        'gpu:webgl-webgpu',
        'main',
        'webgl-physical-webgpu-software',
        'WebGL reports a physical GPU while WebGPU identifies a software/fallback adapter',
        { webgl: webglInfo, webgpu: gpuInfo }
      );
    }

    const webglVendorFamily = inferVendorFamily(`${webglInfo.vendor} ${webglInfo.renderer}`);
    const webgpuVendorFamily = gpuInfo.vendor ? inferVendorFamily(gpuInfo.vendor) : null;
    if (webglVendorFamily && webgpuVendorFamily && webglVendorFamily !== webgpuVendorFamily) {
      const result = finding(
        'weak',
        'fingerprint',
        'gpu:webgl-webgpu',
        'main',
        'webgl-webgpu-vendor-family-mismatch',
        'WebGL and WebGPU adapter identities identify different GPU vendor families',
        { webgl: webglInfo, webgpu: gpuInfo, webglVendorFamily, webgpuVendorFamily }
      );
      result.evidenceFamily = 'webgl-adapter-manipulation';
      return result;
    }

    return false;
  } catch (e) {
    return inconclusive(
      'fingerprint',
      'gpu:webgl-webgpu',
      'main',
      'webgpu-inspection-error',
      `WebGL/WebGPU coherence check failed: ${(e as Error).message}`
    );
  }
}

/**
 * Probe whether any WebGL context can be created at all.
 *
 * Real desktop browsers always expose some WebGL backend - hardware GL, ANGLE,
 * or a software fallback such as SwiftShader. A browser claiming a desktop UA
 * with no WebGL context creation at all matches the headless-server shape of
 * Chromium builds launched without software-GL fallback flags, which real-user
 * browsers never exhibit.
 */
export function checkWebGLAvailability(): DetectionResult {
  const artifactId = 'gpu:webgl-availability';
  try {
    const canvas = document.createElement('canvas');
    let webgl: unknown = null;
    let webgl2: unknown = null;
    let threw = false;
    try {
      webgl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    } catch {
      threw = true;
    }
    try {
      webgl2 = canvas.getContext('webgl2');
    } catch {
      threw = true;
    }

    if (webgl || webgl2) {
      return {
        status: 'passed',
        severity: 'info',
        category: 'environment',
        artifactId,
        context: 'main',
        reason: 'webgl-available',
        description: 'WebGL context creation is available',
      };
    }

    if (threw && typeof WebGLRenderingContext === 'undefined') {
      return inconclusive(
        'environment',
        artifactId,
        'main',
        'webgl-probe-unsupported',
        'WebGL probing is not supported in this environment'
      );
    }

    const ua = navigator.userAgent;
    const isMobileUA = /Mobi|Android|iPhone|iPad/i.test(ua);
    const constructorMissing = typeof WebGLRenderingContext === 'undefined';
    const evidence = {
      webgl1: webgl === null ? 'null' : 'available',
      webgl2: webgl2 === null ? 'null' : 'available',
      constructorMissing,
      threw,
      mobileUA: isMobileUA,
    };

    if (constructorMissing) {
      return finding(
        isMobileUA ? 'weak' : 'medium',
        'environment',
        artifactId,
        'main',
        'webgl-api-missing',
        'WebGLRenderingContext API is entirely absent - real desktop browsers always expose WebGL',
        evidence
      );
    }

    return finding(
      isMobileUA ? 'weak' : 'medium',
      'environment',
      artifactId,
      'main',
      'webgl-context-unavailable',
      'No WebGL or WebGL2 context can be created despite a desktop-class browser identity - matches headless Chromium without software-GL fallback',
      evidence
    );
  } catch (e) {
    return inconclusive(
      'environment',
      artifactId,
      'main',
      'webgl-availability-probe-error',
      `WebGL availability probe failed: ${(e as Error).message}`
    );
  }
}

/**
 * Measure whether the actual WebGL drawing buffer carries an alpha channel,
 * independent of what getContextAttributes() reports.
 *
 * The probe requests alpha:false, clears with zero alpha, and reads back a
 * pixel. Per the WebGL contract, conformant implementations report the
 * attributes of the actual drawing buffer: opaque buffers read back alpha 255,
 * alpha-carrying buffers read back the cleared 0. Profile-driven stealth
 * patches that override only the reported attributes (e.g. BotBrowser's
 * webglContext.contextAttributes spoofing) decouple the report from the real
 * buffer state.
 */
export function checkWebGLContextAttributeCoherence(): DetectionResult {
  const artifactId = 'gpu:webgl-context-attributes-coherence';
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 4;
    let gl: WebGLRenderingContext | null = null;
    try {
      gl = canvas.getContext('webgl', { alpha: false }) as WebGLRenderingContext | null;
    } catch {
      gl = null;
    }
    if (!gl) {
      return notApplicable(
        'fingerprint',
        artifactId,
        'main',
        'webgl-missing',
        'WebGL is not available for the context-attribute coherence probe'
      );
    }

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const pixel = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    const alphaChannelPresent = pixel[3] !== 255;

    const attrs = gl.getContextAttributes();
    if (!attrs) {
      return notApplicable(
        'fingerprint',
        artifactId,
        'main',
        'context-attributes-unavailable',
        'WebGL context attributes are not exposed for comparison'
      );
    }

    const evidence = {
      requestedAlpha: false,
      reportedAlpha: attrs.alpha,
      readbackAlpha: pixel[3],
      alphaChannelPresent,
    };

    if (attrs.alpha !== alphaChannelPresent) {
      const result = finding(
        'medium',
        'fingerprint',
        artifactId,
        'main',
        'reported-alpha-contradicts-buffer',
        'WebGL getContextAttributes() alpha claim contradicts the actual drawing buffer - conformant browsers always report the real buffer state',
        evidence
      );
      result.evidenceFamily = 'webgl-adapter-manipulation';
      return result;
    }

    return pass(
      'fingerprint',
      artifactId,
      'main',
      'context-attributes-coherent',
      'WebGL context attribute report matches the actual drawing buffer',
      evidence
    );
  } catch (e) {
    return inconclusive(
      'fingerprint',
      artifactId,
      'main',
      'webgl-context-attributes-probe-error',
      `WebGL context-attribute coherence probe failed: ${(e as Error).message}`
    );
  }
}
