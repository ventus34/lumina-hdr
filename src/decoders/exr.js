import { throwIfAborted } from '../services/operations.js';
import parseExr from 'parse-exr';
import { unzlibSync } from 'fflate';
import { assertImageBufferBudget } from '../services/image-buffer-budget.js';
import { decodeHalf } from './half-float.js';

const EXR_MAGIC = 0x01312f76;
const MAX_FLOAT32 = 3.4028234663852886e38;
const SCANLINE_ROWS = new Map([[0, 1], [1, 1], [2, 1], [3, 16], [5, 16]]);


function readCString(bytes, offset, end, label) {
  const start = offset;
  while (offset < end && bytes[offset] !== 0) offset++;
  if (offset >= end) throw new Error(`Truncated EXR ${label}.`);
  return { value: new TextDecoder().decode(bytes.subarray(start, offset)), next: offset + 1 };
}

function parseChannels(bytes, start, end) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const channels = [];
  let offset = start;
  let terminated = false;
  while (offset < end) {
    if (bytes[offset] === 0) {
      offset++;
      terminated = true;
      break;
    }
    const name = readCString(bytes, offset, end, 'channel name');
    offset = name.next;
    if (offset + 16 > end) throw new Error('Truncated EXR channel list entry.');
    const pixelType = view.getInt32(offset, true);
    const xSampling = view.getInt32(offset + 8, true);
    const ySampling = view.getInt32(offset + 12, true);
    if (![0, 1, 2].includes(pixelType)) throw new Error(`Unsupported EXR pixel type ${pixelType} for channel ${name.value}.`);
    if (xSampling !== 1 || ySampling !== 1) throw new Error(`Subsampled EXR channel ${name.value} is not supported.`);
    channels.push({ name: name.value, pixelType, headerOffset: offset, bytes: pixelType === 1 ? 2 : 4 });
    offset += 16;
  }
  if (!terminated || offset !== end) throw new Error('Invalid EXR channel list terminator.');
  const names = new Set();
  for (const channel of channels) {
    if (names.has(channel.name)) throw new Error(`Duplicate EXR channel ${channel.name}.`);
    names.add(channel.name);
  }
  return channels;
}

function preflightExr(buffer, maxBytes) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength < 16) throw new Error('EXR file is too short.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== EXR_MAGIC) throw new Error('Invalid OpenEXR magic number.');
  const flags = view.getUint8(5);
  if (flags & ~6) throw new Error('Deep and multipart OpenEXR files are not supported.');

  const header = {};
  const attributes = new Set();
  let offset = 8;
  while (offset < bytes.length) {
    if (bytes[offset] === 0) {
      offset++;
      break;
    }
    const name = readCString(bytes, offset, bytes.length, 'attribute name');
    offset = name.next;
    const type = readCString(bytes, offset, bytes.length, 'attribute type');
    offset = type.next;
    if (offset + 4 > bytes.length) throw new Error('Truncated EXR attribute size.');
    const size = view.getUint32(offset, true);
    offset += 4;
    if (offset + size > bytes.length) throw new Error(`EXR attribute ${name.value} exceeds the file length.`);
    if (attributes.has(name.value)) throw new Error(`Duplicate EXR attribute ${name.value}.`);
    attributes.add(name.value);

    if (name.value === 'dataWindow') {
      if (type.value !== 'box2i' || size !== 16) throw new Error('EXR dataWindow must be a 16-byte box2i.');
      header.dataWindow = {
        xMin: view.getInt32(offset, true),
        yMin: view.getInt32(offset + 4, true),
        xMax: view.getInt32(offset + 8, true),
        yMax: view.getInt32(offset + 12, true),
      };
    } else if (name.value === 'compression' || name.value === 'lineOrder') {
      if (type.value !== name.value || size !== 1) throw new Error(`Invalid EXR ${name.value} attribute.`);
      header[name.value] = bytes[offset];
      if (name.value === 'lineOrder') header.lineOrderOffset = offset;
    } else if (name.value === 'channels') {
      if (type.value !== 'chlist') throw new Error('EXR channels attribute must use chlist type.');
      header.channels = parseChannels(bytes, offset, offset + size);
    } else if (name.value === 'chromaticities') {
      if (type.value !== 'chromaticities' || size !== 32) throw new Error('EXR chromaticities attribute must contain eight floats.');
      header.chromaticities = {
        redX: view.getFloat32(offset, true), redY: view.getFloat32(offset + 4, true),
        greenX: view.getFloat32(offset + 8, true), greenY: view.getFloat32(offset + 12, true),
        blueX: view.getFloat32(offset + 16, true), blueY: view.getFloat32(offset + 20, true),
        whiteX: view.getFloat32(offset + 24, true), whiteY: view.getFloat32(offset + 28, true),
      };
    }
    offset += size;
  }
  if (offset > bytes.length || offset === bytes.length) throw new Error('EXR header has no image data.');
  if (!header.dataWindow) throw new Error('EXR header is missing dataWindow.');
  if (!header.channels?.length) throw new Error('EXR header is missing channels.');
  if (header.compression === undefined) throw new Error('EXR header is missing compression.');

  const width = header.dataWindow.xMax - header.dataWindow.xMin + 1;
  const height = header.dataWindow.yMax - header.dataWindow.yMin + 1;
  const { pixels } = assertImageBufferBudget(width, height, { maxBytes });
  const names = new Set(header.channels.map((channel) => channel.name));
  const hasRgb = ['R', 'G', 'B'].every((name) => names.has(name));
  if (!hasRgb && !names.has('Y')) throw new Error('EXR must contain R/G/B or Y.');
  const hasAlpha = names.has('A');
  const primaryChannels = hasRgb ? ['R', 'G', 'B'] : ['Y'];
  if (hasAlpha) primaryChannels.push('A');
  const types = new Set(header.channels.filter((channel) => primaryChannels.includes(channel.name)).map((channel) => channel.pixelType));
  if (types.has(0)) throw new Error('EXR color and alpha channels must use half or full float samples.');
  const bitDepth = types.has(2) ? 32 : 16;
  return { bytes, view, width, height, pixels, header, hasRgb, hasAlpha, bitDepth, primaryChannels, types,
    tiled: Boolean(flags & 2), offsetsStart: offset };
}

