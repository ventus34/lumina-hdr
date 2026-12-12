import { applyGrade, encodeSdrChannel, luminance709, mapGradedToSdr, resolveImageOptions } from '../color/pipeline.js';
import { getReferenceNits } from '../color/luminance.js';
import { viewportToImageUV } from './viewport-math.js';

export function sampleComparison(raw, options, view, x, y) {
  const clipped = raw.map((channel) => Math.min(1, Math.max(0, channel)));
  const graded = applyGrade(raw, options);
  const mapped = mapGradedToSdr(graded, options);
  let balance = 1;
  if (view.previewMode === 'blend') balance = view.blendOpacity / 100;
  else if (view.previewMode === 'sdr' || (view.previewMode === 'split' && x < view.activeSplitX) ||
      (view.previewMode === 'split-h' && y < view.activeSplitY) || (view.previewMode === 'side-by-side' && x < 0.5)) balance = 0;
  const sdrNits = luminance709(clipped) * getReferenceNits({ sdrWhite: options.sdrWhite });
  const gradedNits = Math.max(0, luminance709(graded) * getReferenceNits(options));
  const nits = sdrNits + (gradedNits - sdrNits) * balance;
  const sdr = clipped.map((v, i) => Math.round(encodeSdrChannel(v + (mapped[i] - v) * balance, options.gamma) * 255));
  return { nits, sdr };
}

export function initPixelInspector({ state, canvas, renderer }) {
  const get = (id) => document.getElementById(id);
  const root = get('pixel-hud');
  const swatch = get('hud-swatch');
  const position = get('hud-pos');
  const nitsLabel = get('hud-nits');
  const rawLabel = get('hud-raw-rgb');
  const sdrLabel = get('hud-sdr-rgb');
  let pointer;

  function clear() {
    pointer = null;
    root.style.display = 'none';
  }

  function draw() {
    const { image, grade, view } = state;
    if (!pointer || !image || !renderer || renderer.contextLost) {
      root.style.display = 'none';
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const x = pointer.x - rect.left, y = pointer.y - rect.top;
    const uv = viewportToImageUV({ x, y, width: rect.width, height: rect.height,
      imageWidth: image.width, imageHeight: image.height, zoom: renderer.zoom, panX: renderer.panX, panY: renderer.panY,
      previewMode: view.previewMode });
    if (!uv || x < 0 || y < 0 || x >= rect.width || y >= rect.height || uv.u < 0 || uv.v < 0 || uv.u >= 1 || uv.v >= 1) {
      root.style.display = 'none';
      return;
    }
    const px = Math.floor(uv.u * image.width), py = Math.floor(uv.v * image.height);
    const index = (py * image.width + px) * 4;
    const raw = Array.from(image.data.subarray(index, index + 3));
    const { nits, sdr } = sampleComparison(raw, resolveImageOptions(image, grade), view, x / rect.width, y / rect.height);
    position.textContent = `X: ${px}, Y: ${py}`;
    nitsLabel.textContent = `${nits.toFixed(2)} nit`;
    rawLabel.textContent = raw.map((v, i) => `${'RGB'[i]}: ${v.toFixed(3)}`).join(', ');
    sdrLabel.textContent = `RGB (${sdr.join(', ')})`;
    swatch.style.backgroundColor = `rgb(${sdr.join(', ')})`;
    root.style.display = 'flex';
  }

  return {
    clear,
    draw,
    hover(event) {
      pointer = { x: event.clientX, y: event.clientY };
      draw();
    }
  };
}
