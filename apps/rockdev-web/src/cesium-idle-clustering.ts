import type {EntityCluster,Viewer} from 'cesium';
import {observeCesiumCameraMotion} from './cesium-camera-motion.js';

/** Pinned Cesium 1.146 seam: keep the native world-anchored representatives
 * visible during navigation, then recompute screen-space decluttering at rest.
 * Native collection rendering and entity updates are not replaced. */
export function deferCesiumClustering(viewer:Viewer,clustering:EntityCluster){
  type Native=EntityCluster&{_cluster?:(amount?:number)=>void;_clusterDirty?:boolean;_removeEventListener?:()=>void};
  const cluster=clustering as Native,native=cluster._cluster;
  if(typeof native!=='function'||typeof cluster._removeEventListener!=='function')return()=>{};
  let moving=false,pressed=false,pending=false,timer:ReturnType<typeof setTimeout>|undefined;
  const blocked=()=>moving||pressed||document.hidden||!viewer.useDefaultRenderLoop;
  const cancel=()=>{clearTimeout(timer);timer=undefined;};
  const queue=()=>{
    if(!pending||blocked()||timer!==undefined)return;
    timer=setTimeout(()=>{timer=undefined;if(!pending||blocked())return;
      cluster._clusterDirty=true;viewer.scene.requestRender();
    },16);
  };
  const update=(amount?:number)=>{
    if(blocked()){if(amount===undefined||amount>=.05)pending=true;return;}
    const force=pending;pending=false;cancel();native(force?undefined:amount);
  };
  cluster._removeEventListener();cluster._cluster=update;
  const removeCamera=viewer.camera.changed.addEventListener(update);cluster._removeEventListener=removeCamera;
  const removeMotion=observeCesiumCameraMotion(viewer,value=>{moving=value;if(value)cancel();else queue();});
  const removeFrame=viewer.scene.postUpdate.addEventListener(queue);
  const down=()=>{pressed=true;cancel();},up=()=>{pressed=false;queue();};
  const visibility=()=>{if(document.hidden)cancel();else queue();};
  viewer.canvas.addEventListener('pointerdown',down);window.addEventListener('pointerup',up);
  window.addEventListener('pointercancel',up);window.addEventListener('blur',up);document.addEventListener('visibilitychange',visibility);
  return()=>{
    cancel();removeFrame();removeMotion();removeCamera();viewer.canvas.removeEventListener('pointerdown',down);
    window.removeEventListener('pointerup',up);window.removeEventListener('pointercancel',up);window.removeEventListener('blur',up);
    document.removeEventListener('visibilitychange',visibility);
    if(cluster._cluster===update){cluster._cluster=native;
      if(viewer.isDestroyed())delete cluster._removeEventListener;
      else cluster._removeEventListener=viewer.camera.changed.addEventListener(native);}
  };
}
