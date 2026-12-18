import { DEFAULT_GRADE } from './state.js';

const STORAGE_KEY = 'lumina_custom_presets';
const RANGES = {
  exposure: [-5, 5], gamma: [1, 3], contrast: [0.5, 2], sdrBoost: [1, 10],
  sdrWhite: [80, 400], targetPeak: [400, 4000], saturation: [0, 2],
  highlights: [-1, 1], shadows: [-1, 1], temp: [-1, 1], tint: [-1, 1]
};

export function normalizeGrade(existing) {
  const grade = { ...DEFAULT_GRADE };
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    if (Number.isFinite(existing?.[key])) grade[key] = Math.min(max, Math.max(min, existing[key]));
  }
  for (const key of ['smartUpmix', 'autoExposureCorrect']) {
    if (typeof existing?.[key] === 'boolean') grade[key] = existing[key];
  }
  if ([0, 1, 2, 3, 4, 5].includes(existing?.toneMapper)) grade.toneMapper = existing.toneMapper;
  return grade;
}

export function readCustomPresets(storage) {
  try {
    const data = JSON.parse(storage.getItem(STORAGE_KEY));
    if (!data || typeof data !== 'object' || Array.isArray(data)) return new Map();
    const entries = Object.entries(data).filter(([id, preset]) =>
      id.startsWith('custom-') && typeof preset?.name === 'string' && preset.name.trim() && typeof preset.options === 'object');
    return new Map(entries.map(([id, preset]) => [id, { name: preset.name, options: normalizeGrade(preset.options) }]));
  } catch {
    return new Map();
  }
}

function createPresetId(presets) {
  let index = 1;
  while (presets.has(`custom-preset-${index}`)) index++;
  return `custom-preset-${index}`;
}

export function initPresets({ grade, onApply, notify }) {
  const get = (id) => document.getElementById(id);
  const viewer = get('select-preset');
  const nameInput = get('input-preset-name');
  const storage = {
    getItem: (key) => window.localStorage.getItem(key),
    setItem: (key, value) => window.localStorage.setItem(key, value)
  };
  const remove = get('btn-delete-preset');
  const refresh = (selected = '') => {
    const custom = readCustomPresets(storage);
    const placeholder = new Option(custom.size ? 'Apply saved settings…' : 'No saved settings', '');
    placeholder.disabled = true;
    viewer.replaceChildren(placeholder, ...Array.from(custom, ([id, preset]) => new Option(preset.name, id)));
    viewer.value = selected;
    viewer.disabled = !custom.size;
    remove.disabled = !custom.has(selected);
  };

  function apply(options, id) {
    Object.assign(grade, options);
    onApply();
    refresh(id);
  }

  function store(presets) {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(presets)));
      return true;
    } catch (error) {
      console.error('Unable to write custom presets:', error);
      notify('Could not update saved presets. Browser storage may be full or unavailable.', 'error');
      return false;
    }
  }

  refresh();
  viewer.addEventListener('change', () => {
    const preset = readCustomPresets(storage).get(viewer.value);
    if (preset) apply(preset.options, viewer.value);
  });
  get('reset-grade').addEventListener('click', () => apply(DEFAULT_GRADE));

  get('save-preset').addEventListener('submit', (event) => {
    event.preventDefault();
    const name = nameInput.value.trim();
    if (!name) {
      notify('Enter a name for the preset.', 'warning');
      return;
    }
    const custom = readCustomPresets(storage);
    const id = createPresetId(custom);
    custom.set(id, { name, options: normalizeGrade(grade) });
    if (!store(custom)) return;
    refresh(id);
    nameInput.value = '';
    notify(`Saved preset “${name}”.`);
  });
  remove.addEventListener('click', () => {
    const custom = readCustomPresets(storage);
    const preset = custom.get(viewer.value);
    if (!preset) return;
    custom.delete(viewer.value);
    if (!store(custom)) return;
    refresh();
    notify(`Deleted preset “${preset.name}”.`);
  });

  return {
    markModified() {
      viewer.value = '';
      remove.disabled = true;
    }
  };
}
