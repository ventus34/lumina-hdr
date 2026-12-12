const THUMBNAIL_TYPES = new Set(['png', 'jpg', 'jpeg', 'webp', 'avif', 'avifs']);

export function initGallery({ select, onVisibilityChange, viewerIsActive }) {
  const bar = document.getElementById('gallery-bar');
  const track = document.getElementById('gallery-track');
  const toggle = document.getElementById('btn-toggle-gallery');
  const viewport = bar.closest('.viewport-container');
  let files = [];
  let rows = [];
  let activeIndex = -1;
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

  function setOpen(open) {
    bar.style.display = open ? 'flex' : 'none';
    viewport.classList.toggle('gallery-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    onVisibilityChange();
    if (open && activeIndex >= 0) rows[activeIndex].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function clear() {
    thumbnails?.disconnect();
    for (const img of objectUrls.keys()) removeThumbnail(img);
    files = [];
    rows = [];
    activeIndex = -1;
    navigationIndex = -1;
    track.replaceChildren();
    toggle.style.display = 'none';
    setOpen(false);
  }

  function setFiles(list) {
    clear();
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
    document.getElementById('gallery-count').textContent = `${files.length} files`;
    toggle.style.display = 'inline-flex';
    setOpen(true);
  }

  function navigate(step) {
    if (!files.length) return;
    select((navigationIndex + step + files.length) % files.length);
  }

  toggle.setAttribute('aria-controls', bar.id);
  toggle.addEventListener('click', () => setOpen(bar.style.display === 'none'));
  document.getElementById('btn-gallery-prev').addEventListener('click', () => navigate(-1));
  document.getElementById('btn-gallery-next').addEventListener('click', () => navigate(1));
  document.getElementById('btn-gallery-close').addEventListener('click', () => {
    setOpen(false);
    toggle.focus();
  });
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
    rows[next]?.focus();
    select(next);
  });
  window.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || !viewerIsActive() || bar.style.display === 'none' || files.length <= 1 ||
        event.altKey || event.ctrlKey || event.metaKey || event.target.isContentEditable ||
        event.target.closest?.('input, select, textarea, button, canvas')) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      navigate(direction[event.key]);
    }
  });

  return {
    clear,
    setFiles,
    fileAt: (index) => files[index],
    get length() { return files.length; },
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
      activeIndex = index;
      rows.forEach((row, i) => {
        const active = i === activeIndex;
        row.classList.toggle('active', active);
        row.setAttribute('aria-pressed', String(active));
        row.tabIndex = active ? 0 : -1;
      });
      if (bar.style.display !== 'none') rows[index].scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  };
}
