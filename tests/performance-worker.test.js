import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { PNG_SIGNATURE, pngChunk } from '../src/decoders/png-format.js';
import { decodeRGBE, encodeRGBE } from '../src/decoders/rgbe.js';
import { prepareExportRequest } from '../src/services/encode-canonical.js';
import { runProcessingTask, getTransferables } from '../src/workers/processing-tasks.js';

const image = {
  width: 1, height: 1, data: new Float32Array([0.25, 0.5, 1, 1]),
  colorSpace: 'linear-rec709', luminanceUnit: 'relative', sourceHDR: false
};

async function exportRgbe(input, options, pixelMode = 'processed') {
  const request = prepareExportRequest(options, { format: 'hdr', pixelMode });
  const result = await runProcessingTask('export-image', { image: input, options, request });
  assert.equal(result.type, 'image/vnd.radiance');
  assert.deepEqual(getTransferables(result), []);
  return decodeRGBE(await result.arrayBuffer());
}

test('relative RGBE export stores graded samples and calibration together', async () => {
  const at80 = await exportRgbe(image, { sdrWhite: 80, exposure: 1 });
  const at160 = await exportRgbe(image, { sdrWhite: 160, exposure: 1 });
  assert.equal(at160.width, 1);
  assert.equal(at160.luminanceUnit, 'scRGB-80-nit');
  for (let channel = 0; channel < 3; channel++) {
    assert.ok(Math.abs(at160.data[channel] / at80.data[channel] - 2) < 0.03);
  }
  assert.equal(at160.data[3], 1);
});

test('RGBE original pixels remain relative and independent of grading or SDR white', async () => {
  const result = await exportRgbe(image, { sdrWhite: 400, exposure: 5, sdrBoost: 4 }, 'original');
  assert.equal(result.luminanceUnit, 'relative');
  for (let channel = 0; channel < 3; channel++) assert.ok(Math.abs(result.data[channel] - image.data[channel]) < 0.01);
});

test('worker uses decoded HDR status for grading', async () => {
  const input = { ...image, sourceHDR: true, decodedHDR: false };
  const decoded = await exportRgbe(input, { sdrWhite: 160, sdrBoost: 2 });
  for (let channel = 0; channel < 3; channel++) assert.ok(Math.abs(decoded.data[channel] - image.data[channel] * 4) < 0.03);
});

test('combined HDR PNG batch task accepts a File and returns an encoded Blob and warnings', async () => {
  const options = { sdrWhite: 160 };
  const request = prepareExportRequest(options, { format: 'png10pq' });
  const result = await runProcessingTask('convert-image', {
    file: new File([encodeRGBE(image.width, image.height, image.data)], 'relative.hdr'),
    options, request
  });
  assert.equal(result.blob.type, 'image/png');
  const bytes = new Uint8Array(await result.blob.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.deepEqual(result.warnings, []);
});

test('SDR grading returns canvas-ready bytes from the worker', async () => {
  const options = { toneMapper: 'linear', gamma: 2.2 };
  const request = prepareExportRequest(options, { format: 'png' });
  const bytes = await runProcessingTask('process-sdr-pixels', {
    image: { ...image, data: new Float32Array([0.5, 0.25, 0.125, 0.5]) }, options, request
  });
  assert.ok(bytes instanceof Uint8ClampedArray);
  assert.deepEqual([...bytes], [188, 137, 99, 128]);
  assert.deepEqual(getTransferables(bytes), [bytes.buffer]);
});

test('ordinary image decode requests a main-thread fallback when the native API is absent', async () => {
  const header = Uint8Array.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]);
  const file = new File([PNG_SIGNATURE, pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(Uint8Array.of(0, 127))), pngChunk('IEND')], 'sdr.png', { type: 'image/png' });
  await assert.rejects(runProcessingTask('decode-image', { file }), { code: 'REQUIRES_MAIN_THREAD' });
});
