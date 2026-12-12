const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

function readJpegFrame(bytes, view) {
  let offset = 2;
  while (offset + 3 < bytes.length && bytes[offset] === 255) {
    while (bytes[offset] === 255) offset++;
    const marker = bytes[offset++];
    if (marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) break;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > bytes.length) break;
    if (SOF.has(marker) && length >= 8) {
      const height = view.getUint16(offset + 3);
      if (height === 0) break; // Legacy JPEG can specify height later with DNL.
      return { bitDepth: bytes[offset + 2], width: view.getUint16(offset + 5), height };
    }
    offset += length;
  }
  return null;
}

function readWebpFrame(bytes, view) {
  let offset = 12;
  const uint24 = (i) => bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16);
  while (offset + 8 <= bytes.length) {
    const tag = view.getUint32(offset);
    const length = view.getUint32(offset + 4, true);
    const payload = offset + 8;
    if (payload + length > bytes.length) break;
    if (tag === 0x56503858 && length >= 10) { // VP8X
      return { width: uint24(payload + 4) + 1, height: uint24(payload + 7) + 1, bitDepth: 8 };
    }
    if (tag === 0x5650384c && length >= 5 && bytes[payload] === 0x2f) { // VP8L
      const packed = view.getUint32(payload + 1, true);
      return { width: (packed & 0x3fff) + 1, height: ((packed >>> 14) & 0x3fff) + 1, bitDepth: 8 };
    }
    if (tag === 0x56503820 && length >= 10 && uint24(payload + 3) === 0x2a019d) { // VP8
      return { width: view.getUint16(payload + 6, true) & 0x3fff, height: view.getUint16(payload + 8, true) & 0x3fff, bitDepth: 8 };
    }
    offset = payload + length + (length & 1);
  }
  return null;
}

/** Read dimensions before asking the browser to allocate decoded pixels. */
export function inspectNativeImage(bytes) {
  if (bytes.length < 12) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(0) === 0xffd8) return readJpegFrame(bytes, view);
  if (view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) return readWebpFrame(bytes, view);
  return null;
}
