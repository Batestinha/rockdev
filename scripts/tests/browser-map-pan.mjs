import assert from 'node:assert/strict';

// Real browser input; instrumentation records timings only and never substitutes
// tiles, application responses, or camera behavior. Works on fixtures and live.
export async function measureMapPan(page,{regression=true}={}){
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
    const startPosition=viewer.camera.positionWC.clone();
    window.__rockdevPanProbe={finish:()=>{
      scene.drillPick=original;scene.pick=originalPick;remove();canvas.removeEventListener('pointerdown',down);window.removeEventListener('pointerup',up);canvas.removeEventListener('pointermove',move);
      const sorted=frames.toSorted((a,b)=>a-b),dragPicks=picks.filter(p=>p.dragging),hover=picks.filter(p=>p.limit===8||p.limit==='single');
      const end=viewer.camera.positionWC;
      return {frames:frames.length,medianFrameMs:sorted[Math.floor(sorted.length*.5)],p95FrameMs:sorted[Math.floor(sorted.length*.95)],
        longestFrameMs:sorted.at(-1),dragPickCalls:dragPicks.length,dragPickMs:dragPicks.reduce((n,p)=>n+p.ms,0),
        hoverPickCalls:hover.length,hoverPickMs:hover.reduce((n,p)=>n+p.ms,0),downCount,moves,
        cameraMovedMetres:Math.hypot(end.x-startPosition.x,end.y-startPosition.y,end.z-startPosition.z)};
    }};
  });
  let result;
  try{
    // Keep clear of the legend on desktop and mobile. Three sustained drags,
    // alternating direction, leave a measurable final camera displacement.
    const x=box.x+box.width*.20,y=box.y+box.height*.48,dx=Math.min(140,box.width*.18);
    for(let round=0;round<3;round++){
      const from=x+(round%2?dx:0),to=x+(round%2?0:dx);
      await page.mouse.move(from,y);await page.mouse.down();
      for(let step=1;step<=45;step++){
        await page.mouse.move(from+(to-from)*step/45,y+Math.sin(step/45*Math.PI)*12);
        await page.waitForTimeout(16);
      }
      await page.mouse.up();await page.waitForTimeout(600);
      console.log(JSON.stringify({panRound:round+1,realPointerInput:true}));
    }
  }finally{
    await page.mouse.up().catch(()=>{});
    result=await page.evaluate(()=>{const result=window.__rockdevPanProbe.finish();delete window.__rockdevPanProbe;return result;});
  }
  console.log(JSON.stringify({panMetrics:result}));
  assert.equal(result.downCount,3,JSON.stringify(result));assert(result.moves>=130,'Real pointer moves must reach canvas: '+JSON.stringify(result));
  assert(result.frames>=10,'Camera must render throughout sustained panning');
  assert(result.cameraMovedMetres>1,'Panning must actually move the camera');
  if(regression)assert.equal(result.dragPickCalls,0,'Hover drill-picking must not run during camera drags');
  return result;
}
