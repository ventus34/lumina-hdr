import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  createAlphaModeSynchronizer,
  createPixelModeSynchronizer,
  syncCompressionQualityControl,
} from '../src/ui/export-controls.js';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const css = await readFile(new URL('../src/main.css', import.meta.url), 'utf8');

function fakeAlphaSelect(value = 'preserve') {
  const preserveOption = { disabled: false };
  const attributes = new Map();
  return {
    value,
    preserveOption,
    attributes,
    querySelector(selector) {
      return selector === 'option[value="preserve"]' ? preserveOption : null;
    },
    setAttribute(name, attributeValue) { attributes.set(name, attributeValue); },
    removeAttribute(name) { attributes.delete(name); },
  };
}

function fakePixelModeSelect(value = 'processed') {
  const originalOption = { disabled: false };
  return {
    value,
    originalOption,
    querySelector(selector) {
      return selector === 'option[value="original"]' ? originalOption : null;
    },
  };
}

test('JPEG and RGBE replace Preserve with Flatten and explain the limitation accessibly', () => {
  for (const formatName of ['jpeg', 'hdr']) {
    const format = { value: formatName };
    const alpha = fakeAlphaSelect();
    const note = { id: `alpha-note-${formatName}`, hidden: true, textContent: '' };
    const sync = createAlphaModeSynchronizer(format, alpha, note);

    sync();

    assert.equal(alpha.preserveOption.disabled, true);
    assert.equal(alpha.value, 'flatten');
    assert.equal(note.hidden, false);
    assert.match(note.textContent, /flattened on white/);
    assert.equal(alpha.attributes.get('aria-describedby'), note.id);

    format.value = 'png';
    sync();
    assert.equal(alpha.preserveOption.disabled, false);
    assert.equal(alpha.value, 'preserve', 'restore the saved alpha choice on a supporting format');
    assert.equal(note.hidden, true);
    assert.equal(alpha.attributes.has('aria-describedby'), false, 'do not expose the hidden format note as a stale description');
  }
});

test('opaque alpha preference remains selected and gets a distinct format note', () => {
  const format = { value: 'jpeg' };
  const alpha = fakeAlphaSelect('opaque');
  const note = { id: 'alpha-note', hidden: true, textContent: '' };
  const sync = createAlphaModeSynchronizer(format, alpha, note);

  sync();
  assert.equal(alpha.value, 'opaque');
  assert.match(note.textContent, /Pixel colors are kept/);

  format.value = 'webp';
  sync();
  assert.equal(alpha.value, 'opaque', 'restore the prior opaque preference when alpha is supported again');
});

test('original pixel values are available only for Radiance HDR', () => {
  const format = { value: 'hdr' };
  const pixelMode = fakePixelModeSelect('original');
  const group = { hidden: true };
  const sync = createPixelModeSynchronizer(format, pixelMode, group);

  sync();
  assert.equal(group.hidden, false);
  assert.equal(pixelMode.originalOption.disabled, false);
  assert.equal(pixelMode.value, 'original');

  format.value = 'jpeg';
  sync();
  assert.equal(group.hidden, true);
  assert.equal(pixelMode.originalOption.disabled, true);
  assert.equal(pixelMode.value, 'processed', 'never leave a hidden original-pixel choice active');
});

test('viewer interactions and export controls have keyboard and screen-reader hooks', () => {
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  const idSet = new Set(ids);
  assert.equal(idSet.size, ids.length, 'static document IDs must be unique');
  for (const attribute of ['for', 'aria-controls', 'aria-labelledby', 'aria-describedby']) {
    for (const reference of html.matchAll(new RegExp(`\\b${attribute}="([^"]+)"`, 'g'))) {
      for (const id of reference[1].split(/\s+/)) assert.ok(idSet.has(id), `${attribute} references missing #${id}`);
    }
  }
  assert.match(html, /<button id="dropzone"/);
  assert.match(html, /<canvas id="hdr-canvas" tabindex="0"/);
  assert.match(html, /<dialog id="export-dialog" aria-labelledby="export-progress"/);
  for (const id of ['compare', 'split-position', 'zoom-in', 'zoom-out', 'btn-reset', 'btn-cancel-export']) {
    assert.ok(idSet.has(id));
  }
  assert.match(html, /id="toast"[^>]*role="status"[^>]*aria-live="polite"/);
});

test('one shared export form offers distinct SDR and HDR encodings', () => {
  const format = html.match(/<select id="select-export-format"[^>]*>([\s\S]*?)<\/select>/);
  assert.ok(format, 'export format selector');
  const options = [...format[1].matchAll(/<option value="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(options, ['png', 'jpeg', 'webp', 'png16sdr', 'png16pq', 'png16hlg', 'png16hdr', 'hdr']);
  assert.match(format[1], /Radiance HDR \(RGBE\)/);
  assert.doesNotMatch(html, /batch-select-export|batch-file-input/);
  assert.match(html, /id="select-export-alpha-mode"/);
  assert.match(html, /id="select-export-pixel-mode"/);
});

test('portable styling avoids a font service and supports small screens and reduced motion', () => {
  assert.doesNotMatch(css, /@import\s+url\(['"]?https?:\/\//i);
  assert.match(css, /@media\s*\(max-width:\s*760px\)/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /100dvh/);
});

test('compression quality slider is shown and labeled for both JPEG and WebP', () => {
  const group = { hidden: true };
  const label = { textContent: '' };

  syncCompressionQualityControl('jpeg', group, label);
  assert.equal(group.hidden, false);
  assert.equal(label.textContent, 'JPEG Quality');

  syncCompressionQualityControl('webp', group, label);
  assert.equal(group.hidden, false);
  assert.equal(label.textContent, 'WebP Quality');

  for (const format of ['png', 'png16pq', 'hdr']) {
    syncCompressionQualityControl(format, group, label);
    assert.equal(group.hidden, true);
  }
});
