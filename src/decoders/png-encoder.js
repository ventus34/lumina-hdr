import { throwIfAborted } from '../services/operations.js';
import { applyGrade, createPrimariesTransform, encodeHlgRgb, encodeSdrChannel, getReferenceNits, nitsToPq, normalizeBackground, DEFAULT_HLG_PEAK_NITS, DEFAULT_HLG_SYSTEM_GAMMA } from '../color/pipeline.js';
import { PNG_SIGNATURE, PNG_HLG_GAMMA_KEY, PNG_HLG_PEAK_KEY, PNG_LINEAR_SCALE_KEY, pngChunk, pngTextChunk } from './png-format.js';

const PIXELS_PER_CHUNK = 16_384;
const toRec2020 = createPrimariesTransform('rec709', 'rec2020');

function createPngScanlines(width, height, readPixel, encodePixel, bitDepth, signal) {
  const maxValue = (1 << bitDepth) - 1;
  const scale16 = 65535 / maxValue;
  const pixel = [0, 0, 0, 1];
  let index = 0;
  const pixelCount = width * height;
  const quantize = (value) => Math.round(Math.min(maxValue, Math.max(0, Math.round(value * maxValue))) * scale16);
  return new ReadableStream({
    pull(controller) {
      throwIfAborted(signal);
      const count = Math.min(PIXELS_PER_CHUNK, pixelCount - index);
      const rowStarts = Math.ceil((index + count) / width) - Math.ceil(index / width);
      const bytes = new Uint8Array(count * 8 + rowStarts);
      let offset = 0;
      for (let i = 0; i < count; i++, index++) {
        if (index % width === 0) bytes[offset++] = 0; // PNG filter None
        readPixel(index * 4, pixel);
        const rgb = encodePixel(pixel);
        for (let channel = 0; channel < 4; channel++) {
          const value = quantize(channel === 3 ? pixel[3] : rgb[channel]);
          bytes[offset++] = value >>> 8;
          bytes[offset++] = value & 255;
        }
      }
      controller.enqueue(bytes);
      if (index === pixelCount) controller.close();
    }
  });
}

function createRawPixelReader(data, options) {
  const background = normalizeBackground(options.backgroundColor);
  const alphaMode = options.forceOpaque ? 'opaque' : options.alphaMode || 'preserve';
  if (!['preserve', 'flatten', 'opaque'].includes(alphaMode)) throw new TypeError(`Unknown alpha mode: ${alphaMode}`);
  return (index, out) => {
    const sourceAlpha = data[index + 3];
    const alpha = alphaMode === 'opaque' || !Number.isFinite(sourceAlpha)
      ? 1 : Math.min(1, Math.max(0, sourceAlpha));
    for (let channel = 0; channel < 3; channel++) {
      out[channel] = alphaMode === 'flatten'
        ? data[index + channel] * alpha + background[channel] * (1 - alpha)
        : data[index + channel];
    }
    out[3] = alphaMode === 'flatten' ? 1 : alpha;
  };
}

function createOutputTransfer(options, { type, transfer, linearScaleNits, hlgPeakNits, hlgGamma }, graded) {
  const referenceNits = options.referenceNits ?? getReferenceNits(options);
  if (type === 'sdr') {
    if (!graded && options.processed) return (pixel) => pixel;
    if (!graded && options.toneMapperFunc) return (pixel) => options.toneMapperFunc(...pixel);
    return (pixel) => pixel.map((value) => encodeSdrChannel(value, options.gamma ?? 2.2));
  }
  const input = graded || options.processed ? (pixel) => pixel : (pixel) => applyGrade(pixel, options);
  if (transfer === 'pq') {
    return (pixel) => toRec2020(input(pixel)).map((value) => nitsToPq(value * referenceNits));
  }
  if (transfer === 'hlg') {
    const hlg = { referenceWhiteNits: referenceNits, peakNits: hlgPeakNits, gamma: hlgGamma };
    return (pixel) => encodeHlgRgb(toRec2020(input(pixel)), hlg);
  }
  const scale = referenceNits / linearScaleNits;
  return (pixel) => input(pixel).map((value) => value * scale);
}

