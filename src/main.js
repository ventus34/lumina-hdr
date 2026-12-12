import './main.css';
import { createAppState } from './app/state.js';
import { initPresets } from './app/presets.js';
import { initBatch } from './app/batch-controller.js';
import { initViewer } from './app/viewer-controller.js';
import { initAccessibility } from './ui/accessibility.js';
import { initGradeControls } from './ui/grade-controls.js';
import { initHistogram } from './ui/histogram.js';
import { initViewport } from './ui/viewport.js';
import { createNotifications } from './ui/notifications.js';
import { downloadBlob, filenameStem, initExportControls } from './ui/export-controls.js';
import { exportImageBlob } from './services/export-image.js';
import { getExportFormat } from './services/encode-canonical.js';

function init() {
  const get = (id) => document.getElementById(id);
  const state = createAppState();
  const notifications = createNotifications({
    toast: get('toast'), loadingOverlay: get('loading-overlay'), loadingText: get('loading-text')
  });
  const notify = notifications.show;
  const viewport = initViewport({ state, notify });
  const histogram = initHistogram(state);
  initAccessibility((tab) => {
    if (tab.id === 'btn-tab-viewer') {
      viewport.requestRender();
      histogram.draw();
    }
  });
  const viewer = initViewer({
    state, notifications,
    commitImage: viewport.publish,
    onImage: (image) => {
      controls.setImage(image);
      viewport.requestRender();
      histogram.draw();
    },
    onGalleryVisibility: viewport.requestRender
  });
  function refreshGrade() {
    viewer.refreshMetadata();
    viewport.requestRender();
    histogram.draw();
  }
  const controls = initGradeControls(state.grade, () => {
    presets.markModified();
    refreshGrade();
  });
  const presets = initPresets({
    grade: state.grade, notify,
    onApply: () => {
      controls.sync();
      refreshGrade();
    }
  });
  initBatch({ getOptions: presets.batchOptions, notify });

  const exportControls = initExportControls();
  const exportButton = get('btn-export');
  exportButton.addEventListener('click', async () => {
    if (!state.image || exportButton.disabled) return;
    const image = state.image;
    const grade = { ...state.grade };
    const request = exportControls.read();
    exportButton.disabled = true;
    const finish = notifications.begin(`Generating ${request.format.toUpperCase()} file…`);
    try {
      const blob = await exportImageBlob(image, grade, request);
      const { extension } = getExportFormat(request.format);
      downloadBlob(blob, `${filenameStem(image.name)}_converted.${extension}`);
      notify(`Exported ${request.format.toUpperCase()}.`);
    } catch (error) {
      notify(`Export error. ${error.message}`, 'error');
    } finally {
      exportButton.disabled = false;
      finish();
    }
  });
  viewer.loadSynthetic();
}

window.addEventListener('DOMContentLoaded', init);
