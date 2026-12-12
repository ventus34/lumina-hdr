import { convertFileBlob } from '../services/export-image.js';
import { getExportFormat } from '../services/encode-canonical.js';
import { collectDroppedImages, describeDroppedImages, isSupportedImage } from '../services/image-files.js';
import { downloadBlob, filenameStem, initExportControls } from '../ui/export-controls.js';

const LABELS = {
  pending: 'Queued', processing: 'Processing…', success: 'Completed',
  warning: 'Completed with warning', error: 'Failed', cancelled: 'Cancelled'
};

function reserveDownloadName(stem, extension, used) {
  let name = `${stem}.${extension}`;
  for (let copy = 2; used.has(name.toLowerCase()); copy++) name = `${stem} (${copy}).${extension}`;
  used.add(name.toLowerCase());
  return name;
}

export function initBatch({ getOptions, notify }) {
  const get = (id) => document.getElementById(id);
  const dropzone = get('batch-dropzone');
  const list = get('batch-list-container');
  const table = get('batch-table-body');
  const title = get('batch-status-title');
  const summary = get('batch-progress-subtitle');
  const percentage = get('batch-percentage');
  const bar = get('batch-progress-bar');
  const preset = get('batch-select-preset');
  const suffix = get('batch-input-suffix');
  const start = get('btn-batch-start');
  const cancel = get('btn-batch-cancel');
  const clear = get('btn-batch-clear');
  const fileInput = get('batch-file-input');
  const folderInput = get('batch-folder-input');
  const chooseFiles = get('btn-batch-select-files');
  const chooseFolder = get('btn-batch-select-folder');
  const addFilesButton = get('btn-batch-add-files');
  const addFolderButton = get('btn-batch-add-folder');
  const exportControls = initExportControls('batch-');

  const items = new Map();
  const counts = Object.fromEntries(Object.keys(LABELS).map((status) => [status, 0]));
  let active;
  let dropRequest;

  function report() {
    const total = items.size;
    dropzone.style.display = total ? 'none' : 'flex';
    list.style.display = total ? 'flex' : 'none';
    summary.textContent = `${total} file(s) queued · ${counts.success} done · ${counts.warning} with warnings · ${counts.error} failed · ${counts.cancelled} cancelled · ${counts.pending} pending`;
    const done = counts.success + counts.warning + counts.error;
    const value = total ? Math.round((done / total) * 100) : 0;
    percentage.textContent = `${value}%`;
    percentage.setAttribute('aria-valuenow', value);
    percentage.setAttribute('aria-valuetext', `${done} of ${total} files processed`);
    bar.style.width = `${value}%`;
  }

  function setStatus(item, status, detail = '') {
    counts[item.status]--;
    counts[status]++;
    item.status = status;
    item.badge.textContent = LABELS[status];
    item.badge.className = `badge badge-${status}`;
    item.badge.title = detail;
    item.detail.textContent = detail;
    item.detail.hidden = !detail;
  }

  function setLocked(locked) {
    exportControls.setLocked(locked);
    for (const element of [preset, suffix, start, clear, chooseFiles, chooseFolder, addFilesButton, addFolderButton]) {
      element.disabled = locked;
    }
    cancel.hidden = !locked;
    cancel.disabled = !locked;
    start.textContent = locked ? 'Processing…' : 'Start Batch Processing';
    for (const item of items.values()) item.remove.disabled = locked;
  }

  function renumber() {
    let index = 0;
    for (const item of items.values()) item.row.cells[0].textContent = String(++index);
  }

  function add(files) {
    if (active) return 0;
    const fragment = document.createDocumentFragment();
    let added = 0;
    for (const file of files) {
      if (!isSupportedImage(file) || items.has(file)) continue;
      const row = document.createElement('tr');
      const number = row.insertCell();
      number.className = 'batch-row-secondary';
      number.textContent = String(items.size + 1);
      const name = row.insertCell();
      name.className = 'batch-row-name';
      name.textContent = file.name;
      name.title = file.name;
      const extension = row.insertCell();
      extension.className = 'batch-row-secondary';
      extension.textContent = file.name.split('.').pop().toUpperCase();
      const size = row.insertCell();
      size.className = 'batch-row-secondary';
      size.textContent = `${(file.size / (1024 * 1024)).toFixed(2)} MiB`;
      const badge = document.createElement('span');
      const detail = document.createElement('small');
      detail.className = 'batch-row-detail';
      const cell = row.insertCell();
      cell.append(badge, detail);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn-remove-row';
      remove.textContent = '×';
      remove.setAttribute('aria-label', `Remove ${file.name}`);
      row.insertCell().append(remove);
      const item = { file, row, remove, badge, detail, status: 'pending' };
      items.set(file, item);
      counts.pending++;
      setStatus(item, 'pending');
      remove.addEventListener('click', () => {
        if (active) return;
        counts[item.status]--;
        items.delete(file);
        row.remove();
        renumber();
        report();
      });
      fragment.append(row);
      added++;
    }
    table.append(fragment);
    if (added) {
      title.textContent = 'Ready to Process';
      report();
    }
    return added;
  }

  async function processBatch() {
    if (active) return;
    if (!items.size) {
      notify('Queue is empty. Load files first.', 'warning');
      return;
    }
    dropRequest?.abort();
    const snapshot = [...items.values()];
    const options = getOptions();
    const request = exportControls.read();
    const { extension } = getExportFormat(request.format);
    const outputSuffix = suffix.value;
    const filenames = new Set();
    const controller = new AbortController();
    active = controller;
    setLocked(true);
    title.textContent = 'Processing files…';
    for (const item of snapshot) setStatus(item, 'pending');
    report();

    try {
      for (const item of snapshot) {
        if (controller.signal.aborted) break;
        setStatus(item, 'processing');
        try {
          const { blob, warnings } = await convertFileBlob(item.file, options, { ...request, signal: controller.signal });
          controller.signal.throwIfAborted();
          downloadBlob(blob, reserveDownloadName(filenameStem(item.file.name) + outputSuffix, extension, filenames));
          setStatus(item, warnings.length ? 'warning' : 'success', warnings.join(' '));
        } catch (error) {
          if (controller.signal.aborted) break;
          setStatus(item, 'error', error.message || 'Image conversion failed.');
        }
        report();
        // Let cancellation and progress updates run between small conversions.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    } finally {
      if (controller.signal.aborted) {
        for (const item of snapshot) {
          if (item.status === 'processing' || item.status === 'pending') setStatus(item, 'cancelled');
        }
      }
      active = null;
      setLocked(false);
      report();
      title.textContent = controller.signal.aborted ? 'Processing Cancelled' : 'Processing Completed';
      const type = controller.signal.aborted || counts.warning || counts.error ? 'warning' : 'success';
      notify(`${title.textContent}. ${counts.success} completed, ${counts.warning} with warnings, ${counts.error} failed.`, type);
    }
  }

  function addSelection(files, note = '') {
    const added = add(files);
    if (note) notify(note, 'warning');
    else if (added) notify(`Added ${added} file(s) to the batch queue.`);
    else notify('No supported images were added.', 'warning');
  }

  for (const [button, input] of [[chooseFiles, fileInput], [chooseFolder, folderInput], [addFilesButton, fileInput], [addFolderButton, folderInput]]) {
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!active) input.click();
    });
  }
  dropzone.addEventListener('click', (event) => {
    if (!active && !event.target.closest('input')) fileInput.click();
  });
  for (const input of [fileInput, folderInput]) {
    input.addEventListener('change', () => {
      const files = Array.from(input.files);
      input.value = '';
      if (files.length && !active) addSelection(files);
    });
  }
  for (const zone of [dropzone, list]) {
    zone.addEventListener('dragover', (event) => {
      event.preventDefault();
      if (!active) zone.classList.add('dragover');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
    zone.addEventListener('drop', async (event) => {
      event.preventDefault();
      zone.classList.remove('dragover');
      if (active) return;
      dropRequest?.abort();
      const controller = new AbortController();
      dropRequest = controller;
      try {
        const selection = await collectDroppedImages(event.dataTransfer, { signal: controller.signal });
        if (!controller.signal.aborted) addSelection(selection.files, describeDroppedImages(selection));
      } catch {
        if (!controller.signal.aborted) notify('Could not read the dropped files.', 'error');
      } finally {
        if (dropRequest === controller) dropRequest = null;
      }
    });
  }
  start.addEventListener('click', () => {
    processBatch().catch((error) => notify(`Batch failed. ${error.message}`, 'error'));
  });
  cancel.addEventListener('click', () => {
    if (!active) return;
    title.textContent = 'Cancelling…';
    cancel.disabled = true;
    active.abort();
  });
  clear.addEventListener('click', () => {
    if (active) return;
    dropRequest?.abort();
    for (const status of Object.keys(counts)) counts[status] = 0;
    items.clear();
    table.replaceChildren();
    title.textContent = 'Ready to Process';
    report();
  });
  setLocked(false);
  report();
}
