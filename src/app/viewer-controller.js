import { processingClient } from '../services/processing-client.js';
import { collectDroppedImages, describeDroppedImages, isSupportedImage } from '../services/image-files.js';
import { getReferenceNits, hasAbsoluteLuminance } from '../color/luminance.js';
import { formatDecodedInfo } from '../ui/image-metadata.js';
import { initGallery } from '../ui/gallery.js';
import { createLatestOperationManager } from './latest-operation.js';

const EXAMPLES_BASE_PATH = import.meta.env.VITE_EXAMPLES_BASE_PATH;

export function initViewer({ state, notifications, commitImage, onImage }) {
  const get = (id) => document.getElementById(id);
  const welcome = get('welcome');
  const input = get('file-input');
  const folderInput = get('folder-input');
  const loading = createLatestOperationManager();
  const gallery = initGallery({
    select(index) {
      runLoad(async (request) => {
        const finish = gallery.begin(index);
        let errorMessage;
        try {
          await open(state.files, index, request);
        } catch (error) {
          if (request.isCurrent()) errorMessage = error.message;
          throw error;
        } finally {
          finish(errorMessage);
        }
      });
    }
  });

  function refreshMetadata() {
    const image = state.image;
    if (!image) return;
    const ref = getReferenceNits({ ...state.grade, luminanceUnit: image.luminanceUnit });
    const peak = get('meta-peak-nits');
    peak.hidden = !image.decodedHDR;
    if (peak.hidden) return;
    const strong = document.createElement('strong');
    strong.textContent = Math.round(image.maxLuminance * ref) + ' nits';
    peak.replaceChildren(hasAbsoluteLuminance(image) ? ' · Peak ' : ' · Estimated peak ', strong);
    peak.title = 'Linear reference white = ' + ref + ' nits';
  }

  async function open(files, index, request) {
    const file = files[index];
    const decoded = await processingClient.decodeImage(file, { signal: request.signal });
    request.signal.throwIfAborted();
    const info = formatDecodedInfo(file.name, decoded);
    const image = { ...decoded, name: file.name, sourceHDRKnown: info.sourceHDRKnown };
    commitImage(image, (ready) => { state.image = ready; });
    const changed = files !== state.files;
    if (changed) {
      state.files = files;
      gallery.setFiles(files);
    }
    const focusPreview = welcome.contains(document.activeElement);
    welcome.hidden = true;
    get('workspace').hidden = get('settings').hidden = false;
    gallery.commit(index);
    get('meta-name').textContent = image.name;
    get('meta-format').textContent = info.format;
    get('meta-resolution').textContent = image.width + ' × ' + image.height + ' px';
    get('meta-depth').textContent = info.depth;
    const warnings = get('meta-warnings');
    warnings.hidden = !image.warnings.length;
    warnings.textContent = image.warnings.join(' ');
    refreshMetadata();
    onImage(image, changed);
    if (focusPreview) {
      const canvas = get('hdr-canvas');
      (canvas.hidden ? get('meta-name') : canvas).focus({ preventScroll: true });
    }
  }

  async function runLoad(operation) {
    if (get('export-dialog').open) return;
    const request = loading.begin();
    const finish = notifications.begin('Opening image…');
    get('export').inert = true;
    try {
      await operation(request);
    } catch (error) {
      if (request.isCurrent()) notifications.show('Could not open image. ' + error.message, 'error');
    } finally {
      finish();
      if (loading.finish(request)) get('export').inert = false;
    }
  }

  async function loadFiles(selection, request) {
    // Let the decoder recognize an explicitly opened image with an unusual filename.
    const files = selection.files.length === 1 ? selection.files : selection.files.filter(isSupportedImage);
    const note = describeDroppedImages(selection);
    if (!files.length) throw new Error(note || 'No supported images found.');
    // Commit the new list only when a file can actually be displayed.
    for (const [index, file] of files.entries()) {
      try {
        await open(files, index, request);
      } catch (error) {
        if (!request.isCurrent() || index === files.length - 1) throw error;
        continue;
      }
      if (index) notifications.show('Skipped unreadable files. Showing ' + file.name + '.', 'warning');
      if (note) notifications.show(note, 'warning');
      return;
    }
  }

  async function initExamples() {
    if (!EXAMPLES_BASE_PATH) return;
    const select = get('select-example-scene');
    try {
      const response = await fetch(EXAMPLES_BASE_PATH + 'examples.json');
      if (!response.ok) return;
      const examples = await response.json();
      if (!examples.length) return;
      select.replaceChildren(new Option('Try an example…', ''), ...examples.map((scene) =>
        new Option(scene.name, scene.filename)));
      select.hidden = false;
      select.addEventListener('change', () => {
        const name = select.value;
        if (!name) return;
        select.value = '';
        runLoad(async (request) => {
          const result = await fetch(EXAMPLES_BASE_PATH + name, { signal: request.signal });
          if (!result.ok) throw new Error('Example download failed.');
          await open([new File([await result.blob()], name)], 0, request);
        });
      });
    } catch { /* The example dataset is optional. */ }
  }

  get('dropzone').addEventListener('click', () => input.click());
  get('btn-select-files').addEventListener('click', () => input.click());
  get('btn-select-folder').addEventListener('click', () => folderInput.click());
  for (const element of [input, folderInput]) {
    element.addEventListener('change', () => {
      const files = Array.from(element.files);
      element.value = '';
      if (files.length) runLoad((request) => loadFiles({ files }, request));
    });
  }
  window.addEventListener('dragover', (event) => {
    event.preventDefault();
    document.body.classList.add('dragover');
  });
  window.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) document.body.classList.remove('dragover');
  });
  window.addEventListener('drop', (event) => {
    event.preventDefault();
    document.body.classList.remove('dragover');
    runLoad(async (request) => {
      const selection = await collectDroppedImages(event.dataTransfer, { signal: request.signal });
      await loadFiles(selection, request);
    });
  });
  initExamples();
  return { refreshMetadata };
}
