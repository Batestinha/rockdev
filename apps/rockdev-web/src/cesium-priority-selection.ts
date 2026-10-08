import {Cartesian2,Cartesian3,type Viewer} from 'cesium';
import {selectionOperation,type SelectionOperation,type SelectionGesture} from './priority-selection.js';
import {moveSceneCamera,pickSceneCoordinateAfterRender} from './cesium-map-camera.js';
import type {MapCamera} from './map-view-policy.js';

export function attachCesiumPrioritySelection(viewer:Viewer,mode:()=>SelectionOperation,
  send:(gesture:SelectionGesture)=>void,unavailable:()=>void,camera:MapCamera){
  const canvas=viewer.canvas,controller=viewer.scene.screenSpaceCameraController,cursor=canvas.style.cursor;
  const original={destination:Cartesian3.clone(viewer.camera.positionWC),orientation:{
    direction:Cartesian3.clone(viewer.camera.directionWC),up:Cartesian3.clone(viewer.camera.upWC)}};
  const previous=controller.enableInputs;controller.enableInputs=false;
  moveSceneCamera(viewer,{...camera,bearing:0},-Math.PI/2);canvas.style.cursor='crosshair';
  const rectangle=document.createElement('div');rectangle.className='priority-selection-rectangle';rectangle.hidden=true;canvas.parentElement!.append(rectangle);
  let start:{point:Cartesian2;pointerId:number;operation:SelectionOperation}|undefined,space=false,last=0,disposed=false;
  const point=(event:PointerEvent)=>{const rect=canvas.getBoundingClientRect();return new Cartesian2(event.clientX-rect.left,event.clientY-rect.top);};
  const geometry=async(a:Cartesian2,end:Cartesian2)=>{
    if(Cartesian2.distance(a,end)<5){const hit=await pickSceneCoordinateAfterRender(viewer,end);return hit?{point:hit}:undefined;}
    const points=await Promise.all([a,new Cartesian2(end.x,a.y),end,new Cartesian2(a.x,end.y),a]
      .map(p=>pickSceneCoordinateAfterRender(viewer,p)));
    if(points.some(p=>!p))return;
    return {geometry:{type:'Polygon' as const,coordinates:[points as [number,number][]]}};
  };
  const finish=()=>{if(start&&canvas.hasPointerCapture(start.pointerId))canvas.releasePointerCapture(start.pointerId);start=undefined;rectangle.hidden=true;};
  const down=(event:PointerEvent)=>{if(space||event.button!==0)return;canvas.focus({preventScroll:true});event.preventDefault();event.stopImmediatePropagation();
    start={point:point(event),pointerId:event.pointerId,operation:selectionOperation(event,mode())};canvas.setPointerCapture(event.pointerId);};
  const move=(event:PointerEvent)=>{if(!start)return;event.preventDefault();event.stopImmediatePropagation();const end=point(event);
    rectangle.hidden=Cartesian2.distance(start.point,end)<5;
    Object.assign(rectangle.style,{left:Math.min(start.point.x,end.x)+'px',top:Math.min(start.point.y,end.y)+'px',
      width:Math.abs(end.x-start.point.x)+'px',height:Math.abs(end.y-start.point.y)+'px'});
    if(!rectangle.hidden&&Date.now()-last>150){last=Date.now();const issued=start;
      void geometry(issued.point,end).then(shape=>{if(!disposed&&start===issued&&shape)send({geometry:shape,operation:issued.operation,preview:true});});}};
  const up=(event:PointerEvent)=>{if(!start)return;event.preventDefault();event.stopImmediatePropagation();const issued=start;
    const shape=geometry(issued.point,point(event));finish();
    void shape.then(shape=>{if(disposed)return;if(shape)send({geometry:shape,operation:issued.operation,preview:false});else{send({cancel:true});unavailable();}});};
  const cancel=()=>{finish();send({cancel:true});};
  const click=(event:MouseEvent)=>{if(!space){event.preventDefault();event.stopImmediatePropagation();}};
  const keydown=(event:KeyboardEvent)=>{if((event.target as HTMLElement)?.closest('input,textarea,select,[contenteditable=true]'))return;
    if(event.code==='Space'&&!start){event.preventDefault();space=true;controller.enableInputs=true;canvas.style.cursor='grab';}
    if(event.code==='Escape'){event.preventDefault();cancel();}};
  const keyup=(event:KeyboardEvent)=>{if(event.code==='Space'){space=false;controller.enableInputs=false;canvas.style.cursor='crosshair';}};
  const blur=()=>{space=false;controller.enableInputs=false;cancel();};
  canvas.addEventListener('pointerdown',down,true);canvas.addEventListener('pointermove',move,true);canvas.addEventListener('pointerup',up,true);
  canvas.addEventListener('pointercancel',cancel,true);canvas.addEventListener('click',click,true);
  window.addEventListener('keydown',keydown);window.addEventListener('keyup',keyup);window.addEventListener('blur',blur);
  return ()=>{disposed=true;finish();rectangle.remove();canvas.style.cursor=cursor;controller.enableInputs=previous;
    canvas.removeEventListener('pointerdown',down,true);canvas.removeEventListener('pointermove',move,true);canvas.removeEventListener('pointerup',up,true);
    canvas.removeEventListener('pointercancel',cancel,true);canvas.removeEventListener('click',click,true);
    window.removeEventListener('keydown',keydown);window.removeEventListener('keyup',keyup);window.removeEventListener('blur',blur);
    if(!viewer.isDestroyed()){viewer.camera.setView(original);viewer.scene.requestRender();}send({cancel:true});};
}
