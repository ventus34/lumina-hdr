import { encodeCanonicalImage, prepareExportRequest, processSdrBytes } from './encode-canonical.js';
import { encodeCanvas } from './canvas-encoder.js';
import { throwIfAborted } from './operations.js';
import { assertImageBufferBudget } from './image-buffer-budget.js';
import { processingClient, copyTypedArrayForTransfer } from './processing-client.js';

const MAX_MAIN_THREAD_FALLBACK_BYTES = 8 * 1024 * 1024;

function assertFallbackSize(image, signal) {
  throwIfAborted(signal);
  if (image.data.byteLength > MAX_MAIN_THREAD_FALLBACK_BYTES) {
    throw new Error('Background image workers are unavailable. To avoid freezing the viewer, main-thread export is limited to 8 MiB of source pixels. Try a smaller image or a browser with Web Worker support.');
  }
}

function prepareImageTask(image, options, request) {
  const data = copyTypedArrayForTransfer(image.data);
  return { payload: { image: { ...image, data }, options, request }, transfer: [data.buffer] };
}

function workerOptions(options) {
  const { signal: _signal, ...settings } = options;
  return settings;
}

/** Export a canonical linear Rec.709 Float32 RGBA frame without transferring its ownership. */
export async function exportImageBlob(image, options = {}, exportOptions = {}) {
  const request = prepareExportRequest(options, exportOptions);
  const signal = exportOptions.signal ?? options.signal;
  const { byteLength } = assertImageBufferBudget(image?.width, image?.height);
  if (!(image?.data instanceof Float32Array) || image.data.byteLength !== byteLength) {
    throw new TypeError('Image data must contain exactly width × height × 4 Float32 RGBA values.');
  }
  throwIfAborted(signal);
  const settings = workerOptions(options);
  return processingClient.runPrepared('export-image', byteLength, () => prepareImageTask(image, settings, request), {
    signal,
    workingBytes: Math.ceil(byteLength * 2.1),
    async fallback({ cause }) {
      if (request.details.kind === 'canvas' && cause?.code === 'REQUIRES_MAIN_THREAD') {
        // Release the worker slot before scheduling this fallback in the caller.
        throw cause;
      }
      assertFallbackSize(image, signal);
      return encodeCanonicalImage(image, settings, request, { signal });
    }
  }).catch(async (error) => {
    if (error.code !== 'REQUIRES_MAIN_THREAD' || request.details.kind !== 'canvas') throw error;
    const pixels = await processingClient.runPrepared('process-sdr-pixels', byteLength, () => prepareImageTask(image, settings, request), {
      signal,
      workingBytes: Math.ceil(byteLength * 1.25),
      fallback() {
        assertFallbackSize(image, signal);
        return processSdrBytes(image, settings, request, signal);
      }
    });
    return encodeCanvas(image, pixels, request.format, request.quality, signal);
  });
}

/** Batch conversions keep decoded source pixels in the worker whenever possible. */
export async function convertFileBlob(file, options = {}, exportOptions = {}) {
  const signal = exportOptions.signal ?? options.signal;
  const settings = workerOptions(options);
  const request = prepareExportRequest(settings, exportOptions);
  try {
    return await processingClient.convertImage(file, settings, request, { signal });
  } catch (error) {
    if (!['WORKER_UNAVAILABLE', 'REQUIRES_MAIN_THREAD'].includes(error?.code)) throw error;
    const image = await processingClient.decodeImage(file, { signal });
    const blob = await exportImageBlob(image, settings, exportOptions);
    return { blob, warnings: image.warnings };
  }
}
