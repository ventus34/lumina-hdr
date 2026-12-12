import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { decodeImage } from '../src/services/decode-image.js';
import { exportImageBlob } from '../src/services/export-image.js';
import { PNG_SIGNATURE, pngChunk } from '../src/decoders/png-format.js';

function png({ width, height, samples, depth = 8, colorType = 0, interlace = 0, color = [1, 8, 0, 1], chunks = [] }) {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([depth, colorType, 0, 0, interlace], 8);
  const compressed = deflateSync(samples);
  const split = compressed.length >> 1;
  return new File([PNG_SIGNATURE, pngChunk('IHDR', header), pngChunk('cICP', Uint8Array.from(color)), ...chunks,
    pngChunk('IDAT', compressed.subarray(0, split)), pngChunk('IDAT', compressed.subarray(split)), pngChunk('IEND')], 'fixture.png');
}

test('HDR PNG export and import preserve calibrated brightness and alpha in all three transfers', async () => {
  const image = { width: 3, height: 1, data: new Float32Array([0.5, 0.5, 0.5, 0, 2.5, 2.5, 2.5, 0.5, 12.5, 12.5, 12.5, 1]),
    colorSpace: 'linear-rec709', luminanceUnit: 'scRGB-80-nit', sourceHDR: true, decodedHDR: true, alpha: 'straight' };
  const expected = [40, 200, 1000];
  for (const profile of ['pq', 'hlg', 'hdr']) {
    const blob = await exportImageBlob(image, { sdrWhite: 300, targetPeak: 1000 }, { format: `png16${profile}` });
    const output = await decodeImage(new File([blob], 'export.png'));
    assert.equal(output.luminanceUnit, 'scRGB-80-nit');
    assert.equal(output.sourceHDR, true);
    assert.equal(output.decodedHDR, true);
    assert.equal(output.bitDepth, 16);
    assert.equal(output.warnings.length, 0);
    for (let i = 0; i < expected.length; i++) {
      for (let c = 0; c < 3; c++) assert.ok(Math.abs(output.data[4 * i + c] * 80 - expected[i]) < 0.13, `${profile}, pixel ${i}`);
      assert.ok(Math.abs(output.data[4 * i + 3] - image.data[4 * i + 3]) < 2 / 65535);
    }
  }
});

test('high-bit SDR PNG round trips at the encoded precision and keeps alpha independent of transfer', async () => {
  const image = { width: 2, height: 1, data: new Float32Array([0.12345, 0.24, 0.8, 0, 0.34567, 0.2, 0.5, 0.6]), alpha: 'straight' };
  const blob = await exportImageBlob(image, { toneMapper: 'linear' }, { format: 'png12sdr' });
  const result = await decodeImage(new File([blob], 'sdr.png'));
  assert.equal(result.bitDepth, 12);
  assert.equal(result.decodedHDR, false);
  for (let i = 0; i < image.data.length; i++) assert.ok(Math.abs(result.data[i] - image.data[i]) < 0.0003);
});

test('PNG filters, split IDAT and the original sample domain for tRNS are decoded', async () => {
  const file = png({
    width: 3, height: 5, samples: Uint8Array.of(
      0, 4, 8, 12, 1, 4, 4, 4, 2, 0, 0, 0, 3, 2, 2, 2, 4, 0, 0, 0
    ),
    chunks: [pngChunk('tRNS', Uint8Array.of(0, 8))]
  });
  const result = await decodeImage(file);
  for (let row = 0; row < 5; row++) {
    for (let x = 0; x < 3; x++) {
      const i = (row * 3 + x) * 4;
      assert.ok(Math.abs(result.data[i] - (4 + 4 * x) / 255) < 1e-8);
      assert.equal(result.data[i + 3], x === 1 ? 0 : 1);
    }
  }
});

test('Adam7 decoding places each pixel in its original row and column', async () => {
  const file = png({ width: 3, height: 3, interlace: 1, samples: Uint8Array.of(
    0, 1,       // (0,0)
    0, 3,       // (2,0)
    0, 7, 9,    // (0,2) (2,2)
    0, 2,       // (1,0)
    0, 8,       // (1,2)
    0, 4, 5, 6  // (0,1) (1,1) (2,1)
  ) });
  const result = await decodeImage(file);
  assert.deepEqual(Array.from({ length: 9 }, (_, i) => Math.round(result.data[4 * i] * 255)), [1,2,3,4,5,6,7,8,9]);
});

test('legacy tagged linear PNG uses its file scale and narrow-range PNG preserves full alpha', async () => {
  // The narrow-range endpoints use code values 16 and 235 at 8 bits, shifted for 16 bits.
  const file = png({ width: 2, height: 1, depth: 16, colorType: 4, color: [1, 8, 0, 0],
    samples: Uint8Array.of(0, 16, 0, 255, 255, 235, 0, 128, 0),
    chunks: [pngChunk('tEXt', new TextEncoder().encode('LuminaLinearScaleNits\0' + '800'))] });
  const result = await decodeImage(file);
  assert.equal(result.data[0], 0);
  assert.equal(result.data[3], 1);
  assert.equal(result.data[4] * 80, 800);
  assert.ok(Math.abs(result.data[7] - 0.5) < 0.00002);
});
