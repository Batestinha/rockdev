import type {Cesium3DTileset,Viewer} from 'cesium';
import {observeCesiumCameraMotion} from './cesium-camera-motion.js';
import {cesiumUploadBudget} from './cesium-upload-budget.js';

export function cesiumMovingQuality(zoom:number,mobile:boolean,constrained=false){
  const far={scale:mobile?.75:.35,error:mobile?48:96};
  const fraction=constrained?0:Math.max(0,Math.min(1,(zoom-16)/3));
  return {scale:Math.round((far.scale+(.85-far.scale)*fraction)*100)/100,
    error:Math.round(far.error+(24-far.error)*fraction)};
}
/** Distance-sensitive motion quality, with measured slow frames retaining the
 * previous performance limits. Continuous motion updates occur at most four times/second;
 * physical camera rest restores full detail after the shared 300 ms deadline.
 * Keep the constrained profile across a series of gestures: retrying high
 * detail every two seconds churned refinement and buffers on slower GPUs. */
export function attachCesiumMotionQuality(viewer:Viewer,tiles:Cesium3DTileset,mobile:boolean,zoom:()=>number=()=>16){
  const restingError=mobile?24:16,uploads=cesiumUploadBudget(viewer);
  let moving=false,pressed=false,disposed=false,lastAdjustment=-Infinity,lastFrame:number|undefined;
  let constrainedUntil=0,lastZoom=16,adjustments=0;
  const frames:number[]=[];
  const quality=(motion:boolean,transition=false)=>{
    if(disposed||viewer.isDestroyed())return;
    uploads.setMoving(motion);
    const now=performance.now();
    // A new physical gesture must lower quality before its first frame, even
    // when full resting quality returned less than 250 ms ago. Only updates
    // within the same gesture are throttled; delaying this transition rendered
    // the start of every short drag at full resolution on constrained devices.
    if(motion&&!transition&&now-lastAdjustment<250)return;
    // Bound surface/zoom sampling even when the resulting profile is unchanged.
    // Otherwise a steady zoom would ray-pick once per rendered frame.
    lastAdjustment=now;
    // The constrained profile ignores distance; avoid an unnecessary mesh ray
    // query in the very state where the device needs its previous low cost.
    if(motion&&now>=constrainedUntil)lastZoom=zoom();
    const {scale,error}=motion?cesiumMovingQuality(lastZoom,mobile,now<constrainedUntil):{scale:1,error:restingError};
    if(viewer.resolutionScale===scale&&tiles.maximumScreenSpaceError===error&&tiles.dynamicScreenSpaceError===motion)return;
    viewer.resolutionScale=scale;tiles.maximumScreenSpaceError=error;adjustments++;
    // Both trade distant and off-centre detail for speed, which only helps while moving.
    tiles.dynamicScreenSpaceError=motion;tiles.foveatedScreenSpaceError=motion;
    viewer.scene.requestRender();
  };
  const removeMotion=observeCesiumCameraMotion(viewer,value=>{
    moving=value;lastFrame=undefined;frames.length=0;
    // A stationary press/edit may not resize the depth buffer used for picking.
    if(value||!pressed)quality(value,true);
  });
  const removeFrame=viewer.scene.postRender.addEventListener(()=>{
    if(!moving){lastFrame=undefined;return;}
    const now=performance.now();
    if(lastFrame!==undefined){frames.push(now-lastFrame);if(frames.length>30)frames.shift();}
    lastFrame=now;
    if(frames.length>=6){
      const sorted=[...frames].sort((a,b)=>a-b);
      // Preserve headroom for a 60 Hz input stream before the hard acceptance
      // limits (33.3 ms median / 66.7 ms p95) have already been exceeded.
      if(sorted[Math.floor(sorted.length*.5)]!>20.8||sorted[Math.floor(sorted.length*.95)]!>33.3)constrainedUntil=now+30000;
    }
    quality(true);
  });
  const down=()=>{pressed=true;uploads.setMoving(true);};
  const up=()=>{pressed=false;if(!moving)quality(false);};
  const blur=()=>{pressed=false;quality(false);};
  const hidden=()=>{if(document.hidden)blur();};
  viewer.canvas.addEventListener('pointerdown',down);window.addEventListener('pointerup',up);
  window.addEventListener('pointercancel',up);window.addEventListener('blur',blur);document.addEventListener('visibilitychange',hidden);
  return Object.assign(()=>{removeFrame();removeMotion();quality(false);uploads.dispose();disposed=true;viewer.canvas.removeEventListener('pointerdown',down);
    window.removeEventListener('pointerup',up);window.removeEventListener('pointercancel',up);window.removeEventListener('blur',blur);
    document.removeEventListener('visibilitychange',hidden);},{snapshot:()=>({moving,pressed,zoom:lastZoom,constrained:performance.now()<constrainedUntil,
      adjustments,restorationPending:moving&&!pressed,uploadBudgetMs:uploads.snapshot()})});
}
