import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { checkWebGLContextCoherence, checkWebGLShaderBackendCoherence, checkWebGLWebGPUCoherence } from './gpu-coherence';

describe('WebGL / WebGPU coherence', () => {
  let originalGetContext: unknown;
  let originalGPU: PropertyDescriptor | undefined;

  beforeEach(() => {
    originalGetContext = HTMLCanvasElement.prototype.getContext;
    originalGPU = Object.getOwnPropertyDescriptor(navigator, 'gpu');
  });

  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = originalGetContext as any;
    if (originalGPU) {
      Object.defineProperty(navigator, 'gpu', originalGPU);
    } else {
      delete ((navigator as unknown as Record<string, unknown>).gpu);
    }
  });

  function fakeWebGLContext(vendor = 'NVIDIA Corporation', renderer = 'GeForce RTX 4090') {
    const UNMASKED_VENDOR_WEBGL = 0x9245;
    const UNMASKED_RENDERER_WEBGL = 0x9246;
    return {
      getExtension: (name: string) =>
        name === 'WEBGL_debug_renderer_info'
          ? { UNMASKED_VENDOR_WEBGL, UNMASKED_RENDERER_WEBGL }
          : null,
      getParameter: (p: number) => {
        if (p === UNMASKED_VENDOR_WEBGL) return vendor;
        if (p === UNMASKED_RENDERER_WEBGL) return renderer;
        return null;
      },
    };
  }

  it('missing WebGPU is not bot evidence', async () => {
    HTMLCanvasElement.prototype.getContext = function (type: string) {
      if (type === 'webgl' || type === 'experimental-webgl') return fakeWebGLContext();
      throw new Error('canvas not supported in this environment');
    } as any;
    Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true });

    const result = await checkWebGLWebGPUCoherence();
    expect(result).not.toBe(false);
    if (result) {
      expect(result.status).toBe('not-applicable');
    }
  });

  it('detects a physical WebGL GPU with a software WebGPU adapter', async () => {
    HTMLCanvasElement.prototype.getContext = function (type: string) {
      if (type === 'webgl' || type === 'experimental-webgl') return fakeWebGLContext();
      throw new Error('canvas not supported in this environment');
    } as any;
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: {
        requestAdapter: async () => ({
          info: {
            vendor: 'Google Inc.',
            architecture: 'SwiftShader',
            isFallbackAdapter: true,
          },
        }),
      },
    });

    const result = await checkWebGLWebGPUCoherence();
    expect(result).not.toBe(false);
    expect(result).not.toBe(null);
    if (result) {
      expect(result.status).toBe('finding');
      expect(result.artifactId).toBe('gpu:webgl-webgpu');
      expect(result.severity).toBe('medium');
    }
  });

  it('redacted or missing WebGPU adapter info is not suspicious', async () => {
    HTMLCanvasElement.prototype.getContext = function (type: string) {
      if (type === 'webgl' || type === 'experimental-webgl') return fakeWebGLContext();
      throw new Error('canvas not supported in this environment');
    } as any;
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: {
        requestAdapter: async () => ({ info: {} }),
      },
    });

    const result = await checkWebGLWebGPUCoherence();
    expect(result).not.toBe(false);
    if (result) {
      expect(result.status).toBe('not-applicable');
    }
  });

  it('passes when WebGL and WebGL2 adapter information matches', () => {
    HTMLCanvasElement.prototype.getContext = function (type: string) {
      if (type === 'webgl' || type === 'experimental-webgl' || type === 'webgl2') return fakeWebGLContext();
      throw new Error('canvas not supported in this environment');
    } as any;

    const result = checkWebGLContextCoherence();
    expect(result).toBe(false);
  });

  it('detects a WebGL/WebGL2 vendor mismatch as medium evidence', () => {
    HTMLCanvasElement.prototype.getContext = function (type: string) {
      if (type === 'webgl' || type === 'experimental-webgl') return fakeWebGLContext('NVIDIA Corporation', 'GeForce RTX 4090');
      if (type === 'webgl2') return fakeWebGLContext('AMD', 'GeForce RTX 4090');
      throw new Error('canvas not supported in this environment');
    } as any;

    const result = checkWebGLContextCoherence();
    expect(result).not.toBe(false);
    if (result) {
      expect(result.status).toBe('finding');
      expect(result.severity).toBe('medium');
      expect(result.reason).toBe('webgl-vendor-mismatch');
    }
  });

  it('treats a renderer-only WebGL/WebGL2 mismatch as weak evidence', () => {
    HTMLCanvasElement.prototype.getContext = function (type: string) {
      if (type === 'webgl' || type === 'experimental-webgl') return fakeWebGLContext('NVIDIA Corporation', 'GeForce RTX 4090');
      if (type === 'webgl2') return fakeWebGLContext('NVIDIA Corporation', 'GeForce RTX 4080');
      throw new Error('canvas not supported in this environment');
    } as any;

    const result = checkWebGLContextCoherence();
    expect(result).not.toBe(false);
    if (result) {
      expect(result.status).toBe('finding');
      expect(result.severity).toBe('weak');
      expect(result.reason).toBe('webgl-renderer-mismatch');
    }
  });

  it('detects a D3D11 renderer claim with reduced GLES-style shader precision', () => {
    const make = (range: number, precision: number) => ({ rangeMin: range, rangeMax: range, precision });
    const gl = {
      VERTEX_SHADER: 0x8b31,
      FRAGMENT_SHADER: 0x8b30,
      LOW_FLOAT: 0x8df0,
      MEDIUM_FLOAT: 0x8df1,
      HIGH_FLOAT: 0x8df2,
      getExtension: (name: string) => name === 'WEBGL_debug_renderer_info'
        ? { UNMASKED_VENDOR_WEBGL: 0x9245, UNMASKED_RENDERER_WEBGL: 0x9246 }
        : null,
      getParameter: (p: number) => p === 0x9246
        ? 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)'
        : 'NVIDIA',
      getShaderPrecisionFormat: (_shader: number, precisionType: number) =>
        precisionType === 0x8df2 ? make(127, 23) : make(15, 10),
      createShader: () => ({}),
      shaderSource: () => undefined,
      compileShader: () => undefined,
      deleteShader: () => undefined,
    };
    HTMLCanvasElement.prototype.getContext = function (type: string) {
      if (type === 'webgl' || type === 'experimental-webgl') return gl;
      throw new Error('unsupported context');
    } as any;

    const result = checkWebGLShaderBackendCoherence();
    expect(result).not.toBe(false);
    if (result) {
      expect(result.status).toBe('finding');
      expect(result.reason).toBe('d3d11-claim-with-non-d3d-shader-backend');
      expect(result.severity).toBe('medium');
    }
  });

  it('does not inspect shader backend coherence for non-D3D11 renderers', () => {
    HTMLCanvasElement.prototype.getContext = function (type: string) {
      if (type === 'webgl' || type === 'experimental-webgl') return fakeWebGLContext('NVIDIA Corporation', 'NVIDIA GeForce RTX 3060/PCIe/SSE2');
      throw new Error('unsupported context');
    } as any;
    expect(checkWebGLShaderBackendCoherence()).toBe(false);
  });

  it('detects WebGL/WebGPU vendor-family mismatches when both identities are exposed', async () => {
    HTMLCanvasElement.prototype.getContext = function (type: string) {
      if (type === 'webgl' || type === 'experimental-webgl') return fakeWebGLContext('NVIDIA Corporation', 'NVIDIA GeForce RTX 4090');
      throw new Error('unsupported context');
    } as any;
    Object.defineProperty(navigator, 'gpu', {
      configurable: true,
      value: {
        requestAdapter: async () => ({ info: { vendor: 'amd', architecture: 'rdna' } }),
      },
    });

    const result = await checkWebGLWebGPUCoherence();
    expect(result).not.toBe(false);
    if (result) {
      expect(result.status).toBe('finding');
      expect(result.reason).toBe('webgl-webgpu-vendor-family-mismatch');
    }
  });
});
