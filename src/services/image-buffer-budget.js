export const DEFAULT_MAX_DECODE_BYTES = 512 * 1024 * 1024;

/** Validate image dimensions and account for decoded pixel buffer memory. */
export function assertImageBufferBudget(width, height, {
  channels = 4,
  bytesPerChannel = 4,
  maxBytes = DEFAULT_MAX_DECODE_BYTES,
} = {}) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`Invalid image dimensions: ${width}×${height}`);
  }
  if (!Number.isSafeInteger(channels) || channels <= 0 || !Number.isSafeInteger(bytesPerChannel) || bytesPerChannel <= 0) {
    throw new Error('Invalid decoded image pixel layout.');
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error('Invalid decoded image memory limit.');
  const pixels = width * height;
  const byteLength = pixels * channels * bytesPerChannel;
  if (!Number.isSafeInteger(pixels) || !Number.isSafeInteger(byteLength) || byteLength > maxBytes) {
    const limit = maxBytes < 1024 * 1024 ? `${maxBytes} bytes` : `${(maxBytes / 1024 / 1024).toFixed(0)} MiB`;
    throw Object.assign(new RangeError(`Decoded image would exceed the ${limit} pixel buffer limit.`), { code: 'IMAGE_BUFFER_LIMIT' });
  }
  return { pixels, byteLength };
}
