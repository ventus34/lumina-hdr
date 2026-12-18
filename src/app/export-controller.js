import { getExportFormat } from '../services/encode-canonical.js';
import { exportImageBlob } from '../services/export-image.js';
import { exportArchive } from '../services/export-archive.js';
import { filenameStem } from '../services/image-files.js';
import { downloadBlob, initExportControls } from '../ui/export-controls.js';

export function initExport({ state, notify }) {
  const get = (id) => document.getElementById(id);
  const controls = initExportControls();
  const single = get('btn-export');
  const batch = get('btn-batch-start');
  const dialog = get('export-dialog');
  const progress = get('export-progress');
  const status = get('batch-status');
  const report = get('batch-report');
  const details = get('batch-report-details');
  const issues = get('batch-issues');
  let active;

  function showReport(result, total) {
    issues.replaceChildren();
    for (const message of result.issues) {
      const item = document.createElement('li');
      item.textContent = message;
      issues.append(item);
    }
    const notes = result.issues.length;
    get('batch-report-title').textContent = notes === 1 ? '1 file with notes' : notes + ' files with notes';
    details.open = result.count === 0;
    details.hidden = notes === 0;
    report.hidden = false;
    status.textContent = 'Exported ' + result.count + ' of ' + total + ' images.';
  }

  async function download(all) {
    if (!state.image || active || get('export').inert) return;
    const controller = new AbortController();
    active = controller;
    const { files, image } = state;
    const grade = { ...state.grade };
    const request = { ...controls.read(), signal: controller.signal };
    progress.textContent = all ? 'Preparing ZIP…' : 'Exporting ' + image.name + '…';
    try {
      dialog.showModal();
      if (all) {
        report.hidden = true;
        const result = await exportArchive(files, grade, request, (index, name) => {
          progress.textContent = 'Exporting ' + index + ' of ' + files.length + ' · ' + name;
        });
        controller.signal.throwIfAborted();
        if (result.blob) downloadBlob(result.blob, 'Lumina.zip');
        showReport(result, files.length);
      } else {
        const blob = await exportImageBlob(image, grade, request);
        controller.signal.throwIfAborted();
        const { extension } = getExportFormat(request.format);
        downloadBlob(blob, filenameStem(image.name) + '_converted.' + extension);
      }
    } catch (error) {
      if (controller.signal.aborted) notify('Export cancelled.');
      else notify('Export failed. ' + error.message, 'error');
    } finally {
      active = null;
      dialog.close();
    }
  }

  single.addEventListener('click', () => download(false));
  batch.addEventListener('click', () => download(true));
  get('btn-cancel-export').addEventListener('click', () => active?.abort());
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    active?.abort();
  });

  return function setImage(image, changed) {
    const count = state.files.length;
    controls.setImage(image, count);
    single.disabled = false;
    batch.hidden = count < 2;
    batch.textContent = 'All ' + count + ' as ZIP';
    batch.setAttribute('aria-label', 'Download all ' + count + ' images as ZIP');
    if (changed) {
      report.hidden = true;
      issues.replaceChildren();
    }
  };
}
