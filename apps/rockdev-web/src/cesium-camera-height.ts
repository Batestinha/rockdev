import {Cartographic,type Viewer} from 'cesium';

/** One ephemeral navigation anchor, never returned as terrain evidence or saved.
 * The most-detailed ray avoids coarse globe triangles and supports high ground
 * even when the initial camera is below the as-yet-unloaded surface. */
export async function sampleCameraHeight(viewer:Viewer,center:readonly [number,number],signal:AbortSignal,active:()=>boolean=()=>true):Promise<number|undefined>{
  if(signal.aborted||viewer.isDestroyed()||!viewer.scene.sampleHeightSupported)return;
  let timer:ReturnType<typeof setInterval>|undefined,abort=()=>{};
  const bounded=new Promise<undefined>(resolve=>{
    let remaining=30000,last=performance.now();
    timer=setInterval(()=>{const now=performance.now();if(active())remaining-=Math.min(1000,now-last);last=now;
      if(remaining<=0)resolve(undefined);},1000);abort=()=>resolve(undefined);
    signal.addEventListener('abort',abort,{once:true});
  });
  try{
    const query=viewer.scene.sampleHeightMostDetailed([Cartographic.fromDegrees(...center)])
      .then(positions=>positions[0]?.height).catch(()=>undefined);
    const height=await Promise.race([query,bounded]);
    return !signal.aborted&&height!==undefined&&Number.isFinite(height)&&height>=-1000&&height<=10000?height:undefined;
  }finally{clearInterval(timer);signal.removeEventListener('abort',abort);}
}
