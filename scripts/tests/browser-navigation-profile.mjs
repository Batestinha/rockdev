// Diagnostic only. Aggregate durations, never URLs, payloads or credentials.
export async function installNavigationProfile(page){
  return page.evaluate(()=>{
    const host=document.querySelector('.cesium-map-host'),canvas=host?.querySelector('canvas');
    let viewer=window.cesiumFixture?.viewers?.[0],fiber=host?.[Object.keys(host).find(k=>k.startsWith('__reactFiber'))];
    for(;fiber&&!viewer;fiber=fiber.return)for(let h=fiber.memoizedState;h&&typeof h==='object';h=h.next){
      const v=h.memoizedState?.current;if(v?.scene?.canvas===canvas&&typeof v.isDestroyed==='function')viewer=v;
    }
    if(!viewer)throw Error('Native viewer unavailable');
    const scene=viewer.scene,stats={},restore=[],longFrames=[];
    let renderMs=0,last=performance.now(),frameStats={};
    const wrap=(object,key,label=key)=>{
      const original=object[key];if(typeof original!=='function')return;
      object[key]=function(...args){const at=performance.now();try{return original.apply(this,args);}finally{
        const ms=performance.now()-at,s=stats[label]??={calls:0,ms:0,maxMs:0};s.calls++;s.ms+=ms;s.maxMs=Math.max(s.maxMs,ms);
        frameStats[label]=(frameStats[label]??0)+ms;if(label==='render')renderMs+=ms;
      }};restore.push(()=>{object[key]=original;});
    };
    for(const key of ['getHeight','initializeFrame','render','pickPosition','pickPositionWorldCoordinates'])wrap(scene,key);
    wrap(scene.screenSpaceCameraController,'update','cameraController');wrap(viewer.dataSourceDisplay,'update','dataSources');
    let tiles;for(let i=0;i<scene.primitives.length;i++){const p=scene.primitives.get(i);if(p.statistics)tiles=p;}
    for(const key of ['getHeight','pick','update','prePassesUpdate','postPassesUpdate'])wrap(tiles,key,`tileset.${key}`);
    const gl=canvas.getContext('webgl2');
    for(const key of ['readPixels','getBufferSubData','getProgramParameter','getShaderParameter','checkFramebufferStatus',
      'texImage2D','texSubImage2D','compressedTexImage2D','bufferData','finish','flush'])wrap(gl,key,`gl.${key}`);
    const remove=scene.preUpdate.addEventListener(()=>{
      const now=performance.now(),gap=now-last;
      if(gap>45&&window.__rockdevCesiumDiagnostics?.().scene.motion.moving){
        longFrames.push({gapMs:gap,renderMs,timings:frameStats});longFrames.sort((a,b)=>b.gapMs-a.gapMs);longFrames.splice(20);
      }
      last=now;renderMs=0;frameStats={};
    });
    const mode={requestRender:scene.requestRenderMode,scale:viewer.resolutionScale};let removeQuality;
    window.__navigationProfile={
      snapshot:()=>({stats:structuredClone(stats),longFrames:structuredClone(longFrames),commands:scene._frameState.commandList.length,
        tiles:tiles.statistics.selected,entities:Array.from({length:viewer.dataSources.length},(_,i)=>viewer.dataSources.get(i).entities.values.length)}),
      reset:()=>{for(const k of Object.keys(stats))delete stats[k];longFrames.length=0;},
      continuous:value=>{scene.requestRenderMode=!value;scene.requestRender();},
      halfResolution:value=>{removeQuality?.();removeQuality=undefined;if(value)removeQuality=scene.postUpdate.addEventListener(()=>{
        const moving=window.__rockdevCesiumDiagnostics?.().scene.motion.moving;viewer.resolutionScale=moving?.5:1;
      });viewer.resolutionScale=1;scene.requestRender();},
      motionQuality:profile=>{removeQuality?.();removeQuality=undefined;
        if(profile)removeQuality=scene.postUpdate.addEventListener(()=>{
          const moving=window.__rockdevCesiumDiagnostics?.().scene.motion.moving;
          viewer.resolutionScale=moving?profile.scale:1;tiles.maximumScreenSpaceError=moving?profile.error:16;
        });viewer.resolutionScale=1;tiles.maximumScreenSpaceError=16;scene.requestRender();},
      overlays:value=>{for(let i=0;i<viewer.dataSources.length;i++)viewer.dataSources.get(i).show=value;scene.requestRender();},
      finish:()=>{remove();removeQuality?.();restore.forEach(fn=>fn());scene.requestRenderMode=mode.requestRender;
        viewer.resolutionScale=mode.scale;for(let i=0;i<viewer.dataSources.length;i++)viewer.dataSources.get(i).show=true;
        delete window.__navigationProfile;scene.requestRender();},
    };
  });
}
