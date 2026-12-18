import { WebGLRenderer } from '../renderer.js';
import { resolveImageOptions } from '../color/pipeline.js';
import { panDeltaForClientDelta, panForZoom } from './viewport-math.js';
import { commitRenderedImage } from '../app/commit-rendered-image.js';

const clampUnit = (value) => Math.min(1, Math.max(0, value));

export function initViewport({ state, notify }) {
  const get = (id) => document.getElementById(id);
  const canvas = get('hdr-canvas');
  const status = get('renderer-status');
  const native = get('checkbox-native-hdr');
  const compare = get('compare');
  const slider = get('split-position');
  const { view } = state;
  let renderer;
  let renderFrame = 0;
  let drag;

  function showRendererStatus(message) {
    status.textContent = message;
    status.hidden = !message;
  }

  try {
    renderer = new WebGLRenderer(canvas);
  } catch {
    showRendererStatus('WebGL 2 is unavailable. You can still open and export images.');
    get('viewer-controls').hidden = true;
    canvas.hidden = true;
  }

  function probeHdr() {
    if (!renderer) return;
    const hdrSupported = renderer.setDrawingBufferColorSpace(true);
    if (!view.nativeHdr) renderer.setDrawingBufferColorSpace(false);
    if (!hdrSupported) view.nativeHdr = false;
    native.checked = view.nativeHdr;
    get('native-option').hidden = !hdrSupported;
  }
  probeHdr();

  function draw() {
    renderFrame = 0;
    if (!renderer || !state.image) return;
    renderer.render({ ...resolveImageOptions(state.image, state.grade),
      splitX: view.compare ? view.split : 0, nativeHdr: view.nativeHdr });
    slider.value = Math.round(view.split * 100);
  }

  function requestRender() {
    if (!renderFrame) renderFrame = requestAnimationFrame(draw);
  }

  canvas.addEventListener('webglcontextlost', () => {
    showRendererStatus('Preview paused while the graphics device recovers.');
  });
  canvas.addEventListener('webglcontextrestored', () => {
    if (renderer?.contextLost) return;
    showRendererStatus('');
    probeHdr();
    requestRender();
  });
  canvas.addEventListener('lumina:renderer-error', (event) => showRendererStatus(event.detail));
  canvas.addEventListener('lumina:native-hdr-unavailable', () => {
    view.nativeHdr = false;
    native.checked = false;
    get('native-option').hidden = true;
    requestRender();
  });
  native.addEventListener('change', () => {
    if (renderer?.setDrawingBufferColorSpace(native.checked)) view.nativeHdr = native.checked;
    else notify('Could not change HDR preview mode.', 'warning');
    native.checked = view.nativeHdr;
    requestRender();
  });
  compare.addEventListener('change', () => {
    view.compare = compare.checked;
    get('split-control').hidden = !view.compare;
    requestRender();
  });
  slider.addEventListener('input', () => {
    view.split = Number(slider.value) / 100;
    requestRender();
  });

  function geometry(rect) {
    return { width: rect.width, height: rect.height, imageWidth: state.image.width, imageHeight: state.image.height };
  }

  function splitterAt(event, rect) {
    return view.compare && Math.abs(event.clientX - rect.left - rect.width * view.split) < 15;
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
    const divider = splitterAt(event, canvas.getBoundingClientRect());
    drag = { id: event.pointerId, divider, x: event.clientX, y: event.clientY, panX: renderer.panX, panY: renderer.panY };
    if (!divider) canvas.style.cursor = 'grabbing';
    try { canvas.setPointerCapture(event.pointerId); } catch { /* Window events continue the drag. */ }
  });
  window.addEventListener('pointermove', (event) => {
    if (!renderer || !state.image || renderer.contextLost) return;
    const rect = canvas.getBoundingClientRect();
    if (drag) {
      if (drag.id !== event.pointerId || !rect.width || !rect.height) return;
      if (drag.divider) view.split = clampUnit((event.clientX - rect.left) / rect.width);
      else {
        const { x, y } = panDeltaForClientDelta({ ...geometry(rect), zoom: renderer.zoom,
          dx: event.clientX - drag.x, dy: event.clientY - drag.y });
        renderer.setPan(drag.panX + x, drag.panY + y);
      }
      requestRender();
    } else if (event.target === canvas) {
      canvas.style.cursor = splitterAt(event, rect) ? 'ew-resize' : 'grab';
    }
  });
  function endDrag(event) {
    if (drag?.id !== event.pointerId) return;
    drag = null;
    canvas.style.cursor = 'grab';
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

  function zoom(factor) {
    if (!renderer) return;
    renderer.setZoom(renderer.zoom * factor);
    requestRender();
  }
  get('zoom-in').addEventListener('click', () => zoom(1.2));
  get('zoom-out').addEventListener('click', () => zoom(1 / 1.2));
  const arrows = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  canvas.addEventListener('keydown', (event) => {
    if (!renderer || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === '+' || event.key === '=') zoom(1.2);
    else if (event.key === '-' || event.key === '_') zoom(1 / 1.2);
    else if (event.key === 'Home' || event.key === '0') reset();
    else if (Object.hasOwn(arrows, event.key)) {
      const [dx, dy] = arrows[event.key];
      renderer.setPan(renderer.panX + dx * 0.08 / renderer.zoom, renderer.panY + dy * 0.08 / renderer.zoom);
      requestRender();
    } else return;
    event.preventDefault();
  });

  const resize = new ResizeObserver(requestRender);
  resize.observe(canvas);
  window.addEventListener('resize', requestRender);
  return {
    requestRender,
    publish(image, commit) {
      commitRenderedImage(renderer, image, commit);
    }
  };
}