function pngHeaders(width, height, { type, transfer, bitDepth, linearScaleNits, hlgPeakNits, hlgGamma }, alphaMode) {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header[8] = 16; // 10- and 12-bit samples use a 16-bit container with sBIT.
  header[9] = 6; // RGBA

  let cicp;
  if (type === 'sdr') cicp = [1, 13, 0, 1];
  else if (transfer === 'pq') cicp = [9, 16, 0, 1];
  else if (transfer === 'hlg') cicp = [9, 18, 0, 1];
  else cicp = [1, 8, 0, 1];

  const headers = [PNG_SIGNATURE, pngChunk('IHDR', header), pngChunk('cICP', Uint8Array.from(cicp)),
    pngChunk('sBIT', new Uint8Array(4).fill(bitDepth))];
  if (type === 'hdr' && transfer === 'linear') headers.push(pngTextChunk(PNG_LINEAR_SCALE_KEY, linearScaleNits));
  if (type === 'hdr' && transfer === 'hlg') {
    headers.push(pngTextChunk(PNG_HLG_PEAK_KEY, hlgPeakNits), pngTextChunk(PNG_HLG_GAMMA_KEY, hlgGamma));
  }
  if (alphaMode) headers.push(pngTextChunk('LuminaAlphaMode', alphaMode));
  return headers;
}

function scaleWithin(value, fallback, min, max) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

/** Compress bounded groups of pixels directly into PNG chunks. */
export async function encodePngBlob(width, height, data, options = {}, readPixel) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 0x7fffffff || height > 0x7fffffff) {
    throw new TypeError('PNG width and height must be positive integers within the PNG limits.');
  }
  if (!data || data.length !== width * height * 4) {
    throw new TypeError('PNG image data must contain exactly width × height × 4 RGBA values.');
  }
  const bitDepth = options.bitDepth ?? 16;
  const type = options.type ?? 'hdr';
  const transfer = options.transfer ?? 'linear';
  if (![10, 12, 16].includes(bitDepth)) throw new RangeError('PNG bit depth must be 10, 12 or 16.');
  if (!['sdr', 'hdr'].includes(type)) throw new TypeError(`Unsupported PNG type: ${type}`);
  if (!['linear', 'pq', 'hlg'].includes(transfer)) throw new TypeError(`Unsupported PNG transfer: ${transfer}`);
  const details = {
    type, transfer, bitDepth,
    linearScaleNits: scaleWithin(options.linearScaleNits ?? options.targetPeak, 1000, 1, 10000),
    hlgPeakNits: scaleWithin(options.hlgPeakNits, DEFAULT_HLG_PEAK_NITS, 1, 10000),
    hlgGamma: scaleWithin(options.hlgGamma, DEFAULT_HLG_SYSTEM_GAMMA, 0.1, 5)
  };
  const outputTransfer = createOutputTransfer(options, details, Boolean(readPixel));
  const parts = pngHeaders(width, height, details, options.alphaMode);
  const scanlines = createPngScanlines(width, height, readPixel || createRawPixelReader(data, options), outputTransfer, bitDepth, options.signal);
  const reader = scanlines.pipeThrough(new CompressionStream('deflate')).getReader();
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      // Blob parts can be reused by the final Blob without a second copy of the complete file.
      parts.push(new Blob([pngChunk('IDAT', next.value)]));
    }
  } finally {
    reader.releaseLock();
  }
  parts.push(pngChunk('IEND'));
  return new Blob(parts, { type: 'image/png' });
}

/** Byte-array adapter for callers that need a contiguous buffer. */
export async function encodePNG(width, height, floatData, options = {}) {
  const blob = await encodePngBlob(width, height, floatData, options || {});
  return new Uint8Array(await blob.arrayBuffer());
}
