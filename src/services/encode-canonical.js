import { createPixelProcessor, encodeSdrChannel, resolveImageOptions } from '../color/pipeline.js';
import { getReferenceNits, hasAbsoluteLuminance } from '../color/luminance.js';
import { encodePngBlob } from '../decoders/png-encoder.js';
import { encodeRGBE } from '../decoders/rgbe.js';
import { encodeCanvas } from './canvas-encoder.js';
import { requiresMainThread } from './browser-canvas.js';
import { throwIfAborted } from './operations.js';

export function getExportFormat(format) {
  if (['png', 'webp', 'jpeg'].includes(format)) return { kind: 'canvas', type: 'sdr', extension: format === 'jpeg' ? 'jpg' : format };
  if (format === 'hdr') return { kind: 'rgbe', type: 'hdr', extension: 'hdr' };
  const match = /^png(10|12|16)(sdr|pq|hlg|hdr)$/.exec(format || '');
  if (!match) throw new TypeError(`Unsupported image export format: ${format}`);
  const mode = match[2];
  return { kind: 'png-high-bit', type: mode === 'sdr' ? 'sdr' : 'hdr', extension: 'png',
    transfer: mode === 'sdr' || mode === 'hdr' ? 'linear' : mode, bitDepth: Number(match[1]) };
}

export function prepareExportRequest(options = {}, request = {}) {
  const format = request.format || options.format || 'png';
  const details = getExportFormat(format);
  const supportsAlpha = format !== 'jpeg' && format !== 'hdr';
  let alphaMode = request.alphaMode ?? options.alphaMode ?? 'auto';
  if (alphaMode === 'auto' || (alphaMode === 'preserve' && !supportsAlpha)) alphaMode = supportsAlpha ? 'preserve' : 'flatten';
  if (!['preserve', 'flatten', 'opaque'].includes(alphaMode)) throw new TypeError(`Unknown alpha mode: ${alphaMode}`);
  const pixelMode = request.pixelMode ?? options.pixelMode ?? 'processed';
  if (!['processed', 'original'].includes(pixelMode)) throw new TypeError(`Unknown pixel mode: ${pixelMode}`);
  const quality = request.quality ?? 0.9;
  return { format, details, alphaMode, pixelMode, backgroundColor: request.backgroundColor ?? options.backgroundColor ?? '#ffffff',
    quality: Number.isFinite(quality) ? Math.min(1, Math.max(0, quality)) : 0.9 };
}

export function processSdrBytes(image, options, request, signal) {
  const pixels = new Uint8ClampedArray(image.data.length);
  const process = createPixelProcessor(image, options, { ...request, mode: 'sdr' });
  const pixel = [0, 0, 0, 1];
  const gamma = options.gamma ?? 2.2;
  for (let i = 0; i < pixels.length; i += 4) {
    if ((i & 0x3ffff) === 0) throwIfAborted(signal);
    process(i, pixel);
    for (let channel = 0; channel < 3; channel++) {
      pixels[i + channel] = Math.round(encodeSdrChannel(pixel[channel], gamma) * 255);
    }
    pixels[i + 3] = Math.round(pixel[3] * 255);
  }
  return pixels;
}

export async function encodeCanonicalImage(image, options, request, { signal } = {}) {
  throwIfAborted(signal);
  const { width, height, data } = image;
  const { details, format, alphaMode, pixelMode, quality } = request;
  if (details.kind === 'canvas') {
    if (typeof OffscreenCanvas !== 'function' && typeof document === 'undefined') {
      throw requiresMainThread('Image encoding requires a browser canvas.');
    }
    return encodeCanvas(image, processSdrBytes(image, options, request, signal), format, quality, signal);
  }
  const resolved = resolveImageOptions(image, options);
  const readPixel = createPixelProcessor(image, resolved, { ...request, mode: details.type });
  const referenceNits = getReferenceNits(resolved);
  if (details.kind === 'rgbe') {
    // Store the calibration separately. Relative source samples remain relative
    // in the "original pixels" mode, while processed output keeps its nits.
    const calibration = pixelMode === 'processed' || hasAbsoluteLuminance(resolved) ? referenceNits : undefined;
    const bytes = encodeRGBE(width, height, data, { readPixel, referenceNits: calibration, signal });
    return new Blob([bytes], { type: 'image/vnd.radiance' });
  }
  return encodePngBlob(width, height, data, {
    ...details, alphaMode, signal, referenceNits, gamma: resolved.gamma,
    linearScaleNits: resolved.linearScaleNits ?? resolved.targetPeak,
    hlgPeakNits: resolved.hlgPeakNits, hlgGamma: resolved.hlgGamma
  }, readPixel);
}
