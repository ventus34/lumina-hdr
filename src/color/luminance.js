export const SCRGB_WHITE_NITS = 80;
export const DEFAULT_SDR_WHITE_NITS = 200;
export const RELATIVE_LIGHT = 'relative';
export const ABSOLUTE_LIGHT = 'scRGB-80-nit';

export function getReferenceNits({ luminanceUnit, sdrWhite } = {}) {
  if (luminanceUnit === ABSOLUTE_LIGHT) return SCRGB_WHITE_NITS;
  return Number.isFinite(sdrWhite) && sdrWhite > 0 ? sdrWhite : DEFAULT_SDR_WHITE_NITS;
}

export function hasAbsoluteLuminance(image) {
  return image?.luminanceUnit === ABSOLUTE_LIGHT;
}

export function resolveExposure({ exposure = 0, autoExposureCorrect, exposureResolved, ...options } = {}) {
  if (!autoExposureCorrect || exposureResolved || hasAbsoluteLuminance(options)) return exposure;
  return exposure + Math.log2(SCRGB_WHITE_NITS / getReferenceNits(options));
}
