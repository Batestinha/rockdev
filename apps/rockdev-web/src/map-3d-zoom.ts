/** One quarter zoom level for discrete controls. Pixel wheels/trackpads remain
 * proportional; modifier shortcuts stay with the browser. */
export const MAP_3D_ZOOM_STEP=.25;
export function wheelZoomDelta(event:Pick<WheelEvent,'deltaY'|'deltaMode'>){
  const pixels=event.deltaY*(event.deltaMode===1?100/3:event.deltaMode===2?400:1);
  return Math.max(-.5,Math.min(.5,-pixels/400));
}
export function attach3DZoomInput(element:HTMLElement,change:(delta:number,event?:WheelEvent)=>void,enabled:()=>boolean){
  const eligible=(event:MouseEvent|KeyboardEvent)=>enabled()&&!event.ctrlKey&&!event.metaKey&&!event.altKey;
  const wheel=(event:WheelEvent)=>{
    if(event.ctrlKey||event.metaKey){event.stopImmediatePropagation();return;}
    if(!eligible(event)||event.shiftKey||!Number.isFinite(event.deltaY)||!event.deltaY)return;
    event.preventDefault();event.stopImmediatePropagation();change(wheelZoomDelta(event),event);
  };
  const key=(event:KeyboardEvent)=>{
    if(!eligible(event)||!['+','=','-','_'].includes(event.key))return;
    if((event.composedPath()[0] as Element)?.closest?.('input,textarea,select,button,[contenteditable="true"]'))return;
    event.preventDefault();event.stopImmediatePropagation();change(['+','='].includes(event.key)?MAP_3D_ZOOM_STEP:-MAP_3D_ZOOM_STEP);
  };
  element.addEventListener('wheel',wheel,{capture:true,passive:false});element.addEventListener('keydown',key,true);
  return()=>{element.removeEventListener('wheel',wheel,true);element.removeEventListener('keydown',key,true);};
}
