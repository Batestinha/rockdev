import {Cartesian3,Cartographic,HeadingPitchRange,Matrix4,type Viewer} from 'cesium';
import {correctCesiumCameraPose} from './cesium-camera-motion.js';

type Placement={target:Cartesian3;offset:HeadingPitchRange};
/** A programmatic centre is a geographic location, not the height of the first
 * coarse tile that happened to arrive. Keep that location centred as the visible
 * mesh refines. Stop before native input, so no sampling or corrections compete
 * with panning, rotation, wheel/pinch or inertia. No terrain evidence is saved. */
export function attachCesiumCameraAnchor(viewer:Viewer,heightAt:(point:Cartographic)=>number|undefined,
  active:()=>boolean,corrected:()=>void){
  let anchor:Placement|undefined,point:Cartographic|undefined;
  const cancel=()=>{anchor=undefined;point=undefined;};
  const set=(placement:Placement)=>{
    anchor={target:Cartesian3.clone(placement.target),offset:new HeadingPitchRange(
      placement.offset.heading,placement.offset.pitch,placement.offset.range)};
    point=Cartographic.fromCartesian(anchor.target);
  };
  const remove=viewer.scene.postRender.addEventListener(()=>{
    if(!anchor||!point||viewer.isDestroyed()||!active())return;
    const height=heightAt(point);
    if(height===undefined||!Number.isFinite(height)||height< -1000||height>10000||Math.abs(height-point.height)<.001)return;
    point.height=height;anchor.target=Cartesian3.fromRadians(point.longitude,point.latitude,height);
    // Preserve the physical range across sidebar/frustum resizes. Recomputing
    // it from an old zoom here would introduce an unrelated scale jump.
    correctCesiumCameraPose(viewer,()=>{
      viewer.camera.lookAt(anchor!.target,anchor!.offset);viewer.camera.lookAtTransform(Matrix4.IDENTITY);
    });
    viewer.scene.requestRender();corrected();
  });
  const events=['pointerdown','wheel','keydown'] as const;
  for(const event of events)viewer.canvas.addEventListener(event,cancel,{capture:true,passive:true});
  return {set,cancel,destroy:()=>{cancel();remove();for(const event of events)viewer.canvas.removeEventListener(event,cancel,true);}};
}
