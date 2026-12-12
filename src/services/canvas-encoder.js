import { createImageCanvas } from './browser-canvas.js';
import { throwIfAborted, withOperationTimeout } from './operations.js';

export async function encodeCanvas({ width, height }, pixels, format, quality, signal) {
  throwIfAborted(signal);
  const canvas = createImageCanvas(width, height);
  const context = canvas.getContext('2d', { alpha: true });
  if (!context) throw new Error('Could not create a 2D canvas for image export.');
  const imageData = typeof ImageData === 'function'
    ? new ImageData(pixels, width, height)
    : context.createImageData(width, height);
  if (imageData.data !== pixels) imageData.data.set(pixels);
  context.putImageData(imageData, 0, 0);
  throwIfAborted(signal);

  const mime = format === 'jpeg' ? 'image/jpeg' : format === 'webp' ? 'image/webp' : 'image/png';
  let blob;
  if (typeof canvas.convertToBlob === 'function') {
    const blobPromise = canvas.convertToBlob({ type: mime, quality: format === 'jpeg' || format === 'webp' ? quality : undefined });
    blob = await withOperationTimeout(blobPromise, signal, { timeoutMs: 120_000, description: 'Image encoding' });
  } else {
    const blobPromise = new Promise((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result) resolve(result);
        else reject(new Error('The browser could not create the exported image.'));
      }, mime, quality);
    });
    blob = await withOperationTimeout(blobPromise, signal, { timeoutMs: 120_000, description: 'Image encoding' });
  }
  throwIfAborted(signal);
  if (!blob) throw new Error('The browser could not create the exported image.');
  if (blob.type && blob.type !== mime) throw new Error(`This browser does not support ${format.toUpperCase()} encoding.`);
  return blob;
}
