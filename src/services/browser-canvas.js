import { srgbToLinear } from '../color/pipeline.js';
import { assertImageBufferBudget } from './image-buffer-budget.js';
import { throwIfAborted, withOperationTimeout, withResourceTimeout } from './operations.js';

const SDR_TO_LINEAR = Float32Array.from({ length: 256 }, (_, value) => srgbToLinear(value / 255));

export function requiresMainThread(message) {
  return Object.assign(new Error(message), { code: 'REQUIRES_MAIN_THREAD' });
}

export function createImageCanvas(width, height) {
  if (typeof OffscreenCanvas === 'function') return new OffscreenCanvas(width, height);
  if (typeof document === 'undefined') throw requiresMainThread('Image processing requires a browser canvas.');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/** Decode the browser-managed SDR rendering for sources without a direct codec. */
export async function decodeNativeSdrImage(blob, { signal, maxBytes, holdWorkOnAbort } = {}) {
  throwIfAborted(signal);
  let bitmap;
  let image;
  let url;
  try {
    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await withResourceTimeout(createImageBitmap(blob), signal, (value) => value.close(), { holdWorkOnAbort });
      } catch (error) {
        if (error?.name === 'AbortError' || error?.name === 'TimeoutError' || typeof Image !== 'function') throw error;
      }
    }
    if (!bitmap) {
      if (typeof Image !== 'function' || typeof URL.createObjectURL !== 'function') {
        throw requiresMainThread('This browser has no supported image decoder for this file.');
      }
      url = URL.createObjectURL(blob);
      image = new Image();
      await withOperationTimeout(new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () => reject(new Error('The browser could not decode this image.'));
        image.src = url;
      }), signal, { holdWorkOnAbort });
    }

    const width = bitmap?.width ?? image.naturalWidth;
    const height = bitmap?.height ?? image.naturalHeight;
    const { pixels } = assertImageBufferBudget(width, height, { maxBytes });
    const canvas = createImageCanvas(width, height);
    const context = canvas.getContext('2d', { colorSpace: 'srgb', colorType: 'unorm8', willReadFrequently: true });
    if (!context) throw new Error('Could not create an sRGB Canvas context.');
    context.drawImage(bitmap || image, 0, 0, width, height);
    const bytes = context.getImageData(0, 0, width, height, { colorSpace: 'srgb', pixelFormat: 'rgba-unorm8' }).data;
    if (bytes.length !== pixels * 4) throw new Error('Canvas returned an inconsistent pixel buffer.');
    const data = new Float32Array(pixels * 4);
    let opaque = true;
    for (let i = 0; i < data.length; i += 4) {
      if ((i & 0x3ffff) === 0) throwIfAborted(signal);
      data[i] = SDR_TO_LINEAR[bytes[i]];
      data[i + 1] = SDR_TO_LINEAR[bytes[i + 1]];
      data[i + 2] = SDR_TO_LINEAR[bytes[i + 2]];
      data[i + 3] = bytes[i + 3] / 255;
      opaque &&= bytes[i + 3] === 255;
    }
    return { width, height, data, sourceHDR: false, decodedHDR: false, alpha: opaque ? 'opaque' : 'straight',
      bitDepth: 8, luminanceUnit: 'relative', warnings: [] };
  } finally {
    bitmap?.close?.();
    if (image) {
      image.onload = image.onerror = null;
      image.removeAttribute('src');
    }
    if (url) URL.revokeObjectURL(url);
  }
}
