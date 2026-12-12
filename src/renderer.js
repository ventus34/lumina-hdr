import { resolveImageOptions, resolveToneMapWhite } from './color/pipeline.js';
import { getReferenceNits, resolveExposure } from './color/luminance.js';
import { VERTEX_SHADER_SOURCE, FRAGMENT_SHADER_SOURCE } from './renderer/shaders.js';

/**
 * WebGL2 Renderer for High Precision Floating-Point Images.
 * Provides GPU-accelerated rendering, real-time tone mapping, split-screen comparisons,
 * panning, zooming, and checkerboard background rendering.
 */

export class WebGLRenderer {
  constructor(canvas, { maxImageBytes = 512 * 1024 * 1024, useDevicePixelRatio = true } = {}) {
    if (!canvas || typeof canvas.getContext !== 'function') throw new TypeError('WebGLRenderer requires a canvas element.');
    this.canvas = canvas;
    this.maxImageBytes = maxImageBytes;
    this.useDevicePixelRatio = useDevicePixelRatio;
    this.disposed = false;
    this.contextLost = false;
    this.imageData = null;
    this.lastOptions = null;
    this.positionBuffer = null;
    this.capabilities = null;
    this.gl = canvas.getContext('webgl2', {
      alpha: false,
      depth: false,
      stencil: false,
      antialias: true,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true // Support viewport pixel readback.
    });

    if (!this.gl) {
      throw new Error('WebGL 2 is unavailable. This browser or graphics device cannot render HDR images.');
    }

    this.program = null;
    this.texture = null;
    this.imageWidth = 1;
    this.imageHeight = 1;
    this.refreshCapabilities();

    // Camera variables
    this.zoom = 1.0;
    this.panX = 0.0;
    this.panY = 0.0;

    this.initShaders();
    this.initBuffers();
    this.onContextLost = (event) => {
      event?.preventDefault?.();
      this.contextLost = true;
    };
    this.onContextRestored = () => {
      if (this.disposed) return;
      this.contextLost = false;
      try {
        this.refreshCapabilities();
        this.initShaders();
        this.initBuffers();
        this.texture = null;
        if (this.imageData) {
          const { width, height, data, alpha, hasZeroAlphaEmission } = this.imageData;
          this.setImage(width, height, data, { resetView: false, alpha, hasZeroAlphaEmission });
        }
        if (this.lastOptions) {
          const nativeHdr = Boolean(this.lastOptions.nativeHdr);
          if (!this.setDrawingBufferColorSpace(nativeHdr) && nativeHdr) {
            this.lastOptions = { ...this.lastOptions, nativeHdr: false };
            const CustomEventConstructor = globalThis.CustomEvent;
            if (CustomEventConstructor) {
              this.canvas.dispatchEvent?.(new CustomEventConstructor('lumina:native-hdr-unavailable'));
            }
          }
        }
        if (this.lastOptions) this.render(this.lastOptions);
      } catch (error) {
        this.contextLost = true;
        this.canvas.dispatchEvent(new CustomEvent('lumina:renderer-error', { detail: error.message }));
      }
    };
    canvas.addEventListener?.('webglcontextlost', this.onContextLost, false);
    canvas.addEventListener?.('webglcontextrestored', this.onContextRestored, false);
  }

  refreshCapabilities() {
    const gl = this.gl;
    if (!gl || gl.isContextLost?.()) {
      this.capabilities = { webgl2: false, contextLost: true };
      return this.capabilities;
    }
    const floatColorBuffer = gl.getExtension('EXT_color_buffer_float');
    this.floatLinearExt = gl.getExtension('OES_texture_float_linear');
    this.halfFloatLinearExt = gl.getExtension('OES_texture_half_float_linear');
    this.capabilities = Object.freeze({
      webgl2: true,
      floatColorBuffer: Boolean(floatColorBuffer),
      floatLinearFiltering: Boolean(this.floatLinearExt),
      halfFloatLinearFiltering: Boolean(this.halfFloatLinearExt),
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      maxRenderbufferSize: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
      maxViewportDimensions: gl.getParameter(gl.MAX_VIEWPORT_DIMS)
    });
    return this.capabilities;
  }

  assertUsable() {
    if (this.disposed) throw new Error('The WebGL renderer has been disposed.');
    if (this.contextLost || this.gl?.isContextLost?.()) {
      this.contextLost = true;
      throw new Error('The graphics context was lost. Wait for it to recover, then retry the image operation.');
    }
  }

