import assert from 'node:assert/strict';

// Ephemeral display samples only, captured inside a real main-frame render.
// Not mesh extraction and never persisted as provider data or an offline cache.
export async function mapFramePixels(page){
  return page.evaluate(()=>{
    const host=document.querySelector('.cesium-map-host'),canvas=host?.querySelector('canvas');
    let viewer=window.cesiumFixture?.viewers?.[0];
    let fiber=host?.[Object.keys(host).find(key=>key.startsWith('__reactFiber'))];
    for(;fiber&&!viewer;fiber=fiber.return)for(let h=fiber.memoizedState;h&&typeof h==='object';h=h.next){
      const value=h.memoizedState?.current;if(value?.scene?.canvas===canvas&&typeof value.isDestroyed==='function')viewer=value;
    }
    if(!viewer)throw Error('No rendered Cesium scene');
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{remove();reject(Error('No pixel-sampling frame'));},5000);
      const remove=viewer.scene.postRender.addEventListener(()=>{
        remove();clearTimeout(timer);const gl=canvas.getContext('webgl2'),pixels=[];
        for(const [x,y] of [[.35,.35],[.5,.35],[.65,.35],[.4,.5],[.6,.5]]){
          const patch=new Uint8Array(8*8*4);gl.readPixels(Math.floor(canvas.width*x),Math.floor(canvas.height*y),8,8,gl.RGBA,gl.UNSIGNED_BYTE,patch);
          pixels.push(...patch);
        }
        let tiles;for(let i=0;i<viewer.scene.primitives.length;i++){const p=viewer.scene.primitives.get(i);if(p.statistics)tiles=p;}
        const diagnostic=window.__rockdevCesiumDiagnostics?.().scene;
        const ids=window.__rockdevPixelTileIds??={tiles:new WeakMap(),next:1};
        const selected=(tiles?._selectedTiles??[]).map(tile=>{let id=ids.tiles.get(tile);if(!id){id=ids.next++;ids.tiles.set(tile,id);}return id;}).sort((a,b)=>a-b);
        const point=p=>[p.x,p.y,p.z];
        const state={width:canvas.width,height:canvas.height,position:point(viewer.camera.positionWC),
          direction:point(viewer.camera.directionWC),up:point(viewer.camera.upWC),selected,
          tilesLoaded:tiles?.tilesLoaded===true,pending:tiles?.statistics.numberOfPendingRequests??0,
          processing:tiles?.statistics.numberOfTilesProcessing??0,textureBytes:tiles?.statistics.texturesByteLength,
          imageryLayers:tiles?.imageryLayers.length,resolutionScale:viewer.resolutionScale,moving:diagnostic?.motion?.moving===true};
        resolve({pixels,state});
      });viewer.scene.requestRender();
    });
  });
}
export async function mapPixels(page){return (await mapFramePixels(page)).pixels;}

export function samePixelView(a,b){
  const near=(left,right,tolerance)=>left?.length===3&&right?.length===3&&Math.hypot(...left.map((value,i)=>value-right[i]))<tolerance;
  return a.width===b.width&&a.height===b.height&&near(a.position,b.position,.001)&&
    near(a.direction,b.direction,1e-7)&&near(a.up,b.up,1e-7);
}
// A full drawing buffer is not a fully refined, stable view. Do not compare a
// coarse pre-overlay mesh with a later fine mesh and call it a restore failure.
// Both frames must be stable without freezing tiles, camera, labels or updates.
export async function waitForStablePixels(capture,{timeoutMs=20000,quietMs=500,intervalMs=100,
  now=()=>performance.now(),sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
  const started=now();let previous,stableAt,samples=0,lastChange;
  while(now()-started<timeoutMs){
    const sample=await capture();samples++;const state=sample.state;
    const ready=state.tilesLoaded&&state.pending===0&&state.processing===0&&state.resolutionScale===1&&!state.moving;
    const same=previous&&samePixelView(previous.state,state)&&JSON.stringify(previous.state.selected)===JSON.stringify(state.selected);
    lastChange=previous?pixelDifference(previous.pixels,sample.pixels):undefined;
    if(!ready||!same||lastChange.meanRgbDifference>.5)stableAt=undefined;
    if(ready){stableAt??=now();if(now()-stableAt>=quietMs)return {...sample,stability:{samples,elapsedMs:now()-started,quietMs,lastChange}};}
    previous=sample;await sleep(intervalMs);
  }
  const error=new Error('Native map pixels did not stabilize before the bounded deadline');
  error.detail={state:previous?.state,samples,elapsedMs:now()-started,lastChange};throw error;
}
export const stableMapPixels=(page,options)=>waitForStablePixels(()=>mapFramePixels(page),options);
export function nativeRestorationDifference(before,after){
  return {...pixelDifference(before.pixels,after.pixels),sameView:samePixelView(before.state,after.state),
    before:before.state,after:after.state,beforeStability:before.stability,afterStability:after.stability};
}
export function assertNativeRestoration(difference){
  assert(difference.sameView,'Native restoration requires the same camera and drawing buffer');
  assert(difference.after.imageryLayers===0,'Disabling overlays must remove imagery layers');
  assert(difference.meanRgbDifference<5,'Native textures must be visibly restored');
}
export function pixelDifference(before,after){
  assert(before.length===after.length&&before.length>=256);let changed=0,total=0;
  for(let i=0;i<before.length;i+=4){const delta=(Math.abs(before[i]-after[i])+Math.abs(before[i+1]-after[i+1])+Math.abs(before[i+2]-after[i+2]))/3;
    total+=delta;if(delta>10)changed++;}
  return {changedFraction:changed/(before.length/4),meanRgbDifference:total/(before.length/4)};
}
