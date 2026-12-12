import { syncCompressionQualityControl } from './accessibility.js';

export function initExportControls(prefix = '') {
  const get = (id) => document.getElementById(prefix + id);
  const format = get('select-export-format');
  const quality = get('slider-jpeg-quality');
  const qualityValue = get('val-jpeg-quality');
  const group = get('jpeg-quality-group');
  const label = document.querySelector(`label[for="${quality.id}"]`);
  const alpha = get('select-export-alpha-mode');
  const pixelMode = get('select-export-pixel-mode');

  const sync = () => syncCompressionQualityControl(format.value, group, label);
  format.addEventListener('change', sync);
  quality.addEventListener('input', () => { qualityValue.textContent = `${quality.value}%`; });
  sync();
  return {
    read() {
      return { format: format.value, quality: Number(quality.value) / 100, alphaMode: alpha.value, pixelMode: pixelMode.value };
    },
    setLocked(locked) {
      for (const control of [format, quality, alpha, pixelMode]) control.disabled = locked;
    }
  };
}

export function filenameStem(name) {
  return name.replace(/\.[^/.]+$/, '');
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
