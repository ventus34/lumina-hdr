import { decodeImage } from '../services/decode-image.js';
import { encodeCanonicalImage, processSdrBytes } from '../services/encode-canonical.js';

export async function runProcessingTask(task, payload = {}) {
  switch (task) {
    case 'decode-image':
      return decodeImage(payload.file, { maxBytes: payload.maxBytes });
    case 'convert-image': {
      const image = await decodeImage(payload.file, { maxBytes: payload.maxBytes });
      const blob = await encodeCanonicalImage(image, payload.options, payload.request);
      return { blob, warnings: image.warnings };
    }
    case 'export-image':
      return encodeCanonicalImage(payload.image, payload.options, payload.request);
    case 'process-sdr-pixels':
      return processSdrBytes(payload.image, payload.options, payload.request);
    default:
      throw Object.assign(new Error(`Unsupported processing task: ${task}`), { code: 'UNKNOWN_TASK' });
  }
}

export function getTransferables(result) {
  if (ArrayBuffer.isView(result)) return [result.buffer];
  if (result instanceof ArrayBuffer) return [result];
  if (!result || typeof result !== 'object') return [];
  const transfer = new Set();
  for (const value of Object.values(result)) {
    if (ArrayBuffer.isView(value)) transfer.add(value.buffer);
    else if (value instanceof ArrayBuffer) transfer.add(value);
  }
  return [...transfer];
}
