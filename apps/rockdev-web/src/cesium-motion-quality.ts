import type {Cesium3DTileset,Viewer} from 'cesium';
import {observeCesiumCameraMotion} from './cesium-camera-motion.js';
import {cesiumUploadBudget} from './cesium-upload-budget.js';

/** Two fixed quality profiles. Physical camera motion includes inertia; the
 * shared tracker restores full quality after 300 ms of settled pose. */
export function attachCesiumMotionQuality(viewer:Viewer,tiles:Cesium3DTileset,mobile:boolean){
  const restingError=mobile?24:16;
  const uploads=cesiumUploadBudget(viewer);
  let moving=false,pressed=false,disposed=false;
  const quality=(motion:boolean)=>{
    if(disposed||viewer.isDestroyed())return;
    uploads.setMoving(motion);
    const scale=motion?(mobile?.75:.35):1,error=motion?(mobile?48:96):restingError;
    if(viewer.resolutionScale===scale&&tiles.maximumScreenSpaceError===error)return;
    viewer.resolutionScale=scale;tiles.maximumScreenSpaceError=error;
    viewer.scene.requestRender();
  };
  const removeMotion=observeCesiumCameraMotion(viewer,value=>{moving=value;if(value||!pressed)quality(value);});
  // A click/edit is not a camera gesture. Resizing its depth buffer before the
  // click handler runs would invalidate surface picking in that same frame.
  // Bound upload work before the first camera frame as well. Unlike a drawing
  // buffer resize, changing this budget cannot invalidate click/depth picking.
  const down=()=>{pressed=true;uploads.setMoving(true);};
  const up=()=>{pressed=false;if(!moving)quality(false);};
  const blur=()=>{pressed=false;quality(false);};
  const hidden=()=>{if(document.hidden)blur();};
  viewer.canvas.addEventListener('pointerdown',down);window.addEventListener('pointerup',up);
  window.addEventListener('pointercancel',up);window.addEventListener('blur',blur);document.addEventListener('visibilitychange',hidden);
  return Object.assign(()=>{removeMotion();quality(false);uploads.dispose();disposed=true;viewer.canvas.removeEventListener('pointerdown',down);
    window.removeEventListener('pointerup',up);window.removeEventListener('pointercancel',up);window.removeEventListener('blur',blur);
    document.removeEventListener('visibilitychange',hidden);},{snapshot:()=>({moving,pressed,restorationPending:moving&&!pressed,uploadBudgetMs:uploads.snapshot()})});
}
