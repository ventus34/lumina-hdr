export const DEFAULT_GRADE = Object.freeze({
  toneMapper: 2,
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
    grade: { ...DEFAULT_GRADE },
    view: {
      previewMode: 'split',
      activeSplitX: 0.5,
      activeSplitY: 0.5,
      blendOpacity: 50,
      nativeHdr: false,
      heatmap: false,
      clippingWarning: false
    }
  };
}
