import { WebGLRenderer } from '../renderer.js';
import { resolveImageOptions } from '../color/pipeline.js';
import { OPERATOR_DETAILS } from './operator-details.js';
import { panDeltaForClientDelta, panForZoom } from './viewport-math.js';
import { initPixelInspector } from './pixel-inspector.js';
import { commitRenderedImage } from '../app/commit-rendered-image.js';

const clampUnit = (value) => Math.min(1, Math.max(0, value));

export function initViewport({ state, notify }) {
  const get = (id) => document.getElementById(id);
  const canvas = get('hdr-canvas');
  const container = get('canvas-container');
  const status = get('renderer-status');
  const mode = get('select-preview-mode');
  const native = get('checkbox-native-hdr');
  const blendGroup = get('group-blend-opacity');
  const blend = get('slider-blend-opacity');
  const visualizeHeatmap = get('checkbox-heatmap');
  const visualizeClipping = get('checkbox-clipping');
  const sliderInstructions = document.querySelector('.split-instructions');
  const { view } = state;
  let renderer;
  let renderFrame = 0;
  let drag;
  let hdrSupported = false;

  function showRendererStatus(message) {
    status.textContent = message;
    status.hidden = !message;
  }

  try {
    renderer = new WebGLRenderer(canvas);
  } catch {
    showRendererStatus('WebGL 2 is unavailable. You can still open and export images or convert a batch.');
    get('viewer-accessible-controls').hidden = true;
    canvas.tabIndex = -1;
    for (const control of [mode, blend, visualizeHeatmap, visualizeClipping, get('btn-reset')]) control.disabled = true;
  }
  const inspector = initPixelInspector({ state, canvas, renderer });

  const setStatusBadge = (id, label, style) => {
    const badge = get(id);
    badge.textContent = label;
    badge.className = `status-badge status-${style}`;
  };

  function updateNativeStatus() {
    native.checked = view.nativeHdr;
    native.disabled = !hdrSupported;
    setStatusBadge('hdr-api-status', hdrSupported ? 'Supported' : 'Unavailable', hdrSupported ? 'supported' : 'unsupported');
    setStatusBadge('hdr-active-mode-status', view.nativeHdr ? 'Native HDR' : 'SDR Mode', view.nativeHdr ? 'hdr' : 'sdr');
    const help = get('native-hdr-help');
    help.style.display = view.nativeHdr || !hdrSupported ? 'block' : 'none';
    help.textContent = hdrSupported ? 'Requires a compatible HDR display and active HDR settings in the OS.'
      : 'The browser cannot configure a Rec.2100 PQ drawing buffer. HDR file export remains available.';
  }

  function probeHdr() {
    if (!renderer) return;
    if (view.nativeHdr) hdrSupported = renderer.setDrawingBufferColorSpace(true);
    else {
      hdrSupported = renderer.setDrawingBufferColorSpace(true);
      renderer.setDrawingBufferColorSpace(false);
    }
    if (!hdrSupported) view.nativeHdr = false;
  }
  probeHdr();
  updateNativeStatus();
  const media = window.matchMedia('(dynamic-range: high)');
  function updateDisplay() {
    setStatusBadge('hdr-display-status', media.matches ? 'HDR capable' : 'SDR Only', media.matches ? 'hdr' : 'sdr');
  }
  updateDisplay();
  if (media.addEventListener) media.addEventListener('change', updateDisplay);
  else media.addListener(updateDisplay);

  function bindAccordion(trigger, panel, show = 'flex') {
    trigger.addEventListener('click', () => {
      panel.style.display = panel.style.display === 'none' ? show : 'none';
    });
  }
  bindAccordion(get('hdr-status-header'), get('hdr-status-content'));
  bindAccordion(get('hdr-instructions-toggle'), get('hdr-instructions-content'), 'block');
  bindAccordion(get('operator-info-card').querySelector('.operator-info-header'), get('operator-info-content'));

  function updateLabels() {
    const galleryOpen = container.parentElement.classList.contains('gallery-open');
    const top = galleryOpen ? '130px' : '20px';
    const hdr = view.nativeHdr ? 'HDR (Native PQ)' : `Tone-mapped (${OPERATOR_DETAILS[state.grade.toneMapper].name})`;
    const sdr = 'SDR (Clamped)';
    const labels = {
      split: [sdr, hdr],
      'split-h': [sdr, hdr],
      'side-by-side': [sdr, hdr],
      blend: [`${sdr} (${100 - view.blendOpacity}%)`, `${hdr} (${view.blendOpacity}%)`],
      hdr: [hdr, ''],
      sdr: [sdr, '']
    };
    const [leftValue, rightValue] = labels[view.previewMode];
    const left = get('viewport-label-left');
    const right = get('viewport-label-right');
    const splitH = view.previewMode === 'split-h';
    left.textContent = leftValue;
    right.textContent = rightValue;
    left.hidden = !leftValue;
    right.hidden = !rightValue;
    left.style.display = leftValue ? 'block' : 'none';
    right.style.display = rightValue ? 'block' : 'none';
    left.style.top = top;
    right.style.top = splitH ? 'auto' : top;
    right.style.bottom = splitH ? '150px' : 'auto';
    right.style.left = splitH ? '20px' : 'auto';
    right.style.right = splitH ? 'auto' : '20px';
    sliderInstructions.classList.toggle('visible', view.previewMode === 'split' || splitH);
    if (view.previewMode === 'split' || splitH) {
      sliderInstructions.textContent = splitH ? 'Top is clamped SDR. Bottom is the processed image.' : 'Left is clamped SDR. Right is the processed image.';
    }
  }

  function draw() {
    renderFrame = 0;
    if (!renderer || !state.image || !get('view-viewer').classList.contains('active')) return;
    const options = resolveImageOptions(state.image, state.grade);
    const splitX = view.previewMode === 'sdr' ? 1 : view.previewMode === 'hdr' ? 0 : view.activeSplitX;
    const drawn = renderer.render({ ...options, ...view, splitX, splitY: view.activeSplitY, blendOpacity: view.blendOpacity / 100 });
    if (drawn) updateLabels();
    inspector.draw();
    container.dispatchEvent(new CustomEvent('lumina:viewport-state', { detail: {
      zoom: renderer.zoom, splitX: view.activeSplitX, splitY: view.activeSplitY, previewMode: view.previewMode
    } }));
  }

  function requestRender() {
    if (!renderFrame) renderFrame = requestAnimationFrame(draw);
  }

  canvas.addEventListener('webglcontextlost', () => {
    showRendererStatus('Preview paused while the graphics device recovers.');
    inspector.clear();
  });
  canvas.addEventListener('webglcontextrestored', () => {
    if (renderer?.contextLost) return;
    showRendererStatus('');
    probeHdr();
    updateNativeStatus();
    requestRender();
  });
  canvas.addEventListener('lumina:renderer-error', (event) => showRendererStatus(event.detail));
  canvas.addEventListener('lumina:native-hdr-unavailable', () => {
    view.nativeHdr = false;
    hdrSupported = false;
    updateNativeStatus();
  });

  native.addEventListener('change', () => {
    const enabled = native.checked;
    if (renderer?.setDrawingBufferColorSpace(enabled)) view.nativeHdr = enabled;
    else if (!view.nativeHdr) {
      hdrSupported = false;
      notify('Native HDR is unavailable in this browser.', 'warning');
    }
    updateNativeStatus();
    requestRender();
  });
  mode.addEventListener('change', () => {
    view.previewMode = mode.value;
    blendGroup.style.display = mode.value === 'blend' ? 'block' : 'none';
    requestRender();
  });
  blend.addEventListener('input', () => {
    view.blendOpacity = Number(blend.value);
    get('val-blend-opacity').textContent = `${view.blendOpacity}%`;
    requestRender();
  });
  for (const [input, key, otherInput, otherKey] of [
    [visualizeHeatmap, 'heatmap', visualizeClipping, 'clippingWarning'],
    [visualizeClipping, 'clippingWarning', visualizeHeatmap, 'heatmap']
  ]) {
    input.addEventListener('change', () => {
      view[key] = input.checked;
      if (input.checked) otherInput.checked = view[otherKey] = false;
      requestRender();
    });
  }

  function geometry(rect) {
    return { width: rect.width, height: rect.height, imageWidth: state.image.width, imageHeight: state.image.height,
      previewMode: view.previewMode };
  }

  function splitterAt(event, rect) {
    if (view.previewMode === 'split' && Math.abs(event.clientX - rect.left - rect.width * view.activeSplitX) < 15) return 'x';
    if (view.previewMode === 'split-h' && Math.abs(event.clientY - rect.top - rect.height * view.activeSplitY) < 15) return 'y';
    return '';
  }

  function reset() {
    if (!renderer) return;
    renderer.resetView();
    requestRender();
  }

  get('btn-reset').addEventListener('click', reset);
  canvas.addEventListener('dblclick', reset);
  canvas.addEventListener('pointerdown', (event) => {
    if (!renderer || !state.image || !event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
    const axis = splitterAt(event, canvas.getBoundingClientRect());
    drag = { id: event.pointerId, axis, x: event.clientX, y: event.clientY, panX: renderer.panX, panY: renderer.panY };
    if (!axis) canvas.style.cursor = 'grabbing';
    try { canvas.setPointerCapture(event.pointerId); } catch { /* Window events continue the drag. */ }
  });
  window.addEventListener('pointermove', (event) => {
    if (!renderer || !state.image || renderer.contextLost) return;
    const rect = canvas.getBoundingClientRect();
    if (drag) {
      if (drag.id !== event.pointerId || !rect.width || !rect.height) return;
      if (drag.axis === 'x') view.activeSplitX = clampUnit((event.clientX - rect.left) / rect.width);
      else if (drag.axis === 'y') view.activeSplitY = clampUnit((event.clientY - rect.top) / rect.height);
      else {
        const { x, y } = panDeltaForClientDelta({ ...geometry(rect), zoom: renderer.zoom,
          dx: event.clientX - drag.x, dy: event.clientY - drag.y });
        renderer.setPan(drag.panX + x, drag.panY + y);
      }
      requestRender();
    } else {
      const axis = splitterAt(event, rect);
      canvas.style.cursor = axis === 'x' ? 'ew-resize' : axis === 'y' ? 'ns-resize' : 'grab';
      inspector.hover(event);
    }
  });
  function endDrag(event) {
    if (drag?.id !== event.pointerId) return;
    drag = null;
    canvas.style.cursor = 'grab';
    inspector.hover(event);
  }
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('lostpointercapture', endDrag);
  canvas.addEventListener('wheel', (event) => {
    if (!state.image || !renderer || renderer.contextLost || !event.deltaY) return;
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const oldZoom = renderer.zoom;
    renderer.setZoom(renderer.zoom * (event.deltaY < 0 ? 1.1 : 1 / 1.1));
    const { x, y } = panForZoom({ x: event.clientX - rect.left, y: event.clientY - rect.top,
      oldZoom, newZoom: renderer.zoom, ...geometry(rect), panX: renderer.panX, panY: renderer.panY });
    renderer.setPan(x, y);
    requestRender();
  }, { passive: false });

  container.addEventListener('lumina:accessibility', ({ detail }) => {
    if (!renderer || !state.image || !detail) return;
    if (detail.action === 'zoom') renderer.setZoom(renderer.zoom * (detail.direction > 0 ? 1.2 : 1 / 1.2));
    else if (detail.action === 'pan') {
      renderer.panX += Number(detail.dx || 0) * 0.08 / renderer.zoom;
      renderer.panY += Number(detail.dy || 0) * 0.08 / renderer.zoom;
    } else if (detail.action === 'split') {
      const vertical = detail.axis === 'y';
      view.previewMode = vertical ? 'split-h' : 'split';
      if (vertical) view.activeSplitY = clampUnit(Number(detail.value));
      else view.activeSplitX = clampUnit(Number(detail.value));
      mode.value = view.previewMode;
    } else if (detail.action === 'reset') reset();
    requestRender();
  });

  const resize = new ResizeObserver(requestRender);
  resize.observe(canvas);
  window.addEventListener('resize', requestRender);
  return {
    requestRender,
    publish(image, commit) {
      commitRenderedImage(renderer, image, commit);
      inspector.clear();
    }
  };
}
