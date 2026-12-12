export const PNG_SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
export const PNG_LINEAR_SCALE_KEY = 'LuminaLinearScaleNits';
export const PNG_HLG_PEAK_KEY = 'LuminaHlgPeakNits';
export const PNG_HLG_GAMMA_KEY = 'LuminaHlgSystemGamma';

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc;
});
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('latin1');

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

export function pngChunk(type, bytes = new Uint8Array()) {
  const chunk = new Uint8Array(bytes.length + 12);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, bytes.length);
  chunk.set(textEncoder.encode(type), 4);
  chunk.set(bytes, 8);
  view.setUint32(chunk.length - 4, crc32(chunk.subarray(4, -4)));
  return chunk;
}

export function pngTextChunk(key, value) {
  return pngChunk('tEXt', textEncoder.encode(`${key}\0${value}`));
}

export function isPng(bytes) {
  return PNG_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

export function* readPngChunks(bytes) {
  if (!isPng(bytes)) throw new Error('Invalid PNG signature.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = PNG_SIGNATURE.length;
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset);
    const end = offset + length + 8;
    if (length > 0x7fffffff || end + 4 > bytes.length) throw new Error('Truncated PNG chunk.');
    const type = textDecoder.decode(bytes.subarray(offset + 4, offset + 8));
    yield {
      type,
      data: bytes.subarray(offset + 8, end),
      verify() {
        if (crc32(bytes.subarray(offset + 4, end)) !== view.getUint32(end)) throw new Error(`Invalid PNG ${type} checksum.`);
      }
    };
    if (type === 'IEND') return;
    offset = end + 4;
  }
  throw new Error('PNG is missing the IEND chunk.');
}
