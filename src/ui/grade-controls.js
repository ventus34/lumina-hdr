import { OPERATOR_DETAILS } from './operator-details.js';

const decimal = (n) => n.toFixed(2);
const signed = (n) => (n >= 0 ? '+' : '') + decimal(n);

export function initGradeControls(grade, onChange) {
  const get = (id) => document.getElementById(id);
  const operator = get('select-operator');
  const ranges = [
    ['exposure', 'exposure', signed],
    ['gamma', 'gamma', decimal],
    ['contrast', 'contrast', decimal],
    ['sdrBoost', 'sdr-boost', (n) => `${decimal(n)}×`],
    ['saturation', 'saturation', decimal],
    ['highlights', 'highlights', signed],
    ['shadows', 'shadows', signed],
    ['temp', 'color-temp', signed],
    ['tint', 'color-tint', signed]
  ].map(([key, id, label]) => ({ key, input: get('slider-' + id), value: get('val-' + id), label }));
  const calibrations = [['sdrWhite', 'sdr-white'], ['targetPeak', 'target-peak']].map(([key, id]) => ({
    key, select: get('select-' + id), slider: get('slider-' + id), value: get('val-' + id), group: get('group-custom-' + id)
  }));
  const switches = [['smartUpmix', get('checkbox-smart-upmix')], ['autoExposureCorrect', get('checkbox-auto-exposure')]];
  const boost = get('slider-sdr-boost');
  const boostGroup = get('group-sdr-boost');
  const upmixGroup = get('group-smart-upmix');

  function updateOperator() {
    operator.value = grade.toneMapper;
    const details = OPERATOR_DETAILS[grade.toneMapper];
    for (const [id, key] of [['name', 'name'], ['desc', 'desc'], ['char', 'char'], ['usage', 'usage']]) {
      get('operator-info-' + id).textContent = details[key];
    }
  }

  function syncRange({ key, input, value, label }) {
    input.value = grade[key];
    value.textContent = label(grade[key]);
  }

  function syncCalibration({ key, select, slider, value, group }) {
    const preset = Array.from(select.options).some((option) => Number(option.value) === grade[key]);
    select.value = preset ? String(grade[key]) : 'custom';
    group.style.display = preset ? 'none' : 'block';
    slider.value = grade[key];
    value.textContent = `${grade[key]} nits`;
  }

  const sync = () => {
    updateOperator();
    ranges.forEach(syncRange);
    calibrations.forEach(syncCalibration);
    for (const [key, input] of switches) input.checked = grade[key];
  };

  operator.addEventListener('change', () => {
    grade.toneMapper = Number(operator.value);
    updateOperator();
    onChange();
  });
  for (const range of ranges) {
    range.input.addEventListener('input', () => {
      grade[range.key] = Number(range.input.value);
      syncRange(range);
      onChange();
    });
  }
  for (const calibration of calibrations) {
    const { key, select, slider, group, value } = calibration;
    const syncValue = () => {
      grade[key] = Number(slider.value);
      value.textContent = `${grade[key]} nits`;
      onChange();
    };
    select.addEventListener('change', () => {
      const custom = select.value === 'custom';
      group.style.display = custom ? 'block' : 'none';
      if (custom) syncValue();
      else {
        grade[key] = Number(select.value);
        slider.value = grade[key];
        value.textContent = `${grade[key]} nits`;
        onChange();
      }
    });
    slider.addEventListener('input', syncValue);
  }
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
      const isHdr = image?.decodedHDR;
      boostGroup.style.display = isHdr ? 'none' : '';
      upmixGroup.style.display = isHdr ? 'none' : '';
      boost.disabled = Boolean(isHdr);
    }
  };
}
