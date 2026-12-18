import test from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
import { DEFAULT_GRADE } from '../src/app/state.js';
import { readCustomPresets } from '../src/app/presets.js';
import { resolveImageOptions } from '../src/color/pipeline.js';
import { encodeRGBE } from '../src/decoders/rgbe.js';
import { exportArchive } from '../src/services/export-archive.js';
import { decodeImage } from '../src/services/decode-image.js';

test('auto preserves SDR and maps HDR, including mixed batches and SDR fallbacks', () => {
  assert.equal(resolveImageOptions({ decodedHDR: true }, DEFAULT_GRADE).toneMapper, 2);
  assert.equal(resolveImageOptions({ decodedHDR: false, sourceHDR: true }, DEFAULT_GRADE).toneMapper, 0);
  assert.equal(resolveImageOptions({ decodedHDR: false }, DEFAULT_GRADE).toneMapper, 0);
  assert.equal(resolveImageOptions({ decodedHDR: false }, { toneMapper: 3 }).toneMapper, 3);
  assert.equal(DEFAULT_GRADE.toneMapper, 'auto');
});

test('existing saved curves and automatic settings remain usable', () => {
  const presets = readCustomPresets({ getItem: () => JSON.stringify({
    'custom-old': { name: 'Old', options: { toneMapper: 5, exposure: 2, temp: 0.1 } },
    'custom-new': { name: 'Auto', options: DEFAULT_GRADE }
  }) });
  assert.equal(presets.get('custom-old').options.toneMapper, 5);
  assert.equal(presets.get('custom-old').options.temp, 0.1);
  assert.deepEqual(presets.get('custom-new').options, DEFAULT_GRADE);
});

const hdr = (name, value) => new File([encodeRGBE(1, 1, new Float32Array([value, value, value, 1]))], name);
test('ZIP preserves both same-name images, flattens paths and reports unreadable files', async () => {
  const files = [hdr('same.hdr', 0.25), new File(['invalid'], 'bad.exr'), hdr('SAME.hdr', 0.5), hdr('../photo.hdr', 1)];
  const progress = [];
  const result = await exportArchive(files, DEFAULT_GRADE,
    { format: 'png16pq', signal: new AbortController().signal }, (index) => progress.push(index));
  assert.deepEqual(progress, [1, 2, 3, 4]);
  assert.equal(result.count, 3);
  assert.equal(result.issues.length, 1);
  assert.match(result.issues[0], /bad.exr/);
  const zip = unzipSync(new Uint8Array(await result.blob.arrayBuffer()));
  assert.deepEqual(Object.keys(zip), ['same.png', 'SAME (2).png', '_photo.png']);
  for (const [index, [name, bytes]] of Object.entries(zip).entries()) {
    const image = await decodeImage(new File([bytes], name));
    assert.ok(Math.abs(image.data[0] * 80 - [50, 100, 200][index]) < 0.1);
  }
});

test('cancelling an export interrupts the next file and never returns a partial ZIP', async () => {
  const controller = new AbortController();
  await assert.rejects(exportArchive([hdr('one.hdr', 1), hdr('two.hdr', 2)], DEFAULT_GRADE,
    { format: 'png16pq', signal: controller.signal }, (index) => {
      if (index === 2) controller.abort();
    }), { name: 'AbortError' });
});
