import { getExportFormat } from '../services/encode-canonical.js';

/** Synchronize alpha choices with a format that may not contain transparency. */
export function createAlphaModeSynchronizer(formatSelect, alphaSelect, note) {
  const preserveOption = alphaSelect.querySelector('option[value="preserve"]');
  let savedMode = alphaSelect.value;
  let supportsAlpha = true;

  return () => {
    const nextSupportsAlpha = !['jpeg', 'hdr'].includes(formatSelect.value);
    if (supportsAlpha && !nextSupportsAlpha) savedMode = alphaSelect.value;
    if (!supportsAlpha && nextSupportsAlpha) alphaSelect.value = savedMode;
    supportsAlpha = nextSupportsAlpha;
    if (preserveOption) preserveOption.disabled = !supportsAlpha;
    if (!supportsAlpha && alphaSelect.value === 'preserve') alphaSelect.value = 'flatten';

    note.hidden = supportsAlpha;
    if (supportsAlpha) alphaSelect.removeAttribute('aria-describedby');
    else alphaSelect.setAttribute('aria-describedby', note.id);
    note.textContent = alphaSelect.value === 'opaque'
      ? 'This format has no transparency. Pixel colors are kept and transparency is ignored.'
      : 'This format has no transparency. Transparent pixels are flattened on white.';
  };
}

/** Show and label the compression quality slider for lossy formats (JPEG, WebP). */
export function syncCompressionQualityControl(format, group, labelEl) {
  const lossy = format === 'jpeg' || format === 'webp';
  if (group) group.hidden = !lossy;
  if (lossy && labelEl) {
    labelEl.textContent = format === 'webp' ? 'WebP Quality' : 'JPEG Quality';
  }
}

/** Disable the original-pixels choice except for Radiance HDR output. */
export function createPixelModeSynchronizer(formatSelect, pixelModeSelect, group) {
  const originalOption = pixelModeSelect.querySelector('option[value="original"]');
  return () => {
    const radianceSelected = formatSelect.value === 'hdr';
    group.hidden = !radianceSelected;
    if (originalOption) originalOption.disabled = !radianceSelected;
    if (!radianceSelected) pixelModeSelect.value = 'processed';
  };
}

export function initExportControls() {
  const get = (id) => document.getElementById(id);
  const format = get('select-export-format');
  const quality = get('slider-jpeg-quality');
  const alpha = get('select-export-alpha-mode');
  const pixelMode = get('select-export-pixel-mode');
  const hint = get('export-hint');
  const options = get('export-options');
  const qualityGroup = get('jpeg-quality-group');
  const qualityLabel = document.querySelector('label[for="slider-jpeg-quality"]');
  const alphaGroup = get('alpha-group');
  const pixelGroup = get('export-pixel-mode-group');
  const syncAlpha = createAlphaModeSynchronizer(format, alpha, get('alpha-note'));
  const syncPixels = createPixelModeSynchronizer(format, pixelMode, pixelGroup);
  function sync() {
    syncAlpha();
    syncPixels();
    syncCompressionQualityControl(format.value, qualityGroup, qualityLabel);
    options.hidden = qualityGroup.hidden && alphaGroup.hidden && pixelGroup.hidden;
    if (options.hidden) options.open = false;
    hint.hidden = getExportFormat(format.value).type !== 'hdr';
    if (hint.hidden) hint.textContent = '';
    else if (pixelMode.value === 'original') hint.textContent = 'Original pixels bypass all adjustments.';
    else hint.textContent = 'Tone mapping, contrast and gamma apply to SDR output.';
  }
  format.addEventListener('change', sync);
  pixelMode.addEventListener('change', sync);
  alpha.addEventListener('change', syncAlpha);
  quality.addEventListener('input', () => { get('val-jpeg-quality').value = quality.value + '%'; });
  sync();
  return {
    setImage(image, count) {
      alphaGroup.hidden = image.alpha === 'opaque' && count === 1;
      sync();
    },
    read() {
      return { format: format.value, quality: Number(quality.value) / 100, alphaMode: alpha.value, pixelMode: pixelMode.value };
    }
  };
}

export function downloadBlob(blob, name) {
  if (!(blob instanceof Blob) || !blob.size) throw new TypeError('Cannot download an empty export.');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  try {
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
