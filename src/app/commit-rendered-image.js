/** Upload an image successfully before publishing it as the visible image. */
export function commitRenderedImage(renderer, image, commit) {
  renderer?.setImage(image.width, image.height, image.data, {
    alpha: image.alpha,
    hasZeroAlphaEmission: image.hasZeroAlphaEmission
  });
  commit(image);
  return image;
}
