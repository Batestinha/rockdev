import {CameraEventType,type Viewer} from 'cesium';

type Point={x:number;y:number};
type Movement={startPosition:Point;endPosition:Point};
type Pinch={distance:Movement;angleAndHeight:Movement};
type Pair={x:number;y:number;distance:number;angle:number};

/** Pinch follows the ratio between the fingers, independently of the reduced
 * mouse zoom multiplier. Keep Cesium's terrain picking and collision path.
 * The pinned 1.146 aggregator quarters touch distances before handleZoom;
 * that pixel delta was making an ordinary pinch only 0.13 zoom levels.
 * Also distinguish zoom from orbit and support a parallel horizontal drag.
 * This observes native events; single-touch pan and native picking are intact.
 */
export function attachCesiumTouchInput(viewer:Viewer){
  const controller=viewer.scene.screenSpaceCameraController as typeof viewer.scene.screenSpaceCameraController&{
    update:(...args:unknown[])=>unknown;
    _aggregator?:{getMovement:(type:number,modifier?:number)=>unknown};
  };
  controller.inertiaZoom=0;controller.zoomFactor=1.25;
  const aggregator=controller._aggregator;
  if(!aggregator)return()=>{};
  const canvas=viewer.canvas,points=new Map<number,Point>(),read=aggregator.getMovement,update=controller.update;
  let origin:Pair|undefined,current:Pair|undefined,lastX=0,mode:'pinch'|'orbit'|undefined;
  let frame=0,cachedFrame=-1,cached:Pinch|undefined;
  const angle=(a:number,b:number)=>Math.atan2(Math.sin(a-b),Math.cos(a-b));
  const pair=():Pair|undefined=>{
    if(points.size!==2)return;const [a,b]=[...points.values()] as [Point,Point];
    return {x:(a.x+b.x)/2,y:(a.y+b.y)/2,distance:Math.hypot(a.x-b.x,a.y-b.y),angle:Math.atan2(b.y-a.y,b.x-a.x)};
  };
  const down=(e:PointerEvent)=>{
    if(e.pointerType!=='touch')return;
    if(!points.size){origin=undefined;current=undefined;mode=undefined;}
    points.set(e.pointerId,{x:e.clientX,y:e.clientY});current=pair();
    if(current){origin=current;lastX=current.x;mode=undefined;}
  };
  const move=(e:PointerEvent)=>{if(points.has(e.pointerId)){points.set(e.pointerId,{x:e.clientX,y:e.clientY});current=pair()??current;}};
  const up=(e:PointerEvent)=>{points.delete(e.pointerId);};
  const clear=()=>{points.clear();origin=undefined;current=undefined;mode=undefined;};
  const adapted=function(this:typeof aggregator,type:number,modifier?:number){
    const value=read.call(this,type,modifier);
    if(type!==CameraEventType.PINCH||modifier!==undefined||!value||!origin||!current)return value;
    if(cachedFrame===frame)return cached;
    const native=value as Pinch;
    if(!native.distance||!native.angleAndHeight)return value;
    const spread=Math.abs(current.distance-origin.distance),travel=Math.hypot(current.x-origin.x,current.y-origin.y),
      twist=Math.abs(angle(current.angle,origin.angle))*origin.distance/2;
    const pending=!mode;
    if(!mode&&Math.max(spread,travel,twist)>=4)mode=spread>Math.max(travel,twist)*1.3?'pinch':'orbit';
    const distance=native.distance,tilt=native.angleAndHeight;
    const zoom=mode==='pinch'&&distance.startPosition.y>0&&distance.endPosition.y>0?
      (1-(pending?origin.distance/4:distance.startPosition.y)/distance.endPosition.y)*canvas.clientHeight/controller.zoomFactor:0;
    const horizontal=mode==='orbit'?-(current.x-(pending?origin.x:lastX))*Math.PI/180*.25*canvas.clientWidth/12:0;
    const twistDelta=pending?-angle(current.angle,origin.angle)*canvas.clientWidth/12:tilt.endPosition.x-tilt.startPosition.x;
    const tiltDelta=pending?(current.y-origin.y)/4:tilt.endPosition.y-tilt.startPosition.y;
    // Native terrain orbit uses a 1.77 maximum rotation rate and divides by
    // canvas height. Cancel that viewport dependence: about .25 degrees per
    // CSS pixel, including browsers with different toolbar/sheet heights.
    const tiltScale=canvas.clientHeight/(1.77*180);
    lastX=current.x;
    cached={distance:{startPosition:distance.startPosition,endPosition:{x:distance.endPosition.x,y:distance.startPosition.y+zoom}},
      angleAndHeight:{startPosition:tilt.startPosition,endPosition:mode==='orbit'?
        {x:tilt.startPosition.x+twistDelta+horizontal,y:tilt.startPosition.y+tiltDelta*tiltScale}:tilt.startPosition}};
    cachedFrame=frame;return cached;
  };
  const wrapped:typeof update=function(this:typeof controller,...args){
    frame++;const zoomFactor=controller.zoomFactor;
    // handleZoom also caps each frame relative to this multiplier. Use the
    // native touch allowance so coalesced/fast pinches do not lose most of
    // their distance. The ratio adapter divides by the same value below.
    if(points.size===2)controller.zoomFactor=5;
    try{return update.apply(this,args);}finally{controller.zoomFactor=zoomFactor;}
  };
  aggregator.getMovement=adapted;controller.update=wrapped;
  canvas.addEventListener('pointerdown',down,{capture:true,passive:true});canvas.addEventListener('pointermove',move,{capture:true,passive:true});
  canvas.addEventListener('pointerup',up,true);canvas.addEventListener('pointercancel',up,true);
  canvas.ownerDocument.defaultView?.addEventListener('blur',clear);
  return()=>{
    clear();if(aggregator.getMovement===adapted)aggregator.getMovement=read;if(controller.update===wrapped)controller.update=update;
    canvas.removeEventListener('pointerdown',down,true);canvas.removeEventListener('pointermove',move,true);
    canvas.removeEventListener('pointerup',up,true);canvas.removeEventListener('pointercancel',up,true);canvas.ownerDocument.defaultView?.removeEventListener('blur',clear);
  };
}
