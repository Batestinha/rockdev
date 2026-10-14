import assert from 'node:assert/strict';
import {chromiumPointerActions} from './chromium-pointer-actions.mjs';
import {firefoxPointerActions,hasFirefoxPointer} from './firefox-pointer-actions.mjs';
import {dispatchPointerStream} from './browser-pointer-stream.mjs';
import {summarizePointerResponses,summarizeDispatchedResponses} from './browser-map-pan.mjs';

export async function googleMapFrame(page){
  const element=await page.locator('[data-map-renderer="google-maps"] iframe').elementHandle();
  const frame=await element?.contentFrame();assert(frame,'The retained same-origin Google frame is required');return frame;
}
export async function googleNativeView(page){
  return (await googleMapFrame(page)).locator('gmp-map-3d').evaluate(map=>({
    center:{lng:map.center.lng,lat:map.center.lat,altitude:map.center.altitude??0},
    cameraPosition:map.cameraPosition?{lng:map.cameraPosition.lng,lat:map.cameraPosition.lat,altitude:map.cameraPosition.altitude}:null,
    range:map.range,heading:map.heading,tilt:map.tilt,roll:map.roll??0,connected:map.isConnected,
    rendererSteady:window.__rockdevGoogleDrawProbe?.steady?.(map),
  }));
}
export async function waitGoogleCameraSettled(page){
  let prior=await googleNativeView(page),unchanged=0;
  for(let count=0;count<180;count++){
    await page.waitForTimeout(250);const view=await googleNativeView(page);
    assert(view.cameraPosition&&view.connected,'Native physical Google camera required');
    const stable=prior.cameraPosition&&['lat','lng','altitude'].every(key=>Math.abs(view.cameraPosition[key]-prior.cameraPosition[key])<
      (key==='altitude'?.001:1e-9))&&['range','heading','tilt'].every(key=>Math.abs(view[key]-prior[key])<1e-6);
    const steadySupported=await (await googleMapFrame(page)).evaluate(()=>typeof window.__rockdevGoogleDrawProbe?.steady==='function');
    unchanged=stable?unchanged+1:0;
    if(unchanged>=3&&(!steadySupported||view.rendererSteady?.observed&&view.rendererSteady.isSteady))return view;
    prior=view;
  }
  throw Error('Native Google camera did not settle');
}
export async function preserveGoogleView(page){
  const view=await waitGoogleCameraSettled(page);
  return async()=>{
    await (await googleMapFrame(page)).locator('gmp-map-3d').evaluate((map,view)=>{
      map.stopCameraAnimation();Object.assign(map,{center:view.center,range:view.range,heading:view.heading,tilt:view.tilt,roll:view.roll});
    },view);await waitGoogleCameraSettled(page);
  };
}
export async function setGooglePitch(page,degrees){
  assert([15,45].includes(degrees));
  await (await googleMapFrame(page)).locator('gmp-map-3d').evaluate((map,pitch)=>{map.tilt=90-pitch;},degrees);
  const view=await waitGoogleCameraSettled(page);assert(Math.abs(view.tilt-(90-degrees))<.1);
}

/** Native pointer input plus owned native-map draw submissions. Neither an
 * animation callback nor a camera event alone can satisfy this measurement.
 * This measures WebGL submission, not physical display presentation; require
 * observable native SDK rendering and never replace it with RAF on failure.
 */
