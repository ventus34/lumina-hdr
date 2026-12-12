import { throwIfAborted } from '../services/operations.js';
import { assertImageBufferBudget } from '../services/image-buffer-budget.js';
import { ABSOLUTE_LIGHT, RELATIVE_LIGHT, SCRGB_WHITE_NITS } from '../color/luminance.js';
import { createPrimariesTransform, decodeHlgRgb, DEFAULT_HLG_PEAK_NITS, DEFAULT_HLG_SYSTEM_GAMMA, pqToNits, srgbToLinear } from '../color/pipeline.js';
import { PNG_HLG_GAMMA_KEY, PNG_HLG_PEAK_KEY, PNG_LINEAR_SCALE_KEY, readPngChunks } from './png-format.js';

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const CICP_PRIMARIES = { 1: 'rec709', 9: 'rec2020', 12: 'displayP3' };
const COLOR_TRANSFERS = { 8: 'linear', 13: 'srgb', 16: 'pq', 18: 'hlg' };
const TEXT_KEYS = [PNG_LINEAR_SCALE_KEY, PNG_HLG_PEAK_KEY, PNG_HLG_GAMMA_KEY];
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];
const LATIN1 = new TextDecoder('latin1');

export function inspectPng(bytes, { maxBytes, signal } = {}) {
  let header;
  let cicp;
  let palette;
  let transparency;
  let foundData = false;
  let animated = false;
  let unknownCriticalChunk;
  const values = new Map();
  let significantBits;
  for (const chunk of readPngChunks(bytes)) {
    throwIfAborted(signal);
    if (!header && chunk.type !== 'IHDR') throw new Error('PNG must start with an IHDR chunk.');
    if (chunk.type === 'IHDR') {
      if (header || chunk.data.length !== 13) throw new Error('Invalid PNG IHDR chunk.');
      chunk.verify();
      const view = new DataView(chunk.data.buffer, chunk.data.byteOffset, 13);
      const width = view.getUint32(0), height = view.getUint32(4);
      const { pixels } = assertImageBufferBudget(width, height, { maxBytes });
      const [bitDepth, colorType, compression, filter, interlace] = chunk.data.subarray(8);
      const channels = CHANNELS[colorType];
      const depths = colorType === 0 ? [1, 2, 4, 8, 16] : colorType === 3 ? [1, 2, 4, 8] : [8, 16];
      if (!channels || !depths.includes(bitDepth) || compression !== 0 || filter !== 0 || interlace > 1) {
        throw new Error('Unsupported or invalid PNG pixel layout.');
      }
      header = { width, height, pixels, bitDepth, colorType, channels, interlace };
    } else if (chunk.type === 'cICP') {
      if (cicp || palette || foundData || chunk.data.length !== 4) throw new Error('Invalid PNG cICP chunk.');
      chunk.verify();
      cicp = chunk.data;
    } else if (chunk.type === 'PLTE') {
      if (palette || foundData || chunk.data.length === 0 || chunk.data.length > 768 || chunk.data.length % 3) {
        throw new Error('Invalid PNG palette.');
      }
      chunk.verify();
      palette = chunk.data;
    } else if (chunk.type === 'tRNS') {
      chunk.verify();
      transparency = chunk.data;
    } else if (chunk.type === 'sBIT') {
      chunk.verify();
      significantBits = chunk.data;
    } else if (chunk.type === 'acTL') {
      animated = true;
    } else if (chunk.type === 'tEXt' && chunk.data.length <= 160) {
      const separator = chunk.data.indexOf(0);
      if (separator <= 0) continue;
      const key = LATIN1.decode(chunk.data.subarray(0, separator));
      if (!TEXT_KEYS.includes(key)) continue;
      chunk.verify();
      const value = Number(LATIN1.decode(chunk.data.subarray(separator + 1)));
      if (values.has(key) || !Number.isFinite(value) || value <= 0 || value > 10000 ||
          (key === PNG_HLG_GAMMA_KEY && (value < 0.1 || value > 5))) {
        throw new Error(`Invalid or duplicated PNG ${key} metadata.`);
      }
      values.set(key, value);
    } else if (chunk.type === 'IDAT') {
      foundData = true;
    } else if (chunk.type !== 'IEND' && /^[A-Z]/.test(chunk.type)) {
      unknownCriticalChunk = chunk.type;
    }
  }
  if (!foundData) throw new Error('PNG has no image data.');
  const [primariesCode, transferCode, matrix, range] = cicp || [];
  const primaries = CICP_PRIMARIES[primariesCode];
  const transfer = COLOR_TRANSFERS[transferCode];
  const scale = values.get(PNG_LINEAR_SCALE_KEY);
  const hdr = transfer === 'pq' || transfer === 'hlg' || (transfer === 'linear' && scale !== undefined);
  const supported = Boolean(primaries && transfer && matrix === 0 && (range === 0 || range === 1) &&
    (transfer !== 'hlg' || primaries === 'rec2020') && !unknownCriticalChunk);
  const warnings = [];
  if (transfer === 'hlg' && !values.has(PNG_HLG_PEAK_KEY)) {
    warnings.push(`HLG uses a ${DEFAULT_HLG_PEAK_NITS}-nit reference display with gamma ${DEFAULT_HLG_SYSTEM_GAMMA}.`);
  }
  if (animated) warnings.push('Only the PNG default image is shown.');
  const storageDepth = header.colorType === 3 ? 8 : header.bitDepth;
  const bitDepth = significantBits?.length && significantBits.every((value) => value > 0 && value <= storageDepth)
    ? Math.max(...significantBits) : storageDepth;
  return { ...header, palette, transparency, primaries, transfer, range, hdr, supported, bitDepth, storageDepth,
    sampleDepth: header.bitDepth, warnings, scale, hlgPeak: values.get(PNG_HLG_PEAK_KEY), hlgGamma: values.get(PNG_HLG_GAMMA_KEY) };
}

