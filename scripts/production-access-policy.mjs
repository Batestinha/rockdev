// Shared Sector approaches replaced the read-only historical v1 editor.
export const SHARED_APPROACHES_BUILD_KEY='VITE_ROCKDEV_SHARED_APPROACHES_ENABLED';
export const SHARED_APPROACHES_IMAGE_LABEL='de.topomare.rockdev.frontend.shared-approaches-enabled';
export function requireProductionSharedApproaches(value){
  if(value!=='true')throw Error(`${SHARED_APPROACHES_BUILD_KEY} must be explicitly true for production`);
}
export function validateSharedApproachesImageLabels(labels){
  if(labels?.[SHARED_APPROACHES_IMAGE_LABEL]!=='true')throw Error('web_image_shared_approaches_disabled_or_missing');
}
