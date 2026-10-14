// Browser-only measurement seam. No SDK internals, RAF-as-FPS claims, mesh
// reads, stored provider pixels, camera substitutions or rendering changes.
// Install before the SDK so cached native WebGL methods are also observable.
// If an SDK moves rendering to an opaque worker/iframe, the probe must fail
// qualification rather than pretending that an animation callback rendered it.
export function installGoogleRenderFrameProbe(){
  const host=globalThis;
  if(host.__rockdevGoogleDrawProbe)return;
  let target,active=false,queued=false,draws=0,frames=[],lastPose,listener;
  let canvases=new Set();
  const steadyStates=new WeakMap();
  const originals=[];
  // Register before the application's listener, including maps created after
  // iframe document.open(). Public SDK completion is distinct from a camera
  // that has merely stopped changing while tiles are still being refined.
  const add=host.EventTarget.prototype.addEventListener;
  host.EventTarget.prototype.addEventListener=function(type,...rest){
    if(type==='gmp-steadychange'&&this.tagName==='GMP-MAP-3D'&&!steadyStates.has(this)){
      const state={observed:false,isSteady:false,changes:0};steadyStates.set(this,state);
      add.call(this,type,event=>{state.observed=true;state.isSteady=event.isSteady===true;state.changes++;});
    }
    return add.call(this,type,...rest);
  };
  originals.push(()=>{host.EventTarget.prototype.addEventListener=add;});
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
    if(!active||!target?.isConnected)return;
    const canvas=context.canvas;
    if(!canvases.has(canvas)){
      if(!owned(canvas))return;
      if(canvases.size>=4)throw Error('Google draw probe exceeded its context bound');
      canvases.add(canvas);
    }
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
        if((args[0]===this.TRIANGLES||args[0]===this.TRIANGLE_STRIP||args[0]===this.TRIANGLE_FAN)&&count>=3)observe(this);
        return result;
      };
      originals.push(()=>{prototype[key]=original;});
    }
  }
  host.__rockdevGoogleDrawProbe={
    steady:map=>steadyStates.get(map),
    start(map,onFrame){
      if(active||map?.tagName!=='GMP-MAP-3D'||!map.isConnected)throw Error('One connected native Google map is required');
      target=map;canvases=new Set();frames=[];draws=0;lastPose=pose();listener=onFrame;active=true;
    },
    stop(){
      active=false;listener=undefined;
      // Ownership is stable during one gesture measurement. Check it again at
      // the boundary instead of walking the shadow DOM for every GPU draw.
      // Reparented/detached canvases invalidate the evidence rather than being
      // silently counted as the original map.
      for(const canvas of canvases)if(!canvas.isConnected||!owned(canvas))throw Error('Observed native canvas ownership changed');
      return {metric:'native-map-webgl-draw-camera-frame-v1',instrumentation:'bounded-canvas-ownership-v2',draws,frames};
    },
    dispose(){active=false;listener=undefined;for(const restore of originals.reverse())restore();delete host.__rockdevGoogleDrawProbe;},
  };
}
