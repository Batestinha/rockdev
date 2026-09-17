import type {Map as MapLibreMap} from 'maplibre-gl';
import type {PrioritySelectedCell,PrioritySelectionGeometry} from '@topomare/rockdev-contracts';
export type SelectionOperation='REPLACE'|'ADD'|'REMOVE'|'TOGGLE';
export type SelectionGesture={geometry:PrioritySelectionGeometry;operation:SelectionOperation;preview:boolean}|{cancel:true};
export function selectionOperation(event:Pick<MouseEvent,'altKey'|'shiftKey'|'ctrlKey'|'metaKey'>,mode:SelectionOperation):SelectionOperation {
  return event.altKey?'REMOVE':event.shiftKey?'ADD':event.ctrlKey||event.metaKey?'TOGGLE':mode;
}
export function combineSelection(current:readonly PrioritySelectedCell[],next:readonly PrioritySelectedCell[],operation:SelectionOperation) {
  const cells=new Map(current.map(c=>[c.id,c]));
  if(operation==='REPLACE')return [...next];
  for(const cell of next)if(operation==='REMOVE'||operation==='TOGGLE'&&cells.has(cell.id))cells.delete(cell.id);else cells.set(cell.id,cell);
  return [...cells.values()];
}
export function attachPrioritySelection(map:MapLibreMap,mode:()=>SelectionOperation,send:(gesture:SelectionGesture)=>void) {
  const canvas=map.getCanvas(),container=map.getContainer(),cursor=canvas.style.cursor;
  const pan=map.dragPan.isEnabled(),box=map.boxZoom.isEnabled(),rotate=map.dragRotate.isEnabled(),double=map.doubleClickZoom.isEnabled();
  let space=false,start:{x:number;y:number;id:number;operation:SelectionOperation}|undefined,last=0;
  const rectangle=document.createElement('div');rectangle.className='priority-selection-rectangle';rectangle.hidden=true;container.append(rectangle);
  map.dragPan.disable();map.boxZoom.disable();map.dragRotate.disable();map.doubleClickZoom.disable();map.easeTo({pitch:0,bearing:0,duration:0});canvas.style.cursor='crosshair';
  const point=(e:PointerEvent)=>{const b=canvas.getBoundingClientRect();return {x:e.clientX-b.left,y:e.clientY-b.top};};
  const geometry=(end:{x:number;y:number}):PrioritySelectionGeometry=>{
    const s=start!;if(Math.hypot(end.x-s.x,end.y-s.y)<5){const p=map.unproject([end.x,end.y]);return {point:[p.lng,p.lat]};}
    const coordinates=[[s.x,s.y],[end.x,s.y],[end.x,end.y],[s.x,end.y],[s.x,s.y]].map(p=>{const l=map.unproject(p as [number,number]);return [l.lng,l.lat] as [number,number];});
    return {geometry:{type:'Polygon',coordinates:[coordinates]}};
  };
  const finish=()=>{if(start&&canvas.hasPointerCapture(start.id))canvas.releasePointerCapture(start.id);start=undefined;rectangle.hidden=true;};
  const down=(event:PointerEvent)=>{if(space||event.button!==0)return;canvas.focus({preventScroll:true});event.preventDefault();event.stopImmediatePropagation();const p=point(event);
    start={...p,id:event.pointerId,operation:selectionOperation(event,mode())};canvas.setPointerCapture(event.pointerId);};
  const move=(event:PointerEvent)=>{if(!start)return;event.preventDefault();event.stopImmediatePropagation();const p=point(event);
    rectangle.hidden=Math.hypot(p.x-start.x,p.y-start.y)<5;rectangle.style.left=`${Math.min(p.x,start.x)}px`;rectangle.style.top=`${Math.min(p.y,start.y)}px`;
    rectangle.style.width=`${Math.abs(p.x-start.x)}px`;rectangle.style.height=`${Math.abs(p.y-start.y)}px`;
    if(!rectangle.hidden&&Date.now()-last>150){last=Date.now();send({geometry:geometry(p),operation:start.operation,preview:true});}};
  const up=(event:PointerEvent)=>{if(!start)return;event.preventDefault();event.stopImmediatePropagation();
    send({geometry:geometry(point(event)),operation:start.operation,preview:false});finish();};
  const cancel=()=>{finish();send({cancel:true});};
  const click=(event:MouseEvent)=>{if(!space){event.preventDefault();event.stopImmediatePropagation();}};
  const keydown=(event:KeyboardEvent)=>{if((event.target as HTMLElement)?.closest('input,textarea,select,[contenteditable=true]'))return;
    if(event.code==='Space'&&!start){event.preventDefault();space=true;map.dragPan.enable();canvas.style.cursor='grab';}
    if(event.code==='Escape'){event.preventDefault();cancel();}};
  const keyup=(event:KeyboardEvent)=>{if(event.code==='Space'){space=false;map.dragPan.disable();canvas.style.cursor='crosshair';}};
  const blur=()=>{space=false;map.dragPan.disable();canvas.style.cursor='crosshair';cancel();};
  canvas.addEventListener('pointerdown',down,true);canvas.addEventListener('pointermove',move,true);canvas.addEventListener('pointerup',up,true);
  canvas.addEventListener('pointercancel',cancel,true);canvas.addEventListener('click',click,true);
  window.addEventListener('keydown',keydown);window.addEventListener('keyup',keyup);window.addEventListener('blur',blur);
  return ()=>{finish();rectangle.remove();canvas.style.cursor=cursor;
    canvas.removeEventListener('pointerdown',down,true);canvas.removeEventListener('pointermove',move,true);canvas.removeEventListener('pointerup',up,true);
    canvas.removeEventListener('pointercancel',cancel,true);canvas.removeEventListener('click',click,true);
    window.removeEventListener('keydown',keydown);window.removeEventListener('keyup',keyup);window.removeEventListener('blur',blur);
    if(pan)map.dragPan.enable();else map.dragPan.disable();if(box)map.boxZoom.enable();if(rotate)map.dragRotate.enable();if(double)map.doubleClickZoom.enable();send({cancel:true});};
}
