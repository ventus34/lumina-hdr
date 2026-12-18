export const DEFAULT_GRADE = Object.freeze({
  toneMapper: 'auto',
  exposure: 0,
  gamma: 2.2,
  contrast: 1,
  sdrBoost: 1,
  sdrWhite: 200,
  targetPeak: 1000,
  autoExposureCorrect: false,
  smartUpmix: true,
  saturation: 1,
  highlights: 0,
  shadows: 0,
  temp: 0,
  tint: 0
});

export function createAppState() {
  return {
    image: null,
    files: [],
    grade: { ...DEFAULT_GRADE },
    view: { compare: false, split: 0.5, nativeHdr: false }
  };
}
