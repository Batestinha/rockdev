import type {GoogleMapElement} from './google-maps-loader.js';

type Point={x:number;y:number};
type Pair=Point&{distance:number;angle:number};
type Gesture={origin:Pair;previous:Pair;mode?:'pinch'|'orbit';center:GoogleMapElement['center'];range:number;heading:number;tilt:number};

/** Own only a multi-touch gesture. Native one-finger pan, taps and feature
 * picking keep their original SDK event target, including its closed shadow
 * tree. Never take pointer capture away from that target. A two-finger orbit
 * retains its starting target instead of repeatedly repicking a nearby cliff.
 */
export function attachGoogleTouchInput(map:GoogleMapElement,enabled:()=>boolean,onBegin:()=>void){
  const frame=map.ownerDocument.defaultView!,points=new Map<number,Point>();
  let gesture:Gesture|undefined,held=false,suppressClick=false,raf:number|undefined,release:number|undefined;
  const pair=():Pair|undefined=>{
    if(points.size!==2)return;const [a,b]=[...points.values()] as [Point,Point];
    return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,distance:Math.hypot(a.x-b.x,a.y-b.y),angle:Math.atan2(b.y-a.y,b.x-a.x)};
  };
  const angle=(a:number,b:number)=>Math.atan2(Math.sin(a-b),Math.cos(a-b));
  const block=(event:Event)=>{if(event.cancelable)event.preventDefault();event.stopImmediatePropagation();};
  const restore=()=>{
    if(release!==undefined)frame.cancelAnimationFrame(release);release=undefined;
    held=false;
  };
  const apply=()=>{
    raf=undefined;const current=pair(),g=gesture;
    if(!g||!current||!enabled()||current.distance<8)return;
    const spread=Math.abs(current.distance-g.origin.distance),travel=Math.hypot(current.x-g.origin.x,current.y-g.origin.y),
      twist=Math.abs(angle(current.angle,g.origin.angle))*g.origin.distance/2;
    if(!g.mode&&Math.max(spread,travel,twist)>=4)g.mode=spread>Math.max(travel,twist)*1.3?'pinch':'orbit';
    if(g.mode==='pinch')g.range=Math.max(2,Math.min(20_000_000,g.range*g.previous.distance/current.distance));
    else if(g.mode==='orbit'){
      g.heading-=(current.x-g.previous.x)*.25+angle(current.angle,g.previous.angle)*180/Math.PI;
      // Apply increments and discard overshoot, so reversing at a limit is immediate.
      g.tilt=Math.max(0,Math.min(75,g.tilt-(current.y-g.previous.y)*.25));
    }
    if(g.mode){
      map.center=g.center;map.range=g.range;map.heading=g.heading;map.tilt=g.tilt;
      g.previous=current;
    }
  };
  const finish=()=>{
    if(raf!==undefined)frame.cancelAnimationFrame(raf);raf=undefined;
    gesture=undefined;points.clear();restore();
  };
  const down=(e:PointerEvent)=>{
    if(!points.size)suppressClick=false;
    if(e.pointerType!=='touch'||!enabled())return;
    if(release!==undefined)restore();
    points.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(points.size===2){
      const origin=pair()!;if(origin.distance<8)return;
      onBegin();held=true;suppressClick=true;map.stopCameraAnimation();
      gesture={origin,previous:origin,center:{lat:map.center.lat,lng:map.center.lng,altitude:map.center.altitude??0},range:map.range,heading:map.heading,tilt:map.tilt};
    }
    if(held)block(e);
  };
  const move=(e:PointerEvent)=>{
    if(!points.has(e.pointerId))return;points.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(held){block(e);if(raf===undefined)raf=frame.requestAnimationFrame(apply);}
  };
  const up=(e:PointerEvent)=>{
    if(!points.has(e.pointerId))return;
    if(held){if(raf!==undefined){frame.cancelAnimationFrame(raf);apply();}if(e.cancelable)e.preventDefault();}
    points.delete(e.pointerId);
    if(!points.size&&held){gesture=undefined;release=frame.requestAnimationFrame(restore);}
  };
  // The SDK saw the first finger go down. Let real release/cancel events end
  // that native pointer, while suppressing its incidental click. A fresh down
  // clears that suppression, so the very next real tap still picks normally.
  const touch=(e:TouchEvent)=>{if(held&&e.type!=='touchend'&&e.type!=='touchcancel')block(e);};
  const click=(e:Event)=>{if(suppressClick)block(e);};
  const key=()=>{suppressClick=false;};
  const visibility=()=>{if(map.ownerDocument.hidden)finish();};
  map.addEventListener('pointerdown',down,{capture:true,passive:false});map.addEventListener('pointermove',move,{capture:true,passive:false});
  map.addEventListener('pointerup',up,{capture:true,passive:false});map.addEventListener('pointercancel',up,{capture:true,passive:false});
  for(const type of ['touchstart','touchmove','touchend','touchcancel'] as const)map.addEventListener(type,touch,{capture:true,passive:false});
  map.addEventListener('gmp-click',click,true);map.addEventListener('click',click,true);map.addEventListener('keydown',key,true);
  frame.addEventListener('blur',finish);map.ownerDocument.addEventListener('visibilitychange',visibility);
  return()=>{
    finish();map.removeEventListener('pointerdown',down,true);map.removeEventListener('pointermove',move,true);
    map.removeEventListener('pointerup',up,true);map.removeEventListener('pointercancel',up,true);
    for(const type of ['touchstart','touchmove','touchend','touchcancel'] as const)map.removeEventListener(type,touch,true);
    map.removeEventListener('gmp-click',click,true);map.removeEventListener('click',click,true);map.removeEventListener('keydown',key,true);
    frame.removeEventListener('blur',finish);map.ownerDocument.removeEventListener('visibilitychange',visibility);
  };
}