function decodeRle(bytes, expected) {
  const result = new Uint8Array(expected);
  let input = 0, output = 0;
  while (input < bytes.length) {
    const length = (bytes[input++] << 24) >> 24;
    const count = length < 0 ? -length : length + 1;
    const stored = length < 0 ? count : 1;
    if (input + stored > bytes.length || output + count > expected) throw new Error('Invalid EXR RLE scanline length.');
    if (length < 0) result.set(bytes.subarray(input, input + count), output);
    else result.fill(bytes[input], output, output + count);
    input += stored;
    output += count;
  }
  if (output !== expected) throw new Error('Incomplete EXR RLE scanline.');
  return result;
}

function inflateBlock(bytes, expected) {
  const data = unzlibSync(bytes, { out: new Uint8Array(expected + 1) });
  if (data.length !== expected) throw new Error('Invalid EXR ZIP block length.');
  return data;
}

function decodePxr24(bytes, width, rows, channels, expected) {
  const packedSize = channels.reduce((size, channel) => size + (channel.pixelType === 2 ? 3 : channel.bytes), 0);
  const packed = inflateBlock(bytes, width * rows * packedSize);
  const result = new Uint8Array(expected);
  const view = new DataView(result.buffer);
  let from = 0, to = 0;
  for (let y = 0; y < rows; y++) {
    for (const { pixelType, bytes: sampleBytes } of channels) {
      const planes = pixelType === 2 ? 3 : sampleBytes;
      let value = 0;
      for (let x = 0; x < width; x++) {
        let diff = 0;
        for (let plane = 0; plane < planes; plane++) diff = (diff << 8) | packed[from + plane * width + x];
        value = (value + (pixelType === 2 ? diff << 8 : diff)) | 0;
        if (sampleBytes === 2) view.setUint16(to, value, true);
        else view.setUint32(to, value, true);
        to += sampleBytes;
      }
      from += planes * width;
    }
  }
  return result;
}

function readScanlineBlock(bytes, compression, width, rows, channels, expected) {
  if (bytes.length === expected) return bytes;
  if (compression === 0 || bytes.length > expected) throw new Error('Invalid EXR scanline block size.');
  if (compression === 5) return decodePxr24(bytes, width, rows, channels, expected);
  const predicted = compression === 1 ? decodeRle(bytes, expected) : inflateBlock(bytes, expected);
  for (let i = 1; i < predicted.length; i++) predicted[i] += predicted[i - 1] - 128;
  const output = new Uint8Array(expected);
  const odd = Math.ceil(expected / 2);
  for (let i = 0; i < expected; i++) output[i] = predicted[(i >>> 1) + ((i & 1) ? odd : 0)];
  return output;
}

