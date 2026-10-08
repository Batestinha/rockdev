import assert from 'node:assert/strict';

// Ephemeral display samples only, captured inside a real main-frame render.
// Not mesh extraction and never persisted as provider data or an offline cache.
export async function mapPixels(page){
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
        }resolve(pixels);
      });viewer.scene.requestRender();
    });
  });
}
export function pixelDifference(before,after){
  assert(before.length===after.length&&before.length>=256);let changed=0,total=0;
  for(let i=0;i<before.length;i+=4){const delta=(Math.abs(before[i]-after[i])+Math.abs(before[i+1]-after[i+1])+Math.abs(before[i+2]-after[i+2]))/3;
    total+=delta;if(delta>10)changed++;}
  return {changedFraction:changed/(before.length/4),meanRgbDifference:total/(before.length/4)};
}
