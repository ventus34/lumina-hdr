import { ABSOLUTE_LIGHT, RELATIVE_LIGHT } from '../color/luminance.js';
import { LUMA_709 } from '../color/pipeline.js';
import { assertImageBufferBudget } from './image-buffer-budget.js';

/**
 * Canonical image. RGB is linear Rec.709, with out-of-gamut channels retained.
 * Alpha is straight or opaque. Source color metadata describes the encoded
 * file separately from the samples used by the viewer and encoders.
 */
export function canonicalizeImage(result, { signal, maxBytes } = {}) {
  if (!result || !(result.data instanceof Float32Array)) {
    throw new Error('Image decoder returned an invalid canonical image.');
  }
  const { byteLength } = assertImageBufferBudget(result.width, result.height, { maxBytes });
  if (result.data.byteLength !== byteLength) throw new Error('Image decoder returned an inconsistent RGBA buffer length.');
  if (result.colorSpace && result.colorSpace !== 'linear-rec709') throw new Error(`Decoder returned unsupported color space ${result.colorSpace}.`);
  const luminanceUnit = result.luminanceUnit || RELATIVE_LIGHT;
  if (![RELATIVE_LIGHT, ABSOLUTE_LIGHT].includes(luminanceUnit)) throw new Error(`Decoder returned unsupported luminance unit ${luminanceUnit}.`);
  const alpha = result.alpha || 'opaque';
  if (!['straight', 'opaque'].includes(alpha)) throw new Error(`Decoder returned unsupported alpha semantics ${alpha}.`);
  const decodedHDR = Boolean(result.decodedHDR ?? result.isHDR);
  let maxLuminance = result.maxLuminance;
  if (!Number.isFinite(maxLuminance) || maxLuminance < 0) {
    maxLuminance = 0;
    for (let i = 0; i < result.data.length; i += 4) {
      if ((i & 0x3ffff) === 0) signal?.throwIfAborted();
      const luma = LUMA_709[0] * result.data[i] + LUMA_709[1] * result.data[i + 1] + LUMA_709[2] * result.data[i + 2];
      if (Number.isFinite(luma) && luma > maxLuminance) maxLuminance = luma;
    }
  }
  return {
    ...result,
    colorSpace: 'linear-rec709',
    sourceHDR: Boolean(result.sourceHDR ?? result.isHDR),
    decodedHDR,
    isHDR: decodedHDR,
    luminanceUnit,
    alpha,
    maxLuminance,
    warnings: Array.isArray(result.warnings) ? [...result.warnings] : []
  };
}