function* scanlineBlocks(info, rowsPerBlock) {
  const { view, offsetsStart, height, header } = info;
  const count = Math.ceil(height / rowsPerBlock);
  const firstChunk = offsetsStart + count * 8;
  if (firstChunk > view.byteLength) throw new Error('Truncated EXR scanline offset table.');
  for (let index = 0; index < count; index++) {
    const y = index * rowsPerBlock;
    const rows = Math.min(rowsPerBlock, height - y);
    const offset = Number(view.getBigUint64(offsetsStart + index * 8, true));
    if (offset < firstChunk || offset + 8 > view.byteLength || view.getInt32(offset, true) !== y + header.dataWindow.yMin) {
      throw new Error('Invalid EXR scanline offset.');
    }
    const end = offset + 8 + view.getUint32(offset + 4, true);
    if (end > view.byteLength) throw new Error('Truncated EXR scanline block.');
    yield { y, rows, offset, end };
  }
}

function decodeScanlineExr(info, rowsPerBlock, signal) {
  const { width, header, pixels, bytes, hasAlpha, primaryChannels } = info;
  const rgba = new Float32Array(pixels * 4);
  if (!hasAlpha) for (let i = 3; i < rgba.length; i += 4) rgba[i] = 1;
  const channels = [];
  let lineBytes = 0;
  for (const channel of header.channels) {
    if (primaryChannels.includes(channel.name)) channels.push({ ...channel, offset: lineBytes });
    lineBytes += width * channel.bytes;
  }
  for (const { y, rows, offset, end } of scanlineBlocks(info, rowsPerBlock)) {
    throwIfAborted(signal);
    const data = readScanlineBlock(bytes.subarray(offset + 8, end), header.compression, width, rows, header.channels, rows * lineBytes);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (const channel of channels) {
      const read = channel.bytes === 2 ? (i) => decodeHalf(view.getUint16(i, true)) : (i) => view.getFloat32(i, true);
      const target = 'RGBA'.indexOf(channel.name);
      for (let row = 0; row < rows; row++) {
        let from = row * lineBytes + channel.offset;
        let to = (y + row) * width * 4;
        for (let x = 0; x < width; x++, from += channel.bytes, to += 4) {
          const value = read(from);
          if (target >= 0) rgba[to + target] = value;
          else rgba[to] = rgba[to + 1] = rgba[to + 2] = value;
        }
      }
    }
  }
  return rgba;
}

function multiply3(a, b) {
  const out = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      for (let k = 0; k < 3; k++) out[r * 3 + c] += a[r * 3 + k] * b[k * 3 + c];
    }
  }
  return out;
}

function invert3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = c * h - b * i;
  const C = b * f - c * e;
  const D = f * g - d * i;
  const E = a * i - c * g;
  const F = c * d - a * f;
  const G = d * h - e * g;
  const H = b * g - a * h;
  const I = a * e - b * d;
  const determinant = a * A + b * D + c * G;
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) throw new Error('EXR chromaticities do not define a usable color space.');
  const inv = 1 / determinant;
  return [A * inv, B * inv, C * inv, D * inv, E * inv, F * inv, G * inv, H * inv, I * inv];
}

function rgbToXyz(chroma) {
  const xy = [chroma.redX, chroma.redY, chroma.greenX, chroma.greenY, chroma.blueX, chroma.blueY, chroma.whiteX, chroma.whiteY];
  if (!xy.every(Number.isFinite)) throw new Error('EXR chromaticities contain non-finite values.');
  for (let i = 0; i < xy.length; i += 2) {
    if (xy[i] < 0 || xy[i + 1] <= 0 || xy[i] > 1 || xy[i + 1] > 1 || xy[i] + xy[i + 1] > 1.0001) {
      throw new Error('EXR chromaticities contain a coordinate outside the visible chromaticity diagram.');
    }
  }
  const p = [
    chroma.redX / chroma.redY, chroma.greenX / chroma.greenY, chroma.blueX / chroma.blueY,
    1, 1, 1,
    (1 - chroma.redX - chroma.redY) / chroma.redY,
    (1 - chroma.greenX - chroma.greenY) / chroma.greenY,
    (1 - chroma.blueX - chroma.blueY) / chroma.blueY,
  ];
  if ([chroma.redY, chroma.greenY, chroma.blueY, chroma.whiteY].some((v) => v <= 0)) throw new Error('EXR chromaticities contain an invalid y coordinate.');
  const white = [chroma.whiteX / chroma.whiteY, 1, (1 - chroma.whiteX - chroma.whiteY) / chroma.whiteY];
  const scale = multiplyVector(invert3(p), white);
  const m = [p[0] * scale[0], p[1] * scale[1], p[2] * scale[2], p[3] * scale[0], p[4] * scale[1], p[5] * scale[2], p[6] * scale[0], p[7] * scale[1], p[8] * scale[2]];
  if (!m.every(Number.isFinite)) throw new Error('EXR chromaticities produce an invalid color matrix.');
  return m;
}