function paeth(left, above, upperLeft) {
  const estimate = left + above - upperLeft;
  const a = Math.abs(estimate - left), b = Math.abs(estimate - above), c = Math.abs(estimate - upperLeft);
  if (a <= b && a <= c) return left;
  return b <= c ? above : upperLeft;
}

function unfilter(row, previous, stride) {
  const format = row[0];
  if (format > 4) throw new Error('Unknown PNG scanline filter.');
  if (format === 0) return;
  for (let i = 1; i < row.length; i++) {
    const left = i > stride ? row[i - stride] : 0;
    const above = previous[i];
    const upperLeft = i > stride ? previous[i - stride] : 0;
    if (format === 1) row[i] += left;
    else if (format === 2) row[i] += above;
    else if (format === 3) row[i] += (left + above) >>> 1;
    else row[i] += paeth(left, above, upperLeft);
  }
}

function readSample(row, index, depth) {
  if (depth === 16) return (row[index * 2 + 1] << 8) | row[index * 2 + 2];
  if (depth === 8) return row[index + 1];
  const bit = index * depth;
  return (row[1 + (bit >>> 3)] >>> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
}

function createRowDecoder(info, output) {
  const { width, colorType, channels, palette, transparency, transfer, sampleDepth, storageDepth } = info;
  const fromPalette = colorType === 3;
  const hasAlpha = colorType === 4 || colorType === 6;
  const gray = colorType === 0 || colorType === 4;
  if (fromPalette && (!palette || palette.length / 3 > (1 << sampleDepth))) throw new Error('PNG has an invalid or missing palette.');
  const transparencyLength = gray ? 2 : 6;
  if (transparency && (hasAlpha || (fromPalette ? transparency.length > palette.length / 3 : transparency.length !== transparencyLength))) {
    throw new Error('Invalid PNG transparency chunk.');
  }
  const key = transparency && !fromPalette
    ? Array.from({ length: gray ? 1 : 3 }, (_, i) => (transparency[2 * i] << 8) | transparency[2 * i + 1])
    : null;
  const max = (1 << storageDepth) - 1;
  const narrowScale = 2 ** (storageDepth - 8);
  const normalize = info.range === 0
    ? (value) => (value / narrowScale - 16) / 219
    : (value) => value / max;
  const transform = createPrimariesTransform(info.primaries, 'rec709');
  const linearScale = (info.scale ?? SCRGB_WHITE_NITS) / SCRGB_WHITE_NITS;
  const signedPQ = (value) => Math.sign(value) * pqToNits(Math.abs(value)) / SCRGB_WHITE_NITS;
  const channel = transfer === 'pq' ? signedPQ : transfer === 'srgb' ? srgbToLinear : (value) => value * linearScale;
  const hlg = { peakNits: info.hlgPeak, gamma: info.hlgGamma };
  return (row, y, xStart, xStep, count) => {
    for (let i = 0; i < count; i++) {
      const position = i * channels;
      const first = readSample(row, position, sampleDepth);
      const x = xStart + i * xStep;
      let rgb;
      let alpha = 1;
      if (fromPalette) {
        const offset = first * 3;
        if (offset >= palette.length) throw new Error('PNG palette index exceeds the palette.');
        rgb = [palette[offset], palette[offset + 1], palette[offset + 2]];
        alpha = (transparency?.[first] ?? 255) / 255;
      } else {
        const g = gray ? first : readSample(row, position + 1, sampleDepth);
        const b = gray ? first : readSample(row, position + 2, sampleDepth);
        rgb = [first, g, b];
        if (hasAlpha) alpha = readSample(row, position + channels - 1, sampleDepth) / max;
        else if (key && first === key[0] && (gray || (g === key[1] && b === key[2]))) alpha = 0;
      }
      const encoded = rgb.map(normalize);
      const linear = transfer === 'hlg' ? decodeHlgRgb(encoded, hlg) : encoded.map(channel);
      const converted = transform(linear);
      const dst = (y * width + x) * 4;
      output[dst] = converted[0];
      output[dst + 1] = converted[1];
      output[dst + 2] = converted[2];
      output[dst + 3] = alpha;
    }
  };
}

function pngCompressedStream(bytes) {
  const chunks = readPngChunks(bytes);
  const maxInputChunk = 16 * 1024;
  let payload = new Uint8Array();
  let offset = 0;
  let endedData = false;
  let startedData = false;
  return new ReadableStream({
    pull(controller) {
      while (offset === payload.length) {
        const next = chunks.next();
        if (next.done) {
          controller.close();
          return;
        }
        const chunk = next.value;
        if (chunk.type === 'IDAT') {
          if (endedData) throw new Error('PNG IDAT chunks must be consecutive.');
          startedData = true;
          chunk.verify();
          payload = chunk.data;
          offset = 0;
        } else if (startedData) endedData = true;
      }
      const end = Math.min(payload.length, offset + maxInputChunk);
      controller.enqueue(payload.subarray(offset, end));
      offset = end;
    },
    cancel() {
      chunks.return();
    }
  });
}

/** Read the encoded samples directly so a Canvas display conversion cannot discard HDR. */
export async function decodeColorPng(bytes, info, { signal } = {}) {
  if (!info.supported) throw new Error('PNG uses an unsupported cICP color space.');
  const output = new Float32Array(info.pixels * 4);
  const stride = Math.max(1, Math.ceil(info.channels * info.sampleDepth / 8));
  const readRow = createRowDecoder(info, output);
  const reader = pngCompressedStream(bytes).pipeThrough(new DecompressionStream('deflate')).getReader();
  let data;
  let offset = 0;
  let finished = false;
  try {
    for (const [x, y, dx, dy] of info.interlace ? ADAM7 : [[0, 0, 1, 1]]) {
      if (x >= info.width || y >= info.height) continue;
      const samples = Math.ceil((info.width - x) / dx);
      const rowSize = 1 + Math.ceil(samples * info.channels * info.sampleDepth / 8);
      let row = new Uint8Array(rowSize);
      let previous = new Uint8Array(rowSize);
      for (let line = y; line < info.height; line += dy) {
        throwIfAborted(signal);
        let pos = 0;
        while (pos < rowSize) {
          if (!data || offset === data.length) {
            const result = await reader.read();
            if (result.done) throw new Error('PNG data ended before the last scanline.');
            data = result.value;
            offset = 0;
          }
          const size = Math.min(rowSize - pos, data.length - offset);
          row.set(data.subarray(offset, offset + size), pos);
          pos += size;
          offset += size;
        }
        unfilter(row, previous, stride);
        readRow(row, line, x, dx, samples);
        [row, previous] = [previous, row];
      }
    }
    if (data && offset !== data.length) throw new Error('PNG contains excess scanline data.');
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      if (next.value.length) throw new Error('PNG contains excess scanline data.');
    }
    finished = true;
  } finally {
    if (!finished) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return {
    width: info.width, height: info.height, data: output, alpha: info.transparency || [4, 6].includes(info.colorType) ? 'straight' : 'opaque',
    sourceHDR: info.hdr, decodedHDR: info.hdr, luminanceUnit: info.hdr ? ABSOLUTE_LIGHT : RELATIVE_LIGHT,
    bitDepth: info.bitDepth, sourceColor: { primaries: info.primaries, transfer: info.transfer },
    warnings: info.warnings
  };
}
