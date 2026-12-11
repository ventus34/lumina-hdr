import jpegxr from 'jpegxr';
import { assertImageBufferBudget } from '../services/image-buffer-budget.js';

let codecPromise = null;

function getCodec() {
  if (!codecPromise) {
    const factory = typeof jpegxr === 'function' ? jpegxr : jpegxr?.default;
    if (typeof factory !== 'function') return Promise.reject(new Error('jpegxr library is not loaded correctly.'));
    codecPromise = Promise.resolve().then(() => factory()).catch((error) => {
      codecPromise = null;
      throw error;
    });
  }
  return codecPromise;
}

function abortError() {
  if (typeof DOMException === 'function') return new DOMException('The decode was aborted.', 'AbortError');
  const error = new Error('The decode was aborted.');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw signal.reason?.name === 'AbortError' ? signal.reason : abortError();
}

function srgbEotf(value, maxValue) {
  const x = value / maxValue;
  if (x <= 0.04045) return x / 12.92;
  return Math.pow((x + 0.055) / 1.055, 2.4);
}

function decodeHalf(value) {
  const sign = value & 0x8000 ? -1 : 1;
  const exponent = (value >> 10) & 0x1f;
  const fraction = value & 0x03ff;
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
  if (exponent === 0x1f) return fraction === 0 ? sign * Infinity : NaN;
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

function preflightJxr(bytes, maxBytes) {
  if (bytes.byteLength < 16) throw new Error('JPEG XR file is too short.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(0, true) !== 0x4949 || view.getUint8(2) !== 0xbc || view.getUint8(3) > 1) {
    throw new Error('Invalid JPEG XR container header.');
  }

  const ifdOffset = view.getUint32(4, true);
  if (ifdOffset < 8 || ifdOffset + 2 > view.byteLength) throw new Error('Invalid JPEG XR directory offset.');
  const entriesStart = ifdOffset + 2;
  const entriesEnd = entriesStart + view.getUint16(ifdOffset, true) * 12;
  if (entriesEnd > view.byteLength) throw new Error('Truncated JPEG XR directory.');

  let imageOffset = 0;
  let hasEmbeddedProfile = false;
  for (let entry = entriesStart; entry < entriesEnd; entry += 12) {
    const tag = view.getUint16(entry, true);
    if (tag === 0xbcc0) { // IMAGE_OFFSET
      if (view.getUint16(entry + 2, true) !== 4 || view.getUint32(entry + 4, true) !== 1) {
        throw new Error('Invalid JPEG XR image offset entry.');
      }
      imageOffset = view.getUint32(entry + 8, true);
    } else if (tag === 0x8773) { // ICC profile
      hasEmbeddedProfile ||= view.getUint32(entry + 4, true) > 0;
    }
  }

  // jxrlib sizes the decode from the WMPHOTO codestream, even when the directory declares dimensions.
  if (imageOffset < 8 || imageOffset + 16 > view.byteLength ||
      view.getUint32(imageOffset) !== 0x574d5048 || view.getUint32(imageOffset + 4) !== 0x4f544f00) {
    throw new Error('Invalid or truncated JPEG XR codestream header.');
  }
  const shortHeader = Boolean(view.getUint8(imageOffset + 10) & 0x80);
  if (!shortHeader && imageOffset + 20 > view.byteLength) throw new Error('Truncated JPEG XR codestream dimensions.');
  const width = (shortHeader ? view.getUint16(imageOffset + 12) : view.getUint32(imageOffset + 12)) + 1;
  const height = (shortHeader ? view.getUint16(imageOffset + 14) : view.getUint32(imageOffset + 16)) + 1;
  assertImageBufferBudget(width, height, { maxBytes });
  return hasEmbeddedProfile;
}

function isGrayFormat(colorFormat) {
  return ['Y', 'GRAY', 'GREY', 'L', 'LUMA', 'LUMINANCE'].includes(String(colorFormat || '').toUpperCase());
}

/** Decode JPEG XR to linear-light Rec.709 Float32 RGBA. */
export async function decodeJXR(buffer, { signal, maxBytes } = {}) {
  throwIfAborted(signal);
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const hasEmbeddedProfile = preflightJxr(bytes, maxBytes);
  const codec = await getCodec();
  throwIfAborted(signal);
  const image = codec.decode(bytes);
  // jpegxr 0.3.0 calls Copy with the default uAlphaMode=0. The pixel format
  // still advertises RGBA, but the alpha slots are unwritten WASM heap bytes.
  // Never interpret those bytes as decoded alpha (they change on codec reuse).
  return decodeJXRImage(image, { signal, maxBytes, hasEmbeddedProfile, alphaDecoded: false });
}

/** Convert a jpegxr library result after validating its declared layout. */
export function decodeJXRImage(image, { signal, maxBytes, hasEmbeddedProfile = false, alphaDecoded = true } = {}) {
  throwIfAborted(signal);
  if (!image || !image.pixelInfo || !(image.bytes instanceof Uint8Array)) throw new Error('JPEG XR decoder returned an invalid image.');

  const { width, height, pixelInfo } = image;
  const { pixels } = assertImageBufferBudget(width, height, { maxBytes });
  const { channels, hasAlpha, bitDepth, bgr } = pixelInfo;
  const colorFormat = String(pixelInfo.colorFormat || '').toUpperCase();
  const premultiplied = Boolean(pixelInfo.premultipliedAlpha ?? pixelInfo.premultipledAlpha);
  const readAlpha = hasAlpha && alphaDecoded;
  const gray = isGrayFormat(colorFormat);
  if (![1, 2, 3, 4].includes(channels)) throw new Error(`JPEG XR channel count ${channels} is unsupported.`);
  if (channels <= 2 && !gray) throw new Error(`JPEG XR single/dual-channel format ${colorFormat || '(unknown)'} is unsupported.`);
  if (channels >= 3 && !['RGB', 'BGR'].includes(colorFormat)) throw new Error(`JPEG XR color format ${colorFormat || '(unknown)'} is unsupported.`);
  if ((channels === 2 || channels === 4) !== Boolean(hasAlpha)) throw new Error('JPEG XR channel count conflicts with its alpha metadata.');
  if (hasAlpha && !alphaDecoded && premultiplied) {
    throw new Error('JPEG XR premultiplied color requires alpha decoding, which this JPEG XR backend does not provide.');
  }

  const depthInfo = {
    '8': { bytes: 1, max: 255, float: false },
    '16': { bytes: 2, max: 65535, float: false },
    '16Float': { bytes: 2, max: null, float: true },
    '32Float': { bytes: 4, max: null, float: true },
  }[bitDepth];
  if (!depthInfo) throw new Error(`JPEG XR bit depth ${bitDepth} is unsupported.`);
  const expectedLength = pixels * channels * depthInfo.bytes;
  if (!Number.isSafeInteger(expectedLength) || image.bytes.byteLength !== expectedLength) {
    throw new Error(`JPEG XR decoder returned ${image.bytes.byteLength} bytes; expected ${expectedLength}.`);
  }
  if (Number.isFinite(pixelInfo.bitsPerPixel) && pixelInfo.bitsPerPixel !== channels * depthInfo.bytes * 8) {
    throw new Error('JPEG XR bitsPerPixel conflicts with its channel and sample format.');
  }

  const view = new DataView(image.bytes.buffer, image.bytes.byteOffset, image.bytes.byteLength);
  const output = new Float32Array(pixels * 4);
  for (let i = 0; i < pixels; i++) {
    if ((i & 0x3ffff) === 0) throwIfAborted(signal);
    const source = i * channels;
    const target = i * 4;
    let r;
    let g;
    let b;
    let alpha = readAlpha ? 0 : 1;
    const read = (component) => {
      const offset = (source + component) * depthInfo.bytes;
      if (bitDepth === '32Float') return view.getFloat32(offset, true);
      if (bitDepth === '16Float') return decodeHalf(view.getUint16(offset, true));
      if (bitDepth === '16') return view.getUint16(offset, true);
      return image.bytes[source + component];
    };

    if (gray) {
      let grayValue = read(0);
      if (readAlpha) alpha = depthInfo.float ? read(1) : read(1) / depthInfo.max;
      if (premultiplied && alpha > 0) grayValue /= alpha;
      r = g = b = depthInfo.float ? grayValue : srgbEotf(grayValue, depthInfo.max);
    } else {
      let first = read(0);
      let second = read(1);
      let third = read(2);
      if (readAlpha) alpha = depthInfo.float ? read(3) : read(3) / depthInfo.max;
      if (premultiplied && alpha > 0) {
        first /= alpha;
        second /= alpha;
        third /= alpha;
      }
      if (bgr || colorFormat === 'BGR') [first, third] = [third, first];
      r = depthInfo.float ? first : srgbEotf(first, depthInfo.max);
      g = depthInfo.float ? second : srgbEotf(second, depthInfo.max);
      b = depthInfo.float ? third : srgbEotf(third, depthInfo.max);
    }

    if (![r, g, b, alpha].every(Number.isFinite)) throw new Error(`JPEG XR pixel ${i} contains NaN or Infinity.`);
    if (alpha < 0 || alpha > 1) throw new Error(`JPEG XR pixel ${i} has alpha outside [0, 1].`);
    if (premultiplied && alpha === 0) r = g = b = 0;
    output[target] = r;
    output[target + 1] = g;
    output[target + 2] = b;
    output[target + 3] = alpha;
  }

  const sourceHDR = depthInfo.float;
  const sourceColorAssumption = sourceHDR
    ? 'JPEG XR floating-point samples are interpreted as scRGB (1.0 = 80 nits).'
    : 'JPEG XR integer samples are interpreted with sRGB transfer and Rec.709 primaries.';
  const warnings = [];
  if (hasEmbeddedProfile) warnings.push(`Embedded JPEG XR ICC profiles are unsupported. ${sourceColorAssumption}`);
  if (hasAlpha && !alphaDecoded) warnings.push('This JPEG XR backend does not decode the alpha channel. The image is loaded as opaque with its RGB values preserved.');
  return {
    width,
    height,
    data: output,
    colorSpace: 'linear-rec709',
    sourceHDR,
    decodedHDR: sourceHDR,
    isHDR: sourceHDR,
    alpha: readAlpha ? 'straight' : 'opaque',
    sourceAlphaDecoded: !hasAlpha || alphaDecoded,
    luminanceUnit: sourceHDR ? 'scRGB-80-nit' : 'relative',
    sourceColorAssumption,
    warnings,
  };
}