function multiplyVector(m, v) {
  return [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
}

function makeRec709Matrix(chroma) {
  const source = rgbToXyz(chroma);
  const d65Source = multiplyVector(source, [1, 1, 1]);
  // Bradford chromatic adaptation from the file white to D65.
  const bradford = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];
  const invBradford = invert3(bradford);
  const sourceLms = multiplyVector(bradford, d65Source);
  const d65 = [0.9504559271, 1, 1.0890577508];
  const d65Lms = multiplyVector(bradford, d65);
  const adapt = multiply3(invBradford, multiply3([
    d65Lms[0] / sourceLms[0], 0, 0,
    0, d65Lms[1] / sourceLms[1], 0,
    0, 0, d65Lms[2] / sourceLms[2],
  ], bradford));
  const rec709ToXyz = [0.4123907993, 0.3575843394, 0.1804807884, 0.2126390059, 0.7151686788, 0.0721923154, 0.0193308187, 0.1191947798, 0.9505321522];
  return multiply3(invert3(rec709ToXyz), multiply3(adapt, source));
}

const REC709_CHROMATICITIES = {
  redX: 0.64, redY: 0.33,
  greenX: 0.30, greenY: 0.60,
  blueX: 0.15, blueY: 0.06,
  whiteX: 0.3127, whiteY: 0.329,
};

function hasStandardRec709Chromaticities(chroma) {
  if (!chroma) return true;
  return Object.keys(REC709_CHROMATICITIES).every((key) => Math.abs(chroma[key] - REC709_CHROMATICITIES[key]) < 0.0001);
}

// parse-exr returns texture rows from bottom to top. Canonical images start at the top.
function flipRows(data, rowLength, height, signal) {
  if (height < 2) return;
  const row = new Float32Array(rowLength);
  for (let y = 0; y < Math.floor(height / 2); y++) {
    throwIfAborted(signal);
    const top = y * rowLength;
    const bottom = (height - 1 - y) * rowLength;
    row.set(data.subarray(top, top + rowLength));
    data.copyWithin(top, bottom, bottom + rowLength);
    data.set(row, bottom);
  }
}

