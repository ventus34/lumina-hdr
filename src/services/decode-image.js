import { assertImageBufferBudget, DEFAULT_MAX_DECODE_BYTES } from './image-buffer-budget.js';
import { canonicalizeImage } from './image.js';
import { isPng } from '../decoders/png-format.js';
import { inspectNativeImage } from '../decoders/native-image-metadata.js';
import { decodeNativeSdrImage, requiresMainThread } from './browser-canvas.js';
import { throwIfAborted, withOperationTimeout } from './operations.js';

export { assertImageBufferBudget };

const MAX_INPUT_BYTES = 512 * 1024 * 1024;

function isBlob(value) {
  return typeof Blob === 'function' && value instanceof Blob;
}

function normalizeExtension(filename, type) {
  const extension = /\.([a-z0-9]+)$/i.exec(filename)?.[1].toLowerCase();
  if (extension) return extension;
  const mimeMap = {
    'image/avif': 'avif',
    'image/exr': 'exr',
    'image/vnd.radiance': 'hdr',
    'image/x-hdr': 'hdr',
    'image/jxr': 'jxr',
    'image/vnd.ms-photo': 'jxr',
  };
  return mimeMap[String(type || '').toLowerCase()] || '';
}

/** Decode a File/Blob on the current thread. This same entry point is imported by the worker. */
export async function decodeImage(file, { signal, maxBytes = DEFAULT_MAX_DECODE_BYTES, holdWorkOnAbort = false } = {}) {
  throwIfAborted(signal);
  if (!isBlob(file) && typeof file?.arrayBuffer !== 'function') throw new TypeError('decodeImage expects a File or Blob.');
  assertImageBufferBudget(1, 1, { maxBytes });
  if (Number(file.size) > MAX_INPUT_BYTES) throw new Error('Image file exceeds the 512 MiB input limit.');
  const filename = file.name || file.filename || '';
  const buffer = await withOperationTimeout(file.arrayBuffer(), signal, { holdWorkOnAbort });
  throwIfAborted(signal);
  return decodeImageBuffer(buffer, filename, { signal, type: file.type, blob: file, maxBytes, holdWorkOnAbort });
}

/** Decode an ArrayBuffer in the current context; used by worker tasks and adapter tests. */
export async function decodeImageBuffer(buffer, filename = '', { signal, type = '', blob = null, maxBytes = DEFAULT_MAX_DECODE_BYTES, holdWorkOnAbort = false } = {}) {
  throwIfAborted(signal);
  assertImageBufferBudget(1, 1, { maxBytes });
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength > MAX_INPUT_BYTES) throw new Error('Image file exceeds the 512 MiB input limit.');
  const extension = normalizeExtension(filename, type);
  const png = isPng(bytes);
  let usesNativeDecoder = false;
  let result;
  try {
    if (png) {
      const { inspectPng, decodeColorPng } = await import('../decoders/png-decoder.js');
      const info = inspectPng(bytes, { maxBytes, signal });
      if (info.supported && typeof DecompressionStream === 'function') {
        result = await decodeColorPng(bytes, info, { signal });
      } else {
        usesNativeDecoder = true;
        result = await decodeNativeSdrImage(blob || new Blob([bytes], { type: 'image/png' }), { signal, maxBytes, holdWorkOnAbort });
        result.sourceHDR = info.hdr;
        result.bitDepth = Math.min(info.bitDepth, 8);
        result.sourceColor = { primaries: info.primaries, transfer: info.transfer, bitDepth: info.bitDepth };
        result.warnings.push(...info.warnings);
        if (info.hdr) result.warnings.push('This HDR PNG was decoded through the browser SDR path and HDR detail was lost.');
        else if (info.bitDepth > 8) result.warnings.push('The browser PNG path reduced the source precision to 8 bits.');
      }
    } else if (extension === 'avif' || extension === 'avifs') {
      usesNativeDecoder = true;
      const { decodeAVIF } = await import('../decoders/avif.js');
      result = await decodeAVIF(bytes, blob || new Blob([bytes], { type: 'image/avif' }), { signal, maxBytes, holdWorkOnAbort });
    } else if (extension === 'exr') {
      const { decodeEXR } = await import('../decoders/exr.js');
      result = decodeEXR(bytes, { signal, maxBytes });
    } else if (['jxr', 'wdp', 'hdp'].includes(extension)) {
      const { decodeJXR } = await import('../decoders/jxr.js');
      result = await decodeJXR(bytes, { signal, maxBytes });
    } else if (['hdr', 'rgbe'].includes(extension)) {
      const { decodeRGBE } = await import('../decoders/rgbe.js');
      result = decodeRGBE(bytes, { signal, maxBytes });
    } else if (String(type).startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i.test(filename)) {
      const source = inspectNativeImage(bytes);
      if (source) assertImageBufferBudget(source.width, source.height, { maxBytes });
      usesNativeDecoder = true;
      result = await decodeNativeSdrImage(blob || new Blob([bytes], { type: type || 'application/octet-stream' }), { signal, maxBytes, holdWorkOnAbort });
      if (source?.bitDepth > 8) result.warnings.push('The browser decoder reduced the source precision to 8 bits.');
    } else {
      throw new Error(`Unsupported image format${extension ? `: .${extension}` : ''}.`);
    }
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    if (typeof document === 'undefined' && usesNativeDecoder && !error?.code) {
      throw requiresMainThread(error.message);
    }
    throw error;
  }
  throwIfAborted(signal);
  return canonicalizeImage(result, { signal, maxBytes });
}