export async function measureGoogleNavigation(page,{gesture='pan'}={}){
  assert(['pan','rotation'].includes(gesture));
  const frame=await googleMapFrame(page),map=frame.locator('gmp-map-3d'),box=await map.boundingBox();assert(box);
  const frameBox=await page.locator('[data-map-renderer="google-maps"] iframe').boundingBox();assert(frameBox);
  await frame.evaluate(offset=>{
    const map=document.querySelector('gmp-map-3d'),draw=window.__rockdevGoogleDrawProbe;
    if(!draw||!map?.cameraPosition)throw Error('Observable native draw and physical camera required');
    let dragging=false,started=false,last,lastMotion=-Infinity,downs=0,moves=0,untrusted=0,shiftedMoves=0,priorInput;
    const queue=[],responses=[],intervals=[],cadence=[];
    const initial={lat:map.cameraPosition.lat,lng:map.cameraPosition.lng,altitude:map.cameraPosition.altitude,heading:map.heading,tilt:map.tilt};let peakHeading=0,peakTilt=0;
    const angle=(a,b)=>Math.abs((a-b+540)%360-180);
    const stamp=event=>event.timeStamp>1e12?event.timeStamp-performance.timeOrigin:event.timeStamp;
    const enqueue=event=>{const at=stamp(event);queue.push({at,received:performance.now(),kind:event.type,
      x:event.clientX+offset.x,y:event.clientY+offset.y});return at;};
    const down=event=>{dragging=true;started=false;last=undefined;priorInput=undefined;downs++;enqueue(event);};
    const up=()=>{dragging=false;};
    const move=event=>{
      if(!dragging)return;
      const coalesced=event.getCoalescedEvents?.(),samples=coalesced?.length?coalesced:[event];
      for(const sample of samples){moves++;if(!sample.isTrusted)untrusted++;if(sample.shiftKey)shiftedMoves++;const at=enqueue(sample);
        if(!started){started=true;last=at;}if(priorInput!==undefined)cadence.push(at-priorInput);priorInput=at;}
    };
    map.addEventListener('pointerdown',down,true);map.addEventListener('pointermove',move,true);window.addEventListener('pointerup',up,true);
    draw.start(map,frame=>{
      const now=frame.epochMs-performance.timeOrigin;lastMotion=now;
      peakHeading=Math.max(peakHeading,angle(map.heading,initial.heading));peakTilt=Math.max(peakTilt,Math.abs(map.tilt-initial.tilt));
      if(last!==undefined)intervals.push(now-last);last=dragging?now:undefined;
      for(const {at,received,kind,x,y} of queue.splice(0))responses.push({kind,x,y,frameEpochMs:frame.epochMs,
        totalMs:now-at,deliveryMs:received-at,frameMs:now-received});
    });
    window.__rockdevPanProbe={
      settled:()=>!dragging&&performance.now()-lastMotion>=350,
      finish:()=>{
        const evidence=draw.stop();map.removeEventListener('pointerdown',down,true);map.removeEventListener('pointermove',move,true);window.removeEventListener('pointerup',up,true);
        const sorted=intervals.toSorted((a,b)=>a-b),delivery=cadence.toSorted((a,b)=>a-b),eye=map.cameraPosition;
        return {metric:evidence.metric,instrumentation:evidence.instrumentation,draws:evidence.draws,frames:evidence.frames.length,medianFrameMs:sorted[Math.floor(sorted.length*.5)],
          p95FrameMs:sorted[Math.floor(sorted.length*.95)],longestFrameMs:sorted.at(-1),pointerResponses:responses,
          pendingPointerMoves:queue.filter(item=>item.kind==='pointermove').length,downCount:downs,moves,untrustedMoves:untrusted,shiftedMoves,
          inputCadenceMedianMs:delivery[Math.floor(delivery.length*.5)],inputCadenceP95Ms:delivery[Math.floor(delivery.length*.95)],
          peakHeadingChangedDegrees:peakHeading,peakTiltChangedDegrees:peakTilt,
          cameraMovedMetres:Math.hypot((eye.lng-initial.lng)*111320*Math.cos(eye.lat*Math.PI/180),(eye.lat-initial.lat)*111320,eye.altitude-initial.altitude)};
      },
    };
  },{x:frameBox.x,y:frameBox.y});
  // Firefox's native dispatcher locates only this instrumented owned tab.
  await page.evaluate(()=>{window.__rockdevPanProbe={provider:'google-maps'};});
  let pointer,result;const sent=[],lateness=[];
  try{
    const rotation=gesture==='rotation';
    pointer=hasFirefoxPointer(page)?await firefoxPointerActions(page,{nativeStream:true,button:'left',shiftKey:rotation}):
      await chromiumPointerActions(page,{shiftKey:rotation});
    const x=box.x+box.width*(rotation?.38:.2),y=box.y+box.height*.48,dx=Math.min(rotation?80:140,box.width*.18);
    for(let round=0;round<3;round++){
      const from=x+(round%2?dx:0),to=x+(round%2?0:dx);
      if(pointer.drag){const stream=await pointer.drag({from,to,y,rotation,round,buttonDwellMs:0});sent.push(...stream.sent);lateness.push(...stream.lateness);}
      else{
        await pointer.move(from,y);await pointer.down({button:'left'});
        const points=Array.from({length:45},(_,index)=>{const step=index+1;return[from+(to-from)*step/45,
          y+(rotation?(round%2?10:-10)*step/45:Math.sin(step/45*Math.PI)*12)];});
        const stream=await dispatchPointerStream((x,y)=>pointer.move(x,y),points);sent.push(...stream.sent);lateness.push(...stream.lateness);
        await pointer.up();
      }
      await frame.waitForFunction(()=>window.__rockdevPanProbe.settled(),undefined,{timeout:15000});
      if(await frame.evaluate(()=>typeof window.__rockdevGoogleDrawProbe?.steady==='function'))await waitGoogleCameraSettled(page);
    }
  }finally{
    await pointer?.up().catch(()=>undefined);await pointer?.dispose?.();
    result=await frame.evaluate(()=>{const result=window.__rockdevPanProbe.finish();delete window.__rockdevPanProbe;return result;});
    await page.evaluate(()=>{delete window.__rockdevPanProbe;});
  }
  Object.assign(result,summarizePointerResponses(result.pointerResponses),summarizeDispatchedResponses(result.pointerResponses,sent));
  delete result.pointerResponses;
  Object.assign(result,{gesture,inputTransport:pointer.kind,dispatchLatenessMaxMs:Math.max(...lateness),
    metricLimit:'WebGL draw submission after physical-camera change, not display presentation',rotationInput:gesture==='rotation'?'Shift-left-drag':'left-drag'});
  console.log(JSON.stringify({googleNavigation:result}));
  assert.equal(result.metric,'native-map-webgl-draw-camera-frame-v1');assert.equal(result.downCount,3);
  assert.equal(result.moves,135);assert.equal(result.dispatchedMoves,135);assert.equal(result.untrustedMoves,0);
  assert.equal(result.pendingPointerMoves,0);assert.equal(result.inputSamples,result.moves);
  assert(result.frames>=10&&result.draws>=result.frames,'Opaque or unobserved SDK rendering cannot qualify');
  assert(result.cameraMovedMetres>1,'Native physical camera must move');
  if(gesture==='rotation'){
    assert.equal(result.shiftedMoves,result.moves,'Every native rotation sample must carry Shift');
    assert(result.peakHeadingChangedDegrees>.57&&result.peakTiltChangedDegrees>.57,
      'The native rotation gesture must visibly change both heading and tilt');
  }
  return result;
}
