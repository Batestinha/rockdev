import type {GoogleMapElement} from './google-maps-loader.js';

/** Google's native Shift-drag repicks its target near steep terrain, which can
 * collapse the orbit distance or teleport the camera. Keep the target chosen
 * at the start of this gesture, using the SDK's supported direct properties.
 * Ctrl free-look, ordinary pan and wheel remain native. Multitouch has a
 * separate stable-target adapter. */
export function attachGoogleOrbitInput(map:GoogleMapElement,enabled:()=>boolean){
  type Drag={id:number;x:number;y:number;heading:number;tilt:number;range:number;center:GoogleMapElement['center']};
  let drag:Drag|undefined;
  const stop=(event:Event)=>{event.preventDefault();event.stopImmediatePropagation();};
  const finish=()=>{const id=drag?.id;drag=undefined;if(id!==undefined&&map.hasPointerCapture(id))map.releasePointerCapture(id);};
  const down=(event:PointerEvent)=>{
    if(!enabled()||event.pointerType!=='mouse'||event.button!==0||!event.shiftKey||event.ctrlKey||event.metaKey||event.altKey)return;
    stop(event);map.setPointerCapture(event.pointerId);
    drag={id:event.pointerId,x:event.clientX,y:event.clientY,heading:map.heading,tilt:map.tilt,range:map.range,
      center:{lat:map.center.lat,lng:map.center.lng,altitude:map.center.altitude??0}};
  };
  const move=(event:PointerEvent)=>{
    if(!drag||event.pointerId!==drag.id)return;
    stop(event);if(!enabled()||!(event.buttons&1)){finish();return;}
    drag.heading-=(event.clientX-drag.x)*.2;
    // Discard overshoot at the limit, so reversing responds immediately.
    drag.tilt=Math.max(0,Math.min(75,drag.tilt+(event.clientY-drag.y)*.2));
    drag.x=event.clientX;drag.y=event.clientY;
    map.center=drag.center;map.range=drag.range;map.heading=drag.heading;map.tilt=drag.tilt;
  };
  const up=(event:PointerEvent)=>{if(drag&&event.pointerId===drag.id){stop(event);finish();}};
  const frame=map.ownerDocument.defaultView;
  map.addEventListener('pointerdown',down,{capture:true,passive:false});
  map.addEventListener('pointermove',move,{capture:true,passive:false});
  for(const type of ['pointerup','pointercancel','lostpointercapture'] as const)map.addEventListener(type,up,{capture:true,passive:false});
  frame?.addEventListener('blur',finish);
  return()=>{finish();map.removeEventListener('pointerdown',down,true);map.removeEventListener('pointermove',move,true);
    for(const type of ['pointerup','pointercancel','lostpointercapture'] as const)map.removeEventListener(type,up,true);
    frame?.removeEventListener('blur',finish);};
}
