import { DEFAULT_GRADE } from './state.js';

const STORAGE_KEY = 'lumina_custom_presets';
const MODIFIED = 'modified';
const DEFAULT_ID = 'aces-filmic';
const BUILT_IN_PRESETS = new Map([
  [DEFAULT_ID, { name: 'ACES Filmic (Default)', options: DEFAULT_GRADE }],
  ['reinhard', { name: 'Reinhard Filmic', options: { ...DEFAULT_GRADE, toneMapper: 1 } }],
  ['hable', { name: 'Hable (Uncharted)', options: { ...DEFAULT_GRADE, toneMapper: 3 } }],
  ['lottes', { name: 'Lottes Filmic', options: { ...DEFAULT_GRADE, toneMapper: 4 } }],
  ['uchimura', { name: 'Uchimura (Gran Turismo)', options: { ...DEFAULT_GRADE, toneMapper: 5 } }],
  ['linear', { name: 'Linear (Bypass)', options: { ...DEFAULT_GRADE, toneMapper: 0, smartUpmix: false } }]
]);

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
  const batch = get('batch-select-preset');
  const customActions = get('custom-preset-actions');
  const nameInput = get('input-preset-name');
  const storage = {
    getItem: (key) => window.localStorage.getItem(key),
    setItem: (key, value) => window.localStorage.setItem(key, value)
  };
  const makeOptions = (presets) => Array.from(presets, ([id, preset]) => new Option(preset.name, id));
  const refresh = (selected = viewer.value) => {
    const prevBatch = batch.value;
    const custom = readCustomPresets(storage);
    for (const prefix of ['', 'batch-']) {
      const group = get(prefix + 'presets-custom');
      const options = makeOptions(custom);
      if (!options.length) {
        const empty = new Option('(None saved)');
        empty.disabled = true;
        options.push(empty);
      }
      group.replaceChildren(...options);
    }
    viewer.value = selected;
    if (!viewer.value) viewer.value = DEFAULT_ID;
    batch.value = prevBatch;
    if (!batch.value) batch.value = 'current';
    customActions.style.display = custom.has(viewer.value) ? 'flex' : 'none';
  };

  function apply(id) {
    const preset = BUILT_IN_PRESETS.get(id) || readCustomPresets(storage).get(id);
    if (!preset) return;
    Object.assign(grade, preset.options);
    onApply();
    viewer.querySelector(`option[value="${MODIFIED}"]`)?.remove();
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

  get('presets-default').replaceChildren(...makeOptions(BUILT_IN_PRESETS));
  get('batch-presets-default').replaceChildren(...makeOptions(BUILT_IN_PRESETS));
  refresh(DEFAULT_ID);
  viewer.addEventListener('change', () => apply(viewer.value));

  get('btn-save-preset').addEventListener('click', () => {
    const name = nameInput.value.trim();
    if (!name) {
      notify('Enter a name for the preset.', 'warning');
      return;
    }
    const custom = readCustomPresets(storage);
    const id = createPresetId(custom);
    custom.set(id, { name, options: normalizeGrade(grade) });
    if (!store(custom)) return;
    viewer.querySelector(`option[value="${MODIFIED}"]`)?.remove();
    refresh(id);
    nameInput.value = '';
    notify(`Saved preset “${name}”.`);
  });
  get('btn-delete-preset').addEventListener('click', () => {
    const custom = readCustomPresets(storage);
    const preset = custom.get(viewer.value);
    if (!preset) return;
    custom.delete(viewer.value);
    if (!store(custom)) return;
    apply(DEFAULT_ID);
    notify(`Deleted preset “${preset.name}”.`);
  });

  return {
    markModified() {
      if (!viewer.querySelector(`option[value="${MODIFIED}"]`)) viewer.prepend(new Option('Custom (modified)', MODIFIED));
      viewer.value = MODIFIED;
      customActions.style.display = 'none';
    },
    batchOptions() {
      const preset = BUILT_IN_PRESETS.get(batch.value) || readCustomPresets(storage).get(batch.value);
      return { ...(preset?.options ?? grade) };
    }
  };
}
