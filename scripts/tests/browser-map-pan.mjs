import assert from 'node:assert/strict';

export async function inspectMapScene(page){
  return page.evaluate(()=>{
    const host=document.querySelector('.cesium-map-host'),canvas=host?.querySelector('canvas');
    let viewer=window.cesiumFixture?.viewers?.[0];
    let fiber=host?.[Object.keys(host).find(k=>k.startsWith('__reactFiber'))];
    for(;fiber&&!viewer;fiber=fiber.return)for(let h=fiber.memoizedState;h&&typeof h==='object';h=h.next){
      const v=h.memoizedState?.current;if(v?.scene?.canvas===canvas&&typeof v.isDestroyed==='function')viewer=v;
    }
    if(!viewer)throw Error('Viewer unavailable');
    let tiles;for(let i=0;i<viewer.scene.primitives.length;i++){const p=viewer.scene.primitives.get(i);if(p.statistics)tiles=p;}
    return {pitch:viewer.camera.pitch,imageryLayers:tiles?.imageryLayers.length,textureBytes:tiles?.statistics.texturesByteLength,
      selectedTiles:tiles?.statistics.selected,heightCallbacks:tiles?._addHeightCallbacks.length,
      collision:tiles?.enableCollision&&viewer.scene.screenSpaceCameraController.enableCollisionDetection,
      active:viewer.useDefaultRenderLoop&&tiles?.show};
  });
}

// Real browser input; instrumentation records timings only and never substitutes
// tiles, application responses, or camera behavior. Works on fixtures and live.
export const measureMapPan=(page,options)=>measureMapNavigation(page,{...options,gesture:'pan'});
export const measureMapRotation=(page,options)=>measureMapNavigation(page,{...options,gesture:'rotation'});
export function assertNavigationBudget(result,{median=50,p95=100,longest=1000}={}){
  assert(result.medianFrameMs<=median&&result.p95FrameMs<=p95&&result.longestFrameMs<=longest,
    'Navigation frame budget exceeded: '+JSON.stringify(result));
}
async function measureMapNavigation(page,{regression=true,gesture='pan'}={}){
  const canvas=page.getByLabel('Cesium 3D map canvas',{exact:true});
  const box=await canvas.boundingBox();assert(box);
  await page.evaluate(()=>{
    const host=document.querySelector('.cesium-map-host'),canvas=host?.querySelector('canvas');
    let viewer=window.cesiumFixture?.viewers?.[0];
    let fiber=host?.[Object.keys(host).find(k=>k.startsWith('__reactFiber'))];
    for(;fiber&&!viewer;fiber=fiber.return)for(let h=fiber.memoizedState;h&&typeof h==='object';h=h.next){
      const candidate=h.memoizedState?.current;
      if(candidate?.scene?.canvas===canvas&&typeof candidate.isDestroyed==='function')viewer=candidate;
    }
    if(!viewer)throw new Error('Cesium viewer unavailable for pan timing');
    const scene=viewer.scene,original=scene.drillPick,originalPick=scene.pick,frames=[],picks=[];
    let dragging=false,last,downCount=0,moves=0;
    const down=()=>{dragging=true;last=undefined;downCount++;};
    const up=()=>{dragging=false;last=undefined;};
    const move=()=>{if(dragging)moves++;};
    canvas.addEventListener('pointerdown',down);window.addEventListener('pointerup',up);canvas.addEventListener('pointermove',move);
    const remove=scene.postRender.addEventListener(()=>{const now=performance.now();if(dragging){if(last!==undefined)frames.push(now-last);last=now;}});
    scene.drillPick=function(...args){const start=performance.now();try{return original.apply(this,args);}finally{
      picks.push({ms:performance.now()-start,dragging,limit:args[1]});
    }};
    scene.pick=function(...args){const start=performance.now();try{return originalPick.apply(this,args);}finally{
      picks.push({ms:performance.now()-start,dragging,limit:'single'});
    }};
    const startPosition=viewer.camera.positionWC.clone(),startHeading=viewer.camera.heading,startPitch=viewer.camera.pitch;
    window.__rockdevPanProbe={finish:()=>{
      scene.drillPick=original;scene.pick=originalPick;remove();canvas.removeEventListener('pointerdown',down);window.removeEventListener('pointerup',up);canvas.removeEventListener('pointermove',move);
      const sorted=frames.toSorted((a,b)=>a-b),dragPicks=picks.filter(p=>p.dragging),hover=picks.filter(p=>p.limit===8||p.limit==='single');
      const end=viewer.camera.positionWC;
      return {frames:frames.length,medianFrameMs:sorted[Math.floor(sorted.length*.5)],p95FrameMs:sorted[Math.floor(sorted.length*.95)],
        longestFrameMs:sorted.at(-1),dragPickCalls:dragPicks.length,dragPickMs:dragPicks.reduce((n,p)=>n+p.ms,0),
        hoverPickCalls:hover.length,hoverPickMs:hover.reduce((n,p)=>n+p.ms,0),downCount,moves,
        cameraMovedMetres:Math.hypot(end.x-startPosition.x,end.y-startPosition.y,end.z-startPosition.z),
        headingChangedRadians:Math.abs(Math.atan2(Math.sin(viewer.camera.heading-startHeading),Math.cos(viewer.camera.heading-startHeading))),
        pitchChangedRadians:Math.abs(viewer.camera.pitch-startPitch)};
    }};
  });
  let result;
  try{
    // Keep clear of the legend on desktop and mobile. Three sustained drags,
    // alternating direction, leave a measurable final camera displacement.
    const rotation=gesture==='rotation',button=rotation?'middle':'left';
    const x=box.x+box.width*(rotation?.38:.20),y=box.y+box.height*.48,dx=Math.min(rotation?80:140,box.width*.18);
    for(let round=0;round<3;round++){
      const from=x+(round%2?dx:0),to=x+(round%2?0:dx);
      await page.mouse.move(from,y);await page.mouse.down({button});
      for(let step=1;step<=45;step++){
        await page.mouse.move(from+(to-from)*step/45,y+(rotation?(round%2?10:-10)*step/45:Math.sin(step/45*Math.PI)*12));
        await page.waitForTimeout(16);
      }
      await page.mouse.up({button});await page.waitForTimeout(600);
      console.log(JSON.stringify({gesture,round:round+1,realPointerInput:true}));
    }
  }finally{
    await page.mouse.up({button:gesture==='rotation'?'middle':'left'}).catch(()=>{});
    result=await page.evaluate(()=>{const result=window.__rockdevPanProbe.finish();delete window.__rockdevPanProbe;return result;});
  }
  result.gesture=gesture;console.log(JSON.stringify({navigationMetrics:result}));
  assert.equal(result.downCount,3,JSON.stringify(result));assert(result.moves>=130,'Real pointer moves must reach canvas: '+JSON.stringify(result));
  assert(result.frames>=10,'Camera must render throughout sustained navigation');
  assert(result.cameraMovedMetres>1,'Navigation must actually move the camera');
  if(gesture==='rotation'){
    assert(result.headingChangedRadians>.01,'Rotation must actually change camera heading');
    assert(result.pitchChangedRadians>.01,'Rotation must actually change camera pitch');
  }
  if(regression)assert.equal(result.dragPickCalls,0,'Hover drill-picking must not run during camera drags');
  return result;
}
