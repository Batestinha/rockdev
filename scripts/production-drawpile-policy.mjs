// Embedded Drawpile is an established production workflow. A missing build
// argument must not silently restore the retired new-tab experience.
export const DRAWPILE_MODAL_BUILD_KEY = 'VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED';
export const DRAWPILE_MODAL_IMAGE_LABEL = 'de.topomare.rockdev.frontend.drawpile-modal-enabled';

export function requireProductionDrawpileModal(value) {
  if (value !== 'true') {
    throw new Error(`${DRAWPILE_MODAL_BUILD_KEY} must be explicitly true for production`);
  }
}

export function validateWebImageLabels(labels) {
  if (labels?.[DRAWPILE_MODAL_IMAGE_LABEL] !== 'true') {
    throw new Error('web_image_drawpile_modal_disabled_or_missing');
  }
}
