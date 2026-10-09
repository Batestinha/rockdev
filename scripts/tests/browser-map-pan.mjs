import assert from 'node:assert/strict';
import {firefoxPointerActions,hasFirefoxPointer} from './firefox-pointer-actions.mjs';
import {dispatchPointerStream} from './browser-pointer-stream.mjs';
import {chromiumPointerActions} from './chromium-pointer-actions.mjs';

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
export async function preserveMapView(page){
  const view=await page.evaluate(()=>{
    const host=document.querySelector('.cesium-map-host'),canvas=host?.querySelector('canvas');
    let viewer=window.cesiumFixture?.viewers?.[0],fiber=host?.[Object.keys(host).find(k=>k.startsWith('__reactFiber'))];
    for(;fiber&&!viewer;fiber=fiber.return)for(let h=fiber.memoizedState;h&&typeof h==='object';h=h.next){
      const v=h.memoizedState?.current;if(v?.scene?.canvas===canvas&&typeof v.isDestroyed==='function')viewer=v;
    }
    if(!viewer)throw Error('No real map viewer');
    const point=p=>({x:p.x,y:p.y,z:p.z});return {destination:point(viewer.camera.positionWC),
      orientation:{direction:point(viewer.camera.directionWC),up:point(viewer.camera.upWC)}};
  });
  return async()=>{
    await page.evaluate(view=>{
      const host=document.querySelector('.cesium-map-host'),canvas=host?.querySelector('canvas');
      let viewer=window.cesiumFixture?.viewers?.[0],fiber=host?.[Object.keys(host).find(k=>k.startsWith('__reactFiber'))];
      for(;fiber&&!viewer;fiber=fiber.return)for(let h=fiber.memoizedState;h&&typeof h==='object';h=h.next){
        const v=h.memoizedState?.current;if(v?.scene?.canvas===canvas&&typeof v.isDestroyed==='function')viewer=v;
      }
      if(!viewer)throw Error('No real map viewer');viewer.camera.setView(view);viewer.scene.requestRender();
    },view);
    await page.waitForFunction(()=>{const s=window.__rockdevCesiumDiagnostics?.().scene;return s?.resolutionScale===1&&!s.motion.moving;});
  };
}
// Set up an explicit oblique viewpoint using the real rendered surface. Input
// during the measurement itself is always native pointer input, not this API.
export async function setMapPitch(page,degrees){
  assert([15,45].includes(degrees));
  await page.evaluate(degrees=>{
    const host=document.querySelector('.cesium-map-host'),canvas=host?.querySelector('canvas');
    let viewer=window.cesiumFixture?.viewers?.[0],fiber=host?.[Object.keys(host).find(k=>k.startsWith('__reactFiber'))];
    for(;fiber&&!viewer;fiber=fiber.return)for(let h=fiber.memoizedState;h&&typeof h==='object';h=h.next){
      const v=h.memoizedState?.current;if(v?.scene?.canvas===canvas&&typeof v.isDestroyed==='function')viewer=v;
    }
    if(!viewer)throw Error('No real map viewer');
    const target=viewer.scene.pickPosition({x:canvas.clientWidth/2,y:canvas.clientHeight/2});
    if(!target)throw Error('Pitch setup requires a rendered surface');
    const c=viewer.camera,p=c.positionWC,range=Math.hypot(p.x-target.x,p.y-target.y,p.z-target.z);
    c.lookAt(target,{heading:c.heading,pitch:-degrees*Math.PI/180,range});c.lookAtTransform(c.transform.constructor.IDENTITY);
    viewer.scene.requestRender();
  },degrees);
  await page.waitForFunction(degrees=>{
    const scene=window.__rockdevCesiumDiagnostics?.().scene;
    return scene?.resolutionScale===1&&!scene.motion.moving&&Math.abs(scene.pitch+degrees*Math.PI/180)<.02;
  },degrees,{timeout:15000});
}
export function assertNavigationBudget(result,{median=33.3,p95=66.7,longest=250,inputP95=100}={}){
  assert(result.medianFrameMs<=median&&result.p95FrameMs<=p95&&result.longestFrameMs<=longest,
    'Navigation frame budget exceeded: '+JSON.stringify(result));
  assert(result.p95InputToFrameMs<=inputP95,'Navigation input response budget exceeded: '+JSON.stringify(result));
  if(result.p95DispatchToFrameMs!==undefined)assert(result.p95DispatchToFrameMs<=inputP95,
    'Navigation native dispatch response budget exceeded: '+JSON.stringify(result));
}
export function summarizePointerResponses(responses){
  const percentile=values=>values.toSorted((a,b)=>a-b)[Math.floor(values.length*.95)];
  const moves=responses.filter(value=>value.kind==='pointermove');
  return {inputMetric:'pointermove-event-to-camera-frame-v2',p95InputToFrameMs:percentile(moves.map(value=>value.totalMs)),
    maximumInputToFrameMs:Math.max(...moves.map(value=>value.totalMs)),inputSamples:moves.length,
    p95AllPointerEventsToFrameMs:percentile(responses.map(value=>value.totalMs)),
    p95GestureStartToFrameMs:percentile(responses.filter(value=>value.kind==='pointerdown').map(value=>value.totalMs)),
    p95EventDeliveryMs:percentile(moves.map(value=>value.deliveryMs)),
    p95EventToFrameMs:percentile(moves.map(value=>value.frameMs)),
    longInputs:responses.toSorted((a,b)=>b.totalMs-a.totalMs).slice(0,20)};
}
export function summarizeDispatchedResponses(responses,sent){
  const moves=responses.filter(value=>value.kind==='pointermove');
  assert.equal(moves.length,sent.length,'Every dispatched native movement must reach the camera');
  const durations=moves.map((move,index)=>{
    assert(Math.abs(move.x-sent[index].x)<=1&&Math.abs(move.y-sent[index].y)<=1,'Native movement order/coordinates must match');
    const duration=move.frameEpochMs-sent[index].epochMs;assert(duration>=-2,'Native and content clocks must agree');return Math.max(0,duration);
  }).sort((a,b)=>a-b);
  return {dispatchMetric:'60hz-dispatch-to-camera-frame-v1',p95DispatchToFrameMs:durations[Math.floor(durations.length*.95)],
    maximumDispatchToFrameMs:durations.at(-1),dispatchedMoves:sent.length};
}
async function measureMapNavigation(page,{regression=true,gesture='pan',buttonDwellMs=0}={}){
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
    const scene=viewer.scene,original=scene.drillPick,originalPick=scene.pick,frames=[],picks=[],responses=[],queue=[],cadence=[];
    let dragging=false,startedThisDrag=false,last,downCount=0,moves=0,untrustedMoves=0,moving=false,previousInput,minimumScale=viewer.resolutionScale,
      minimumUploadBudget=scene.jobScheduler.totalBudget,inertiaFrames=0,lastMotionAt=-Infinity,
      peakHeadingChangedRadians=0,peakPitchChangedRadians=0;
    let prior={x:viewer.camera.positionWC.x,y:viewer.camera.positionWC.y,z:viewer.camera.positionWC.z,h:viewer.camera.heading,p:viewer.camera.pitch};
    const stamp=event=>event.timeStamp>1e12?event.timeStamp-performance.timeOrigin:event.timeStamp;
    const input=event=>{const at=stamp(event),received=performance.now();queue.push({at,received,kind:event.type,x:event.clientX,y:event.clientY});return at;};
    // Pressing without moving is not a camera command. Retain its latency as
    // diagnostic evidence, but start the frame/input gates on actual movement.
    const down=event=>{dragging=true;startedThisDrag=false;last=undefined;previousInput=undefined;input(event);downCount++;};
    const up=()=>{dragging=false;};
    const move=event=>{if(dragging){const coalesced=event.getCoalescedEvents?.(),samples=coalesced?.length?coalesced:[event];
      for(const sample of samples){moves++;if(!sample.isTrusted)untrustedMoves++;const at=input(sample);if(!startedThisDrag){startedThisDrag=true;last=at;}
        if(previousInput!==undefined)cadence.push(at-previousInput);previousInput=at;}}};
    canvas.addEventListener('pointerdown',down);window.addEventListener('pointerup',up);canvas.addEventListener('pointermove',move);
    const remove=scene.postRender.addEventListener(()=>{
      const now=performance.now(),p=viewer.camera.positionWC;
      const angle=(a,b)=>Math.abs(Math.atan2(Math.sin(a-b),Math.cos(a-b)));
      peakHeadingChangedRadians=Math.max(peakHeadingChangedRadians,angle(viewer.camera.heading,startHeading));
      peakPitchChangedRadians=Math.max(peakPitchChangedRadians,angle(viewer.camera.pitch,startPitch));
      const changed=Math.hypot(p.x-prior.x,p.y-prior.y,p.z-prior.z)>=.001||angle(viewer.camera.heading,prior.h)>=1e-7||angle(viewer.camera.pitch,prior.p)>=1e-7;
      if(changed){lastMotionAt=now;moving=true;}
      else if(now-lastMotionAt>=300)moving=false;
      minimumScale=Math.min(minimumScale,viewer.resolutionScale);
      minimumUploadBudget=Math.min(minimumUploadBudget,scene.jobScheduler.totalBudget);
      if((dragging&&startedThisDrag)||changed){if(last!==undefined)frames.push(now-last);last=now;if(!dragging&&changed)inertiaFrames++;}
      else last=undefined; // A deliberately idle request-render gap is not a stall.
      if(changed)for(const {at,received,kind,x,y} of queue.splice(0)){
        responses.push({totalMs:now-at,deliveryMs:received-at,frameMs:now-received,kind,x,y,frameEpochMs:performance.timeOrigin+now});
      }
      if(changed)prior={x:p.x,y:p.y,z:p.z,h:viewer.camera.heading,p:viewer.camera.pitch};
    });
    scene.drillPick=function(...args){const start=performance.now();try{return original.apply(this,args);}finally{
      picks.push({ms:performance.now()-start,dragging:dragging||performance.now()-lastMotionAt<300,limit:args[1]});
    }};
    scene.pick=function(...args){const start=performance.now();try{return originalPick.apply(this,args);}finally{
      picks.push({ms:performance.now()-start,dragging:dragging||performance.now()-lastMotionAt<300,limit:'single'});
    }};
    const startPosition=viewer.camera.positionWC.clone(),startHeading=viewer.camera.heading,startPitch=viewer.camera.pitch;
    window.__rockdevPanProbe={settled:()=>!dragging&&performance.now()-lastMotionAt>=300&&viewer.resolutionScale===1,finish:()=>{
      moving=performance.now()-lastMotionAt<300;
      scene.drillPick=original;scene.pick=originalPick;remove();canvas.removeEventListener('pointerdown',down);window.removeEventListener('pointerup',up);canvas.removeEventListener('pointermove',move);
      const sorted=frames.toSorted((a,b)=>a-b),dragPicks=picks.filter(p=>p.dragging),hover=picks.filter(p=>p.limit===8||p.limit==='single');
      const delivery=cadence.toSorted((a,b)=>a-b);
      const end=viewer.camera.positionWC;
      return {frames:frames.length,medianFrameMs:sorted[Math.floor(sorted.length*.5)],p95FrameMs:sorted[Math.floor(sorted.length*.95)],
        pointerResponses:responses,pendingPointerMoves:queue.filter(value=>value.kind==='pointermove').length,
        inputCadenceMedianMs:delivery[Math.floor(delivery.length*.5)],inputCadenceP95Ms:delivery[Math.floor(delivery.length*.95)],
        inertiaFrames,minimumResolutionScale:minimumScale,restoredResolutionScale:viewer.resolutionScale,
        minimumUploadBudgetMs:minimumUploadBudget,restoredUploadBudgetMs:scene.jobScheduler.totalBudget,
        motionActive:moving,diagnostics:window.__rockdevCesiumDiagnostics?.().scene,
        longestFrameMs:sorted.at(-1),dragPickCalls:dragPicks.length,dragPickMs:dragPicks.reduce((n,p)=>n+p.ms,0),
        hoverPickCalls:hover.length,hoverPickMs:hover.reduce((n,p)=>n+p.ms,0),downCount,moves,untrustedMoves,
        cameraMovedMetres:Math.hypot(end.x-startPosition.x,end.y-startPosition.y,end.z-startPosition.z),
        headingChangedRadians:Math.abs(Math.atan2(Math.sin(viewer.camera.heading-startHeading),Math.cos(viewer.camera.heading-startHeading))),
        pitchChangedRadians:Math.abs(viewer.camera.pitch-startPitch),peakHeadingChangedRadians,peakPitchChangedRadians};
    }};
  });
  let result,pointer=page.mouse;const dispatchLateMs=[],acknowledgementMs=[],nativeSent=[];
  try{
    if(process.env.ROCKDEV_FIREFOX_ACTIONS==='1')pointer=await firefoxPointerActions(page);
    else if(hasFirefoxPointer(page)&&process.env.ROCKDEV_SERIAL_POINTER!=='1')pointer=await firefoxPointerActions(page,{nativeStream:true});
    else if(page.context().browser()?.browserType().name()==='chromium'&&process.env.ROCKDEV_SERIAL_POINTER!=='1'&&process.env.ROCKDEV_PLAYWRIGHT_POINTER!=='1')
      pointer=await chromiumPointerActions(page);
    // Keep clear of the legend on desktop and mobile. Three sustained drags,
    // alternating direction, leave a measurable final camera displacement.
    const rotation=gesture==='rotation',button=rotation?'middle':'left';
    const x=box.x+box.width*(rotation?.38:.20),y=box.y+box.height*.48,dx=Math.min(rotation?80:140,box.width*.18);
    for(let round=0;round<3;round++){
      const from=x+(round%2?dx:0),to=x+(round%2?0:dx);
      if(pointer.drag){const stream=await pointer.drag({from,to,y,rotation,round,buttonDwellMs});
        if(stream){nativeSent.push(...stream.sent);dispatchLateMs.push(...stream.lateness);}}
      else{
      await pointer.move(from,y);await pointer.down({button});
      if(buttonDwellMs)await page.waitForTimeout(buttonDwellMs);
      if(process.env.ROCKDEV_SERIAL_POINTER!=='1'){
        const points=Array.from({length:45},(_,index)=>{const step=index+1;return [from+(to-from)*step/45,
          y+(rotation?(round%2?10:-10)*step/45:Math.sin(step/45*Math.PI)*12)];});
        const stream=await dispatchPointerStream((x,y)=>pointer.move(x,y),points);
        dispatchLateMs.push(...stream.lateness);acknowledgementMs.push(...stream.acknowledgements);nativeSent.push(...stream.sent);
      }else{
      const started=performance.now();
      for(let step=1;step<=45;step++){
        const due=started+step*(1000/60),remaining=due-performance.now();
        if(remaining>0)await new Promise(resolve=>setTimeout(resolve,remaining));
        dispatchLateMs.push(Math.max(0,performance.now()-due));
        await pointer.move(from+(to-from)*step/45,y+(rotation?(round%2?10:-10)*step/45:Math.sin(step/45*Math.PI)*12));
      }
      }
      await pointer.up({button});
      }
      await page.waitForFunction(()=>window.__rockdevPanProbe.settled(),{},{timeout:15000});
      console.log(JSON.stringify({gesture,round:round+1,realPointerInput:true}));
    }
  }finally{
    await pointer.up({button:gesture==='rotation'?'middle':'left'}).catch(()=>{});
    await pointer.dispose?.();
    result=await page.evaluate(()=>{const result=window.__rockdevPanProbe.finish();delete window.__rockdevPanProbe;return result;});
    Object.assign(result,summarizePointerResponses(result.pointerResponses));
    if(nativeSent.length){
      if(result.pointerResponses.filter(value=>value.kind==='pointermove').length!==nativeSent.length)
        console.log(JSON.stringify({nativeInputMismatch:{sent:nativeSent,received:result.pointerResponses.filter(value=>value.kind==='pointermove').slice(0,512)}}));
      Object.assign(result,summarizeDispatchedResponses(result.pointerResponses,nativeSent));
    }
    delete result.pointerResponses;
    console.log(JSON.stringify({navigationProbe:result}));
  }
  result.gesture=gesture;result.inputTransport=pointer.kind??(process.env.ROCKDEV_SERIAL_POINTER!=='1'?'playwright-stream-60hz-v1':'playwright-serialized-diagnostic');
  result.acknowledgementMaxMs=acknowledgementMs.length?Math.max(...acknowledgementMs):null;
  result.dispatchLatenessMaxMs=dispatchLateMs.length?Math.max(...dispatchLateMs):null;console.log(JSON.stringify({navigationMetrics:result}));
  assert.equal(result.downCount,3,JSON.stringify(result));assert(result.moves>=130,'Real pointer moves must reach canvas: '+JSON.stringify(result));
  assert.equal(result.untrustedMoves,0,'Navigation must use trusted native input, not DOM-dispatched events');
  assert(result.frames>=10,'Camera must render throughout sustained navigation');
  assert.equal(result.pendingPointerMoves,0,'Every movement must reach an actual camera-changing frame');
  assert.equal(result.inputSamples,result.moves,'No delivered movements may be dropped from latency evidence');
  assert.equal(result.restoredResolutionScale,1,'Full quality must return after navigation');
  assert.equal(result.minimumUploadBudgetMs,6,'Motion must bound scheduled GPU upload work');
  assert.equal(result.restoredUploadBudgetMs,12,'The bounded idle GPU upload budget must return at rest');
  assert(result.cameraMovedMetres>1,'Navigation must actually move the camera');
  if(gesture==='rotation'){
    // Opposite drags can legitimately return to their starting pitch. Require
    // measured movement during rendered frames, not merely a final offset.
    assert(result.peakHeadingChangedRadians>.01,'Rotation must actually change camera heading');
    assert(result.peakPitchChangedRadians>.01,'Rotation must actually change camera pitch');
  }
  if(regression)assert.equal(result.dragPickCalls,0,'Hover drill-picking must not run during camera drags');
  return result;
}
