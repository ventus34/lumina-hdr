import { generateSyntheticHDR } from '../synthetic.js';
import { processingClient } from '../services/processing-client.js';
import { canonicalizeImage } from '../services/image.js';
import { collectDroppedImages, describeDroppedImages, isSupportedImage } from '../services/image-files.js';
import { getReferenceNits } from '../color/luminance.js';
import { formatDecodedInfo } from '../ui/image-metadata.js';
import { initGallery } from '../ui/gallery.js';
import { createLatestOperationManager } from './latest-operation.js';

const EXAMPLES_BASE_PATH = import.meta.env.VITE_EXAMPLES_BASE_PATH ?? (import.meta.env.DEV ? 'docs/examples/' : 'examples/');
const PATTERNS = {
  cosmic: ['Procedural_Test_HDR.hdr', 'Synthetic HDR (Cosmic)'],
  macbeth: ['Calibration_Macbeth_HDR.hdr', 'Synthetic HDR (Macbeth & Calibration)'],
  landscape: ['Sunset_Landscape_HDR.hdr', 'Synthetic HDR (Landscape)'],
  neon: ['Neon_Cyberpunk_HDR.hdr', 'Synthetic HDR (Neon)'],
  radial: ['Radial_Test_Pattern_HDR.hdr', 'Synthetic HDR (Radial)']
};