  setDrawingBufferColorSpace(nativeHdr) {
    const gl = this.gl;
    if (!gl || !('drawingBufferColorSpace' in gl)) return !nativeHdr;
    const previous = gl.drawingBufferColorSpace;
    const desired = nativeHdr ? 'rec2100-pq' : 'srgb';
    try {
      gl.drawingBufferColorSpace = desired;
      if (gl.drawingBufferColorSpace === desired) return true;
    } catch {
      // Restore the last known setting if the browser rejected the request.
    }
    try { gl.drawingBufferColorSpace = previous; } catch { /* Keep the context's current setting. */ }
    return false;
  }

  initShaders() {
    this.assertUsable();
    const gl = this.gl;

    const vs = gl.createShader(gl.VERTEX_SHADER);
    if (!vs) throw new Error('Could not allocate the WebGL vertex shader.');
    gl.shaderSource(vs, VERTEX_SHADER_SOURCE);
    gl.compileShader(vs);
    if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
      const message = gl.getShaderInfoLog(vs) || 'unknown shader error';
      gl.deleteShader(vs);
      throw new Error('Vertex shader compile error: ' + message);
    }

    const fs = gl.createShader(gl.FRAGMENT_SHADER);
    if (!fs) {
      gl.deleteShader(vs);
      throw new Error('Could not allocate the WebGL fragment shader.');
    }
    gl.shaderSource(fs, FRAGMENT_SHADER_SOURCE);
    gl.compileShader(fs);
    if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
      const message = gl.getShaderInfoLog(fs) || 'unknown shader error';
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      throw new Error('Fragment shader compile error: ' + message);
    }

    this.program = gl.createProgram();
    if (!this.program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      throw new Error('Could not allocate the WebGL shader program.');
    }
    gl.attachShader(this.program, vs);
    gl.attachShader(this.program, fs);
    gl.linkProgram(this.program);

    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) {
      const message = gl.getProgramInfoLog(this.program) || 'unknown program error';
      gl.deleteProgram(this.program);
      this.program = null;
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      throw new Error('Shader program linking error: ' + message);
    }

    gl.deleteShader(vs);
    gl.deleteShader(fs);
  }

  initBuffers() {
    this.assertUsable();
    const gl = this.gl;
    const vertices = new Float32Array([
      -1.0, -1.0,
       1.0, -1.0,
      -1.0,  1.0,
      -1.0,  1.0,
       1.0, -1.0,
       1.0,  1.0,
    ]);

    const positionBuffer = gl.createBuffer();
    if (!positionBuffer) throw new Error('Could not allocate the WebGL image buffer.');
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);

    const positionAttributeLocation = gl.getAttribLocation(this.program, 'a_position');
    gl.enableVertexAttribArray(positionAttributeLocation);
    gl.vertexAttribPointer(positionAttributeLocation, 2, gl.FLOAT, false, 0, 0);
    this.positionBuffer = positionBuffer;
  }

  /**
   * Uploads floating-point RGBA image data to GPU.
   * @param {number} width 
   * @param {number} height 
   * @param {Float32Array} floatData 
   */
  setImage(width, height, floatData, { resetView = true, alpha = 'straight', hasZeroAlphaEmission = false } = {}) {
    this.assertUsable();
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
      throw new TypeError('Image dimensions must be positive integers.');
    }
    if (!floatData || floatData.length !== width * height * 4) {
      throw new TypeError('Image data must contain exactly width × height × 4 RGBA values.');
    }
    if (!(floatData instanceof Float32Array)) {
      throw new TypeError('Image data must be a Float32Array of linear RGBA values.');
    }
    const byteLength = floatData.byteLength ?? floatData.length * Float32Array.BYTES_PER_ELEMENT;
    if (!Number.isFinite(this.maxImageBytes) || this.maxImageBytes < 0 || byteLength > this.maxImageBytes) {
      throw new RangeError(`Image data uses ${(byteLength / (1024 * 1024)).toFixed(0)} MiB; the renderer limit is ${(this.maxImageBytes / (1024 * 1024)).toFixed(0)} MiB.`);
    }
    const gl = this.gl;
    const maxTextureSize = this.capabilities?.maxTextureSize || gl.getParameter(gl.MAX_TEXTURE_SIZE);
    if (width > maxTextureSize || height > maxTextureSize) {
      throw new RangeError(`Image dimensions ${width} × ${height} exceed this GPU's ${maxTextureSize}px texture limit.`);
    }
    const nextTexture = gl.createTexture();
    if (!nextTexture) throw new Error('The graphics device could not allocate an image texture.');
    gl.bindTexture(gl.TEXTURE_2D, nextTexture);

    // Set texture wrapping to clamp
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // Determine internal format and filtering mode based on browser extensions
    const filterAlpha = alpha !== 'opaque';
    const internalFormat = filterAlpha || this.floatLinearExt || !this.halfFloatLinearExt ? gl.RGBA32F : gl.RGBA16F;
    const filterMode = !filterAlpha && (this.floatLinearExt || this.halfFloatLinearExt) ? gl.LINEAR : gl.NEAREST;
    if (!filterAlpha && !this.floatLinearExt && !this.halfFloatLinearExt) {
      // No float linear filtering support at all. Fall back to nearest filtering.
      console.warn('Lumina HDR Renderer - Float texture linear filtering is not supported on this browser/hardware. Falling back to NEAREST filtering.');
    }

    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filterMode);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filterMode);

    // Clear a bounded number of unrelated stale errors before this upload.
    let staleErrors = 0;
    while (staleErrors < 16) {
      const staleError = gl.getError();
      if (staleError === gl.NO_ERROR) break;
      staleErrors++;
    }

    // Upload as floating point RGBA texture
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      internalFormat,
      width,
      height,
      0,
      gl.RGBA,
      gl.FLOAT,
      floatData
    );

    const uploadError = gl.getError();
    if (uploadError !== gl.NO_ERROR) {
      gl.deleteTexture(nextTexture);
      const errorName = uploadError === gl.OUT_OF_MEMORY ? 'out of memory' : `WebGL error ${uploadError}`;
      throw new Error(`The GPU could not upload this image (${errorName}). Try a smaller image or close other GPU-intensive tabs.`);
    }

    if (this.texture) gl.deleteTexture(this.texture);
    this.texture = nextTexture;
    this.imageWidth = width;
    this.imageHeight = height;
    this.imageData = { width, height, data: floatData, alpha, hasZeroAlphaEmission };

    // Reset pan & zoom when loading a new image
    if (resetView) this.resetView();
  }

  resetView() {
    this.zoom = 1.0;
    this.panX = 0.0;
    this.panY = 0.0;
  }

  setPan(x, y) {
    this.panX = x;
    this.panY = y;
  }

  setZoom(level) {
    this.zoom = Math.max(0.1, Math.min(50.0, level));
  }

  /**
   * Resize the WebGL canvas drawing buffer to match its display size.
   */
  resize() {
    this.assertUsable();
    const canvas = this.canvas;
    const ratio = this.useDevicePixelRatio ? (globalThis.devicePixelRatio || 1) : 1;
    const limits = this.capabilities?.maxViewportDimensions || [Infinity, Infinity];
    const width = Math.max(1, Math.min(limits[0], Math.round((canvas.clientWidth || 1) * ratio)));
    const height = Math.max(1, Math.min(limits[1], Math.round((canvas.clientHeight || 1) * ratio)));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      this.gl.viewport(0, 0, width, height);
    }
  }

  /**
   * Render the image with parameters.
   * @param {{
   *   exposure: number,
   *   gamma: number,
   *   contrast: number,
   *   sdrBoost: number,
   *   toneMapper: number,
   *   splitX: number
   * }} options 
   */
  render(options, keepCanvasSize = false) {
    if (this.disposed) return false;
    this.lastOptions = { ...options };
    if (this.contextLost || this.gl.isContextLost?.()) return false;
    const gl = this.gl;
    options = resolveImageOptions(null, options);
    if (!keepCanvasSize) {
      this.resize();
    } else {
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }

    gl.clearColor(0.0, 0.0, 0.0, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (!this.texture) return false;

    gl.useProgram(this.program);

    // Set layout uniforms
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_zoom'), this.zoom);
    gl.uniform2f(gl.getUniformLocation(this.program, 'u_pan'), this.panX, this.panY);
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_image_aspect'), this.imageWidth / this.imageHeight);
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_canvas_aspect'), this.canvas.width / this.canvas.height);

    // Set tone mapping parameter uniforms
    const inputWhite = getReferenceNits(options);
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_exposure'), resolveExposure(options));
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_gamma'), options.gamma ?? 2.2);
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_contrast'), options.contrast ?? 1);
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_sdr_boost'), options.sdrBoost ?? 1);
    gl.uniform1i(gl.getUniformLocation(this.program, 'u_tone_mapper'), options.toneMapper ?? 0);
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_tone_map_white'), resolveToneMapWhite(options));

    // Set split-screen divider position
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_split_x'), options.splitX ?? 0);
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_split_y'), options.splitY ?? 0.5);

    // Set comparison mode and blend opacity
    let compMode = 0;
    if (options.previewMode === 'split') compMode = 0;
    else if (options.previewMode === 'split-h') compMode = 1;
    else if (options.previewMode === 'side-by-side') compMode = 2;
    else if (options.previewMode === 'blend') compMode = 3;
    gl.uniform1i(gl.getUniformLocation(this.program, 'u_comparison_mode'), compMode);
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_blend_opacity'), options.blendOpacity !== undefined ? options.blendOpacity : 0.5);

    // Set native HDR uniforms
    gl.uniform1i(gl.getUniformLocation(this.program, 'u_native_hdr'), options.nativeHdr ? 1 : 0);
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_sdr_white'), getReferenceNits({ sdrWhite: options.sdrWhite }));
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_input_white'), inputWhite);

    // Set visualization overlays
    gl.uniform1i(gl.getUniformLocation(this.program, 'u_heatmap'), options.heatmap ? 1 : 0);
    gl.uniform1i(gl.getUniformLocation(this.program, 'u_clipping_warning'), options.clippingWarning ? 1 : 0);

    // Set smart upmix uniform
    gl.uniform1i(gl.getUniformLocation(this.program, 'u_smart_upmix'), options.smartUpmix ? 1 : 0);

    // Set color grading uniforms
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_saturation'), options.saturation !== undefined ? options.saturation : 1.0);
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_highlights'), options.highlights !== undefined ? options.highlights : 0.0);
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_shadows'), options.shadows !== undefined ? options.shadows : 0.0);
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_temp'), options.temp !== undefined ? options.temp : 0.0);
    gl.uniform1f(gl.getUniformLocation(this.program, 'u_tint'), options.tint !== undefined ? options.tint : 0.0);

    // Bind texture
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(gl.getUniformLocation(this.program, 'u_image'), 0);
    gl.uniform1i(gl.getUniformLocation(this.program, 'u_filter_alpha'), this.imageData?.alpha === 'opaque' ? 0 : 1);
    gl.uniform1i(gl.getUniformLocation(this.program, 'u_zero_alpha_emission'), this.imageData?.hasZeroAlphaEmission ? 1 : 0);

    // Draw full-screen quad
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    return true;
  }

  /**
   * Returns standard 8-bit RGBA pixel data currently rendered in the viewport.
   * Useful for exporting the tone-mapped SDR image.
   * @returns {Uint8ClampedArray}
   */
  readPixels() {
    this.assertUsable();
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w * h * 4 > Number.MAX_SAFE_INTEGER) {
      throw new RangeError('The current canvas dimensions are invalid for pixel readback.');
    }
    const pixels = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const readError = gl.getError();
    if (readError !== gl.NO_ERROR) throw new Error(`Could not read rendered pixels from the GPU (WebGL error ${readError}).`);

    // WebGL reads pixels bottom-to-top, so we flip the rows vertically
    const flippedPixels = new Uint8ClampedArray(w * h * 4);
    const rowBytes = w * 4;
    for (let y = 0; y < h; y++) {
      const srcRow = y * rowBytes;
      const dstRow = (h - 1 - y) * rowBytes;
      flippedPixels.set(pixels.subarray(srcRow, srcRow + rowBytes), dstRow);
    }

    // Force alpha to 255 (fully opaque) since the WebGL context is created with alpha: false.
    // This prevents gl.readPixels from returning 0 alpha on some systems/browsers (like Safari on macOS).
    for (let i = 3; i < flippedPixels.length; i += 4) {
      flippedPixels[i] = 255;
    }

    return flippedPixels;
  }

  dispose() {
    if (this.disposed) return;
    this.canvas.removeEventListener?.('webglcontextlost', this.onContextLost, false);
    this.canvas.removeEventListener?.('webglcontextrestored', this.onContextRestored, false);
    if (!this.contextLost && !this.gl?.isContextLost?.()) {
      if (this.texture) this.gl.deleteTexture(this.texture);
      if (this.positionBuffer) this.gl.deleteBuffer(this.positionBuffer);
      if (this.program) this.gl.deleteProgram(this.program);
    }
    this.texture = null;
    this.positionBuffer = null;
    this.program = null;
    this.imageData = null;
    this.lastOptions = null;
    this.disposed = true;
  }
}
