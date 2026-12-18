import './main.css';
import { createAppState } from './app/state.js';
import { initPresets } from './app/presets.js';
import { initExport } from './app/export-controller.js';
import { initViewer } from './app/viewer-controller.js';
import { initGradeControls } from './ui/grade-controls.js';
import { initViewport } from './ui/viewport.js';
import { createNotifications } from './ui/notifications.js';

function init() {
  const get = (id) => document.getElementById(id);
  const state = createAppState();
  const notifications = createNotifications({
    toast: get('toast'), loadingOverlay: get('loading-overlay'), loadingText: get('loading-text')
  });
  const notify = notifications.show;
  const viewport = initViewport({ state, notify });
  const updateExport = initExport({ state, notify });
  const viewer = initViewer({
    state, notifications,
    commitImage: viewport.publish,
    onImage(image, changed) {
      controls.setImage(image);
      updateExport(image, changed);
      viewport.requestRender();
    }
  });
  function refreshGrade() {
    viewer.refreshMetadata();
    viewport.requestRender();
  }
  const controls = initGradeControls(state.grade, () => {
    presets.markModified();
    refreshGrade();
  });
  const presets = initPresets({
    grade: state.grade, notify,
    onApply() {
      controls.sync();
      refreshGrade();
    }
  });
}

window.addEventListener('DOMContentLoaded', init);