export function initViewer({ state, notifications, commitImage, onImage, onGalleryVisibility }) {
  const get = (id) => document.getElementById(id);
  const dropzone = get('dropzone');
  const input = get('file-input');
  const folderInput = get('folder-input');
  const exampleSelect = get('select-example-scene');
  const exampleDetails = get('example-details');
  const exampleTags = get('example-game-tags');
  const loading = createLatestOperationManager();
  let endLoad = () => {};
  let examples = [];
  let committedExample = '';
  const gallery = initGallery({
    select: (index) => runLoad('Loading gallery image…', (request) => loadGalleryImage(index, request)),
    onVisibilityChange: onGalleryVisibility,
    viewerIsActive: () => get('view-viewer').classList.contains('active')
  });

  function showExample(id) {
    committedExample = id;
    const example = id === '' ? null : examples[id];
    exampleSelect.value = id;
    exampleDetails.style.display = example ? 'flex' : 'none';
    if (!example) return;
    get('example-game-title').textContent = example.game;
    const desc = { native: 'Native HDR Support', renodx: 'HDR enabled via RenoDX Mod', rtx: 'HDR added via NVIDIA RTX HDR' };
    get('example-game-desc').textContent = desc[example.type] || `Source: ${example.source}`;
    exampleTags.replaceChildren(...(example.tags || []).map((tag) => {
      const pill = document.createElement('span');
      pill.className = `example-tag tag-${tag.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
      pill.textContent = tag;
      return pill;
    }));
  }

  function refreshMetadata() {
    const image = state.image;
    if (!image) return;
    const ref = getReferenceNits({ ...state.grade, luminanceUnit: image.luminanceUnit });
    const strong = document.createElement('strong');
    strong.textContent = `${Math.round(image.maxLuminance * ref)} nits`;
    const scale = document.createElement('small');
    scale.textContent = image.luminanceUnit === 'scRGB-80-nit' ? 'scRGB 1.0 = 80 nits' : 'Relative linear RGB';
    if (image.sourceHDR && !image.decodedHDR) scale.textContent += ' · HDR source decoded to SDR';
    get('meta-peak-nits').replaceChildren(strong, ` (reference = ${ref} nits)`, document.createElement('br'), scale);
  }

  function publish(name, decoded, { example = '', galleryIndex = -1, metadata = {} } = {}) {
    const info = { ...formatDecodedInfo(name, decoded), ...metadata };
    const image = { ...decoded, name, sourceHDRKnown: info.sourceHDRKnown };
    commitImage(image, (ready) => { state.image = ready; });
    if (galleryIndex >= 0) gallery.commit(galleryIndex);
    else gallery.clear();
    showExample(example);
    get('metadata-empty').style.display = 'none';
    get('metadata-details').style.display = 'grid';
    get('meta-name').textContent = name;
    get('meta-format').textContent = info.format;
    get('meta-resolution').textContent = `${image.width} × ${image.height} px`;
    get('meta-depth').textContent = info.depth;
    get('meta-channels').textContent = '4 (RGBA)';
    const warnings = get('meta-warnings');
    warnings.hidden = !image.warnings.length;
    warnings.textContent = image.warnings.join(' ');
    refreshMetadata();
    onImage(image);
  }

  async function runLoad(label, operation) {
    endLoad();
    const request = loading.begin();
    const finish = notifications.begin(label);
    endLoad = finish;
    try {
      await operation(request);
    } catch (error) {
      if (error?.name !== 'AbortError' && request.isCurrent()) {
        exampleSelect.value = committedExample;
        notifications.show(`Error loading: ${error.message}`, 'error');
      }
    } finally {
      if (loading.finish(request)) finish();
    }
  }

  async function loadGalleryImage(index, request) {
    const file = gallery.fileAt(index);
    if (!file) return;
    const completeAttempt = gallery.begin(index);
    let errorMessage;
    try {
      const decoded = await processingClient.decodeImage(file, { signal: request.signal });
      if (!request.isCurrent()) return;
      publish(file.name, decoded, { galleryIndex: index });
      showLoaded(file.name, decoded.warnings);
    } catch (error) {
      if (request.isCurrent()) errorMessage = error.message;
      throw error;
    } finally {
      completeAttempt(errorMessage);
    }
  }

  const showLoaded = (name, warnings) => {
    if (warnings.length) notifications.show(`Loaded ${name}. ${warnings.join(' ')}`, 'warning');
    else notifications.show(`Loaded ${name}.`);
  };

  async function loadFiles(files, request, useGallery, note = '') {
    if (!request.isCurrent()) return;
    const supported = files.filter(isSupportedImage);
    if (!supported.length) {
      if (files.length === 1 && !useGallery) supported.push(files[0]);
      else {
        notifications.show(note || 'No supported image files found.', 'warning');
        return;
      }
    }
    if (useGallery || supported.length > 1) {
      gallery.setFiles(supported);
      await loadGalleryImage(0, request);
    } else {
      const file = supported[0];
      const decoded = await processingClient.decodeImage(file, { signal: request.signal });
      if (!request.isCurrent()) return;
      publish(file.name, decoded);
      showLoaded(file.name, decoded.warnings);
    }
    if (note && request.isCurrent()) notifications.show(note, 'warning');
  }

  function loadSynthetic() {
    const pattern = get('select-synthetic-pattern').value;
    const [name, format] = PATTERNS[pattern] || PATTERNS.cosmic;
    return runLoad('Generating HDR scene…', async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (!request.isCurrent()) return;
      const decoded = canonicalizeImage({
        ...generateSyntheticHDR(1024, 768, pattern),
        sourceHDR: true, decodedHDR: true, luminanceUnit: 'relative'
      });
      publish(name, decoded, { metadata: { format, depth: '32-bit Float (HDR)' } });
    });
  }

  async function initExamples() {
    if (!EXAMPLES_BASE_PATH) {
      exampleSelect.disabled = true;
      exampleSelect.replaceChildren(new Option('Examples are unavailable in this build', ''));
      return;
    }
    try {
      const response = await fetch(`${EXAMPLES_BASE_PATH}examples.json`);
      if (!response.ok) throw new Error('Failed to fetch examples list.');
      examples = await response.json();
      const placeholder = new Option('Select an example game scene…', '', true, true);
      placeholder.disabled = true;
      exampleSelect.replaceChildren(placeholder, ...examples.map((scene, index) =>
        new Option(`${scene.game} - ${scene.name.split(' - ').pop()}`, index)));
    } catch {
      exampleSelect.disabled = true;
      exampleSelect.replaceChildren(new Option('Examples could not be loaded', ''));
    }
  }

  get('btn-synthetic').addEventListener('click', () => {
    get('btn-tab-viewer').click();
    loadSynthetic();
  });
  exampleSelect.addEventListener('change', () => {
    const id = exampleSelect.value;
    const example = examples[id];
    if (!example) return;
    runLoad(`Loading example ${example.name}…`, async (request) => {
      const response = await fetch(`${EXAMPLES_BASE_PATH}${example.filename}`, { signal: request.signal });
      if (!response.ok) throw new Error(`Example failed to download (HTTP ${response.status}).`);
      const blob = await response.blob();
      const file = new File([blob], example.filename, { type: blob.type });
      const decoded = await processingClient.decodeImage(file, { signal: request.signal });
      if (!request.isCurrent()) return;
      publish(file.name, decoded, { example: id });
      showLoaded(example.name, decoded.warnings);
    });
  });

  dropzone.addEventListener('click', () => input.click());
  get('btn-select-files').addEventListener('click', () => input.click());
  get('btn-select-folder').addEventListener('click', () => folderInput.click());
  for (const element of [input, folderInput]) {
    element.addEventListener('change', () => {
      const files = Array.from(element.files);
      element.value = '';
      if (files.length) runLoad('Decoding image…', (request) => loadFiles(files, request, element === folderInput));
    });
  }
  dropzone.addEventListener('dragover', (event) => {
    event.preventDefault();
    dropzone.classList.add('dragover');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
  dropzone.addEventListener('drop', (event) => {
    event.preventDefault();
    dropzone.classList.remove('dragover');
    runLoad('Reading dropped files…', async (request) => {
      const selection = await collectDroppedImages(event.dataTransfer, { signal: request.signal });
      await loadFiles(selection.files, request, false, describeDroppedImages(selection));
    });
  });
  initExamples();
  return { loadSynthetic, refreshMetadata };
}
