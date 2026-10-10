// Browser-only measurement seam. No SDK internals, RAF-as-FPS claims, mesh
// reads, stored provider pixels, camera substitutions or rendering changes.
// Install before the SDK so cached native WebGL methods are also observable.
// If an SDK moves rendering to an opaque worker/iframe, the probe must fail
// qualification rather than pretending that an animation callback rendered it.
export function installGoogleRenderFrameProbe(){
  const host=globalThis;
  if(host.__rockdevGoogleDrawProbe)return;
  let target,active=false,queued=false,draws=0,frames=[],lastPose,listener;
  const originals=[];
  const pose=()=>{
    const c=target?.cameraPosition;
    return c?[Number(c.lng),Number(c.lat),Number(c.altitude),Number(target.heading),Number(target.tilt),Number(target.roll??0)]:undefined;
  };
  const same=(a,b)=>a&&b&&a.length===b.length&&a.every((value,index)=>Math.abs(value-b[index])<1e-9);
  const owned=canvas=>{
    for(let element=canvas,depth=0;element&&depth<16;depth++){
      if(element===target||target?.contains(element))return true;
      element=element.getRootNode?.().host;
    }
    return false;
  };
  const observe=context=>{
    if(!active||!target?.isConnected||!owned(context.canvas))return;
    draws++;
    if(queued)return;queued=true;
    queueMicrotask(()=>{
      queued=false;if(!active)return;
      const current=pose();if(!current?.every(Number.isFinite)||same(current,lastPose))return;
      lastPose=current;
      const frame={epochMs:performance.timeOrigin+performance.now(),pose:current};
      if(frames.length>=10000){active=false;throw Error('Google draw probe exceeded its bounded frame limit');}
      frames.push(frame);listener?.(frame);
    });
  };
  for(const prototype of [host.WebGLRenderingContext?.prototype,host.WebGL2RenderingContext?.prototype]){
    if(!prototype)continue;
    for(const key of ['drawArrays','drawElements','drawArraysInstanced','drawElementsInstanced']){
      if(!Object.hasOwn(prototype,key)||typeof prototype[key]!=='function')continue;
      const original=prototype[key];
      prototype[key]=function(...args){
        const result=original.apply(this,args),count=key==='drawArrays'||key==='drawArraysInstanced'?args[2]:args[1];
        if([this.TRIANGLES,this.TRIANGLE_STRIP,this.TRIANGLE_FAN].includes(args[0])&&count>=3)observe(this);
        return result;
      };
      originals.push(()=>{prototype[key]=original;});
    }
  }
  host.__rockdevGoogleDrawProbe={
    start(map,onFrame){
      if(active||map?.tagName!=='GMP-MAP-3D'||!map.isConnected)throw Error('One connected native Google map is required');
      target=map;frames=[];draws=0;lastPose=pose();listener=onFrame;active=true;
    },
    stop(){active=false;listener=undefined;return {metric:'native-map-webgl-draw-camera-frame-v1',draws,frames};},
    dispose(){active=false;listener=undefined;for(const restore of originals.reverse())restore();delete host.__rockdevGoogleDrawProbe;},
  };
}
