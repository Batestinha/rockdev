import type {Viewer} from 'cesium';

type Listener=(moving:boolean)=>void;
const trackers=new WeakMap<Viewer,{listeners:Set<Listener>;moving:boolean;dispose:()=>void;correct:(update:()=>void)=>void}>();

/** Reanchoring to a refined mesh is not a navigation gesture. Acknowledging
 * that pose synchronously prevents motion quality from selecting a coarser
 * mesh and making the anchor undo its own correction. Keep any existing
 * navigation/inertia deadline; only native motion may extend it. */
export function correctCesiumCameraPose(viewer:Viewer,update:()=>void){
  const tracker=trackers.get(viewer);if(tracker)tracker.correct(update);else update();
}

/** Native moveEnd also watches frustum changes and sub-millimetre collision
 * corrections. Track the physical pose instead, including real inertia, so
 * restoring drawing-buffer resolution cannot perpetually restart motion. */
export function observeCesiumCameraMotion(viewer:Viewer,listener:Listener){
  let tracker=trackers.get(viewer);
  if(!tracker){
    const pose=()=>{const c=viewer.camera,p=c.positionWC;return {x:p.x,y:p.y,z:p.z,h:c.heading,p:c.pitch,r:c.roll};};
    let previous=pose(),timer:ReturnType<typeof setTimeout>|undefined,correcting=false;
    const listeners=new Set<Listener>();
    const state={listeners,moving:false,dispose:()=>{},correct:(update:()=>void)=>{
      const wasCorrecting=correcting;correcting=true;
      try{update();}finally{previous=pose();correcting=wasCorrecting;}
    }};
    const change=(moving:boolean)=>{if(state.moving===moving)return;state.moving=moving;for(const notify of listeners)notify(moving);};
    const angle=(a:number,b:number)=>Math.abs(Math.atan2(Math.sin(a-b),Math.cos(a-b)));
    const sample=()=>{
      if(correcting)return false;
      const p=pose();
      if(Math.hypot(p.x-previous.x,p.y-previous.y,p.z-previous.z)<.001&&
        angle(p.h,previous.h)<1e-7&&angle(p.p,previous.p)<1e-7&&angle(p.r,previous.r)<1e-7)return false;
      previous=p;clearTimeout(timer);change(true);
      timer=setTimeout(()=>{timer=undefined;if(!sample())change(false);},300);
      return true;
    };
    const removeUpdate=viewer.scene.postUpdate.addEventListener(sample);
    const removeStart=viewer.camera.moveStart.addEventListener(sample);
    state.dispose=()=>{clearTimeout(timer);removeUpdate();removeStart();};
    tracker=state;trackers.set(viewer,tracker);
  }
  const owned=tracker;owned.listeners.add(listener);listener(owned.moving);
  return()=>{owned.listeners.delete(listener);if(!owned.listeners.size){owned.dispose();trackers.delete(viewer);}};
}
