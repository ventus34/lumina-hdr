import { hasAbsoluteLuminance } from '../color/luminance.js';

const decimal = (n) => n.toFixed(2);
const signed = (n) => (n >= 0 ? '+' : '') + decimal(n);
const nits = (n) => n + ' nits';

export function initGradeControls(grade, onChange) {
  const get = (id) => document.getElementById(id);
  const operator = get('select-operator');
  const ranges = [];
  function range(parent, key, title, min, max, step, format = decimal) {
    const group = document.createElement('div');
    group.className = 'range';
    const label = document.createElement('label');
    label.textContent = title;
    const input = document.createElement('input');
    const output = document.createElement('output');
    Object.assign(input, { id: 'slider-' + key, type: 'range', min, max, step });
    label.htmlFor = input.id;
    output.htmlFor.add(input.id);
    group.append(label, output, input);
    get(parent).append(group);
    const sync = () => {
      input.value = grade[key];
      output.value = format(grade[key]);
    };
    ranges.push(sync);
    input.addEventListener('input', () => {
      grade[key] = Number(input.value);
      sync();
      onChange();
    });
  }

  range('basic-ranges', 'exposure', 'Exposure', -5, 5, 0.05, (n) => signed(n) + ' EV');
  range('basic-ranges', 'contrast', 'SDR contrast', 0.5, 2, 0.05);
  range('basic-ranges', 'saturation', 'Saturation', 0, 2, 0.05);
  range('advanced-ranges', 'highlights', 'Highlights', -1, 1, 0.05, signed);
  range('advanced-ranges', 'shadows', 'Shadows', -1, 1, 0.05, signed);
  range('advanced-ranges', 'temp', 'Temperature', -1, 1, 0.05, signed);
  range('advanced-ranges', 'tint', 'Tint', -1, 1, 0.05, signed);
  range('advanced-ranges', 'gamma', 'SDR gamma', 1, 3, 0.05);
  range('advanced-ranges', 'targetPeak', 'Peak brightness', 400, 4000, 10, nits);
  range('boost-range', 'sdrBoost', 'SDR boost', 1, 10, 0.1, (n) => n.toFixed(1) + '×');
  range('white-range', 'sdrWhite', 'Reference white', 80, 400, 1, nits);

  const switches = [['smartUpmix', get('checkbox-smart-upmix')], ['autoExposureCorrect', get('checkbox-auto-exposure')]];
  function sync() {
    operator.value = grade.toneMapper;
    ranges.forEach((update) => update());
    for (const [key, input] of switches) input.checked = grade[key];
  }
  operator.addEventListener('change', () => {
    grade.toneMapper = operator.value === 'auto' ? 'auto' : Number(operator.value);
    onChange();
  });
  for (const [key, input] of switches) {
    input.addEventListener('change', () => {
      grade[key] = input.checked;
      onChange();
    });
  }
  sync();
  return {
    sync,
    setImage(image) {
      get('sdr-settings').hidden = image.decodedHDR || hasAbsoluteLuminance(image);
      get('relative-settings').hidden = hasAbsoluteLuminance(image);
      operator.options[0].textContent = image.decodedHDR ? 'Auto · ACES Filmic' : 'Auto · Linear';
    }
  };
}