function decodeWithParseExr(info, signal) {
  const { bytes, width, height, pixels, hasRgb, hasAlpha, header, types, tiled } = info;
  const type = [...types][0];
  const uintChannels = header.channels.filter((channel) => channel.pixelType === 0);
  // PIZ treats FLOAT and UINT as two 16-bit words. Its backend assumes equal
  // widths for all channels, so a 32-bit auxiliary UINT can share the FLOAT layout.
  const adaptUint = header.compression === 4 && type === 2;
  if (types.size !== 1 || (!hasRgb && hasAlpha) || (hasRgb && header.channels.some(({ name }) => name === 'Y')) ||
      header.channels.some((channel) => channel.pixelType !== type && !(adaptUint && channel.pixelType === 0))) {
    throw new Error('This OpenEXR compression requires uniform channel widths. Use ZIP for files with mixed channel types.');
  }
  const exactBuffer = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer : bytes.slice().buffer;
  let input = exactBuffer;
  const rows = new Map([[4, 32], [8, 32], [9, 256]]).get(header.compression);
  if (!tiled && rows) {
    // parse-exr reads chunks sequentially. Feed it the canonical order from the offset table.
    const blocks = [...scanlineBlocks(info, rows)];
    const first = info.offsetsStart + blocks.length * 8;
    let dest = first;
    let needsReorder = false;
    for (const { offset, end } of blocks) {
      needsReorder ||= offset !== dest;
      dest += end - offset;
    }
    if (needsReorder || header.lineOrder === 1) {
      const reordered = new Uint8Array(dest);
      reordered.set(bytes.subarray(0, first));
      if (header.lineOrderOffset !== undefined) reordered[header.lineOrderOffset] = 0;
      const view = new DataView(reordered.buffer);
      dest = first;
      for (let i = 0; i < blocks.length; i++) {
        const { offset, end } = blocks[i];
        view.setBigUint64(info.offsetsStart + i * 8, BigInt(dest), true);
        reordered.set(bytes.subarray(offset, end), dest);
        dest += end - offset;
      }
      input = reordered.buffer;
    }
  }
  if (uintChannels.length) {
    if (input === bytes.buffer) input = input.slice(0);
    const view = new DataView(input);
    for (const { headerOffset } of uintChannels) view.setInt32(headerOffset, 2, true);
  }
  let parsed;
  try {
    parsed = parseExr(input, 1015);
  } catch (error) {
    throw new Error(`OpenEXR decode failed: ${error?.message || error}`, { cause: error });
  }
  if (parsed.width !== width || parsed.height !== height) throw new Error('EXR parser dimensions do not match dataWindow.');
  if (parsed.format !== (hasRgb ? 1023 : 1028) || !(parsed.data instanceof Float32Array) ||
      parsed.data.length !== pixels * (hasRgb ? 4 : 1)) {
    throw new Error('EXR decoder returned an inconsistent channel buffer.');
  }
  flipRows(parsed.data, width * (hasRgb ? 4 : 1), height, signal);
  if (hasRgb) return parsed.data;
  const rgba = new Float32Array(pixels * 4);
  for (let i = 0; i < pixels; i++) {
    rgba[4 * i] = rgba[4 * i + 1] = rgba[4 * i + 2] = parsed.data[i];
    rgba[4 * i + 3] = 1;
  }
  return rgba;
}

/** Decode OpenEXR into linear Rec.709 Float32 RGBA. */
export function decodeEXR(buffer, { signal, maxBytes } = {}) {
  throwIfAborted(signal);
  const info = preflightExr(buffer, maxBytes);
  const { pixels, width, height, header, hasAlpha, hasRgb, bitDepth } = info;
  const rowsPerBlock = !info.tiled && SCANLINE_ROWS.get(header.compression);
  const rgba = rowsPerBlock ? decodeScanlineExr(info, rowsPerBlock, signal) : decodeWithParseExr(info, signal);
  const chroma = header.chromaticities;
  const matrix = hasRgb && chroma && !hasStandardRec709Chromaticities(chroma) ? makeRec709Matrix(chroma) : null;
  let hasZeroAlphaEmission = false;
  for (let i = 0; i < pixels; i++) {
    if ((i & 0x3ffff) === 0) throwIfAborted(signal);
    const src = i * 4;
    const r = rgba[src], g = rgba[src + 1], b = rgba[src + 2];
    const alpha = hasAlpha ? rgba[src + 3] : 1;
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(alpha)) {
      throw new Error(`EXR pixel ${i} contains NaN or Infinity.`);
    }
    if (alpha < 0 || alpha > 1) throw new Error(`EXR pixel ${i} has alpha outside [0, 1].`);
    hasZeroAlphaEmission ||= alpha === 0 && (r !== 0 || g !== 0 || b !== 0);
    if (!matrix && (alpha === 0 || alpha === 1)) continue;
    const divisor = alpha > 0 ? alpha : 1;
    const straight = [r / divisor, g / divisor, b / divisor];
    const converted = matrix ? multiplyVector(matrix, straight) : straight;
    if (!converted.every((value) => Number.isFinite(value) && Math.abs(value) <= MAX_FLOAT32)) {
      throw new Error(`EXR pixel ${i} overflows Float32 during color or alpha conversion.`);
    }
    rgba.set(converted, src);
  }
  const warnings = !chroma ? ['EXR has no chromaticities attribute. Using linear Rec.709 primaries.']
    : matrix ? ['EXR chromaticities were converted to linear Rec.709.'] : [];
  if (hasZeroAlphaEmission) warnings.push('Use Flatten to include EXR color at zero alpha when compositing onto a background.');
  return {
    width, height, data: rgba, colorSpace: 'linear-rec709', sourceHDR: true, decodedHDR: true, isHDR: true,
    alpha: hasAlpha ? 'straight' : 'opaque', hasZeroAlphaEmission, luminanceUnit: 'relative',
    bitDepth, sampleType: 'float', sourceColor: { chromaticities: chroma, transfer: 'linear' }, warnings
  };
}
