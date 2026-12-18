const supportedExtensions = new Set(['jxr', 'wdp', 'hdp', 'exr', 'hdr', 'rgbe', 'avif', 'avifs', 'png', 'jpg', 'jpeg', 'webp']);
const MAX_DROPPED_IMAGES = 300;

export function isSupportedImage(file) {
  const extension = file.name?.split('.').pop().toLowerCase();
  return supportedExtensions.has(extension);
}

export function filenameStem(name) {
  return name.replace(/\.[^/.]+$/, '');
}

export async function collectDroppedImages(transfer, { signal } = {}) {
  const entries = Array.from(transfer.items || [], (item) => item.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return { files: Array.from(transfer.files), truncated: false, skipped: 0 };

  const files = [];
  let truncated = false;
  let skipped = 0;
  async function visit(entry) {
    signal?.throwIfAborted();
    if (entry.isFile) {
      if (!isSupportedImage(entry)) return;
      if (files.length === MAX_DROPPED_IMAGES) {
        truncated = true;
        return;
      }
      try {
        const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
        signal?.throwIfAborted();
        files.push(file);
      } catch (error) {
        if (signal?.aborted) throw error;
        skipped++;
      }
      return;
    }
    if (!entry.isDirectory || entry.name.startsWith('.')) return;
    const reader = entry.createReader();
    try {
      while (!truncated) {
        const children = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        signal?.throwIfAborted();
        if (!children.length) return;
        for (const child of children) {
          await visit(child);
          if (truncated) break;
        }
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      skipped++;
    }
  }
  for (const entry of entries) {
    await visit(entry);
    if (truncated) break;
  }
  return { files, truncated, skipped };
}

export function describeDroppedImages({ truncated, skipped }) {
  if (truncated) return `Only the first ${MAX_DROPPED_IMAGES} supported images were added.`;
  if (skipped) return `${skipped} file or folder entries could not be opened.`;
  return '';
}
