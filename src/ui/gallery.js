const THUMBNAIL_TYPES = new Set(['png', 'jpg', 'jpeg', 'webp', 'avif', 'avifs']);

export function initGallery({ select }) {
  const bar = document.getElementById('gallery-bar');
  const track = document.getElementById('gallery-track');
  let files = [];
  let rows = [];
  let navigationIndex = -1;
  const objectUrls = new Map();

  function removeThumbnail(img) {
    const url = objectUrls.get(img);
    if (!url) return;
    img.removeAttribute('src');
    URL.revokeObjectURL(url);
    objectUrls.delete(img);
  }
  const thumbnails = typeof IntersectionObserver === 'function' ? new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !track.contains(target)) removeThumbnail(target);
      else if (!objectUrls.has(target)) {
        const file = files[Number(target.dataset.index)];
        if (!file) continue;
        const url = URL.createObjectURL(file);
        objectUrls.set(target, url);
        target.src = url;
      }
    }
  }, { root: track }) : null;

  function clear() {
    thumbnails?.disconnect();
    for (const img of objectUrls.keys()) removeThumbnail(img);
    files = [];
    rows = [];
    navigationIndex = -1;
    track.replaceChildren();
    bar.hidden = true;
  }

  function setFiles(list) {
    clear();
    if (list.length < 2) return;
    files = list;
    const fragment = document.createDocumentFragment();
    for (const [index, file] of files.entries()) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'gallery-thumb-item';
      row.dataset.index = index;
      row.tabIndex = index === 0 ? 0 : -1;
      row.setAttribute('aria-label', `Open image ${file.name}`);
      row.setAttribute('aria-pressed', 'false');
      const wrapper = document.createElement('span');
      wrapper.className = 'gallery-thumb-img-wrapper';
      const extension = file.name.split('.').pop().toLowerCase();
      if (thumbnails && THUMBNAIL_TYPES.has(extension)) {
        const img = document.createElement('img');
        img.className = 'gallery-thumb-img';
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.dataset.index = index;
        wrapper.append(img);
      } else {
        const badge = document.createElement('span');
        badge.className = 'gallery-thumb-placeholder';
        badge.textContent = extension.toUpperCase();
        wrapper.append(badge);
      }
      const name = document.createElement('span');
      name.className = 'gallery-thumb-name';
      name.textContent = file.name;
      name.title = file.name;
      row.append(wrapper, name);
      row.addEventListener('click', () => select(index));
      fragment.append(row);
      rows.push(row);
    }
    track.append(fragment);
    track.querySelectorAll('img').forEach((img) => thumbnails?.observe(img));
    bar.hidden = false;
  }

  function navigate(step) {
    if (!files.length) return;
    select((navigationIndex + step + files.length) % files.length);
  }

  function reveal(row) {
    const trackBounds = track.getBoundingClientRect();
    const rowBounds = row.getBoundingClientRect();
    if (rowBounds.left < trackBounds.left) track.scrollLeft += rowBounds.left - trackBounds.left - 4;
    else if (rowBounds.right > trackBounds.right) track.scrollLeft += rowBounds.right - trackBounds.right + 4;
  }

  document.getElementById('btn-gallery-prev').addEventListener('click', () => navigate(-1));
  document.getElementById('btn-gallery-next').addEventListener('click', () => navigate(1));
  const direction = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 };
  track.addEventListener('keydown', (event) => {
    const index = Number(event.target.dataset.index);
    if (!Number.isInteger(index)) return;
    let next;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = files.length - 1;
    else if (direction[event.key]) next = Math.max(0, Math.min(files.length - 1, index + direction[event.key]));
    else return;
    event.preventDefault();
    const row = rows[next];
    row.focus({ preventScroll: true });
    reveal(row);
    select(next);
  });

  return {
    setFiles,
    begin(index) {
      navigationIndex = index;
      const row = rows[index];
      const attempt = Symbol('gallery load');
      row.attempt = attempt;
      row.setAttribute('aria-busy', 'true');
      row.classList.remove('failed');
      return (error) => {
        if (row.attempt !== attempt) return;
        row.removeAttribute('aria-busy');
        row.classList.toggle('failed', Boolean(error));
        row.title = error || '';
      };
    },
    commit(index) {
      if (bar.hidden) return;
      navigationIndex = index;
      rows.forEach((row, i) => {
        const active = i === index;
        row.classList.toggle('active', active);
        row.setAttribute('aria-pressed', String(active));
        row.tabIndex = active ? 0 : -1;
      });
      reveal(rows[index]);
    }
  };
}
