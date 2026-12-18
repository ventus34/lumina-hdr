import { Zip, ZipPassThrough } from 'fflate';
import { getExportFormat } from './encode-canonical.js';
import { convertFileBlob } from './export-image.js';
import { filenameStem } from './image-files.js';

function reserveName(file, extension, used) {
  const stem = filenameStem(file.name).replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '') || 'image';
  let name = stem + '.' + extension;
  for (let copy = 2; used.has(name.toLowerCase()); copy++) name = stem + ' (' + copy + ').' + extension;
  used.add(name.toLowerCase());
  return name;
}

/** Convert sequentially and store already encoded images without recompressing them. */
export async function exportArchive(files, grade, request, onProgress) {
  const { signal } = request;
  const { extension } = getExportFormat(request.format);
  const names = new Set();
  const issues = [];
  const parts = [];
  let size = 0;
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    size += chunk.length;
    if (size >= 2 ** 32) throw new Error('ZIP exceeds 4 GiB. Select fewer files.');
    parts.push(new Blob([chunk]));
  });
  for (const [index, file] of files.entries()) {
    signal.throwIfAborted();
    onProgress(index + 1, file.name);
    let result;
    try {
      result = await convertFileBlob(file, grade, request);
      if (!result.blob.size) throw new Error('The encoder returned an empty image.');
    } catch (error) {
      signal.throwIfAborted();
      issues.push(file.name + ' — skipped. ' + error.message);
      continue;
    }
    signal.throwIfAborted();
    if (result.warnings.length) issues.push(file.name + ' — ' + result.warnings.join(' '));
    if (names.size >= 65534) throw new Error('Too many files for one ZIP. Select fewer files.');
    const entry = new ZipPassThrough(reserveName(file, extension, names));
    zip.add(entry);
    const { blob } = result;
    const step = 1024 * 1024;
    for (let offset = 0; offset < blob.size; offset += step) {
      const bytes = await blob.slice(offset, offset + step).arrayBuffer();
      signal.throwIfAborted();
      entry.push(new Uint8Array(bytes), offset + step >= blob.size);
    }
  }
  if (!names.size) return { blob: null, count: 0, issues };
  zip.end();
  return { blob: new Blob(parts, { type: 'application/zip' }), count: names.size, issues };
}
