import {useLanguage} from "./language.js";
import {SHEET_DETENTS,nextSheetDetent,settleSheetDetent,type SheetDetent} from "./mobile-sheet.js";
import {useEffect,useRef,type CSSProperties,type KeyboardEvent,type PointerEvent} from "react";

type DragState = {
  startDetent: SheetDetent;
  pointerId: number;
  startY: number;
  startHeight: number;
  currentHeight: number;
  previousY: number;
  previousTime: number;
  velocityY: number;
};

/** A mobile bottom-sheet handle whose only resting positions are the four declared detents. */
export function MobilePanelResizeHandle({
  detent,
  canPeek,
  onDetentChange,
}: {
  detent: SheetDetent;
  canPeek: boolean;
  onDetentChange: (detent: SheetDetent) => void;
}) {
  const {t}=useLanguage();
  const drag=useRef<DragState|null>(null);
  const frame=useRef<number|undefined>(undefined);
  const handle=useRef<HTMLDivElement|null>(null);
  const dragged=useRef(false);

  const rail=()=>handle.current?.closest<HTMLElement>(".rockdev-tool-rail")??null;
  const applyPreview=(height:number)=>{
    const element=rail();
    if(!element)return;
    element.dataset.dragging="true";
    element.style.setProperty("--rockdev-mobile-panel-preview-height",`${Math.max(0,Math.min(window.innerHeight,height))}px`);
  };
  const clearPreview=()=>{
    const element=rail();
    if(!element)return;
    delete element.dataset.dragging;
    element.style.removeProperty("--rockdev-mobile-panel-preview-height");
  };

  useEffect(()=>()=>{
    if(frame.current!==undefined)cancelAnimationFrame(frame.current);
    clearPreview();
  },[]);

  const finish=(event?:PointerEvent<HTMLDivElement>)=>{
    if(frame.current!==undefined)cancelAnimationFrame(frame.current);
    frame.current=undefined;
    const current=drag.current;
    drag.current=null;
    clearPreview();
    if(!current)return;
    if(event&&event.pointerId!==current.pointerId)return;
    onDetentChange(settleSheetDetent(current.startDetent,current.startHeight,current.currentHeight,window.innerHeight,canPeek,current.velocityY));
  };

  const onPointerDown=(event:PointerEvent<HTMLDivElement>)=>{
    if(!event.isPrimary||(event.pointerType==="mouse"&&event.button!==0))return;
    const element=rail();
    if(!element)return;
    const now=performance.now(),height=element.getBoundingClientRect().height;
    drag.current={startDetent:detent,pointerId:event.pointerId,startY:event.clientY,startHeight:height,
      currentHeight:height,previousY:event.clientY,previousTime:now,velocityY:0};
    dragged.current=false;
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  const onPointerMove=(event:PointerEvent<HTMLDivElement>)=>{
    const current=drag.current;
    if(!current||current.pointerId!==event.pointerId)return;
    const now=performance.now(),elapsed=Math.max(1,now-current.previousTime);
    current.velocityY=(event.clientY-current.previousY)/elapsed;
    if(Math.abs(event.clientY-current.startY)>6)dragged.current=true;
    current.previousY=event.clientY;current.previousTime=now;
    current.currentHeight=current.startHeight+(current.startY-event.clientY);
    if(frame.current===undefined)frame.current=requestAnimationFrame(()=>{
      frame.current=undefined;
      if(drag.current)applyPreview(drag.current.currentHeight);
    });
  };
  const onKeyDown=(event:KeyboardEvent<HTMLDivElement>)=>{
    if(event.key==="Enter"||event.key===" "){
      event.preventDefault();onDetentChange(nextSheetDetent(detent,detent==="near-full"?"down":"up",canPeek));return;
    }
    const direction=event.key==="ArrowUp"||event.key==="PageUp"||event.key==="End"?"up":
      event.key==="ArrowDown"||event.key==="PageDown"||event.key==="Home"?"down":undefined;
    if(!direction)return;
    event.preventDefault();
    if(event.key==="Home")onDetentChange("closed");
    else if(event.key==="End")onDetentChange("near-full");
    else onDetentChange(nextSheetDetent(detent,direction,canPeek));
  };
  const index=SHEET_DETENTS.indexOf(detent);
  return <div ref={handle} className="mobile-panel-resize-handle" role="slider" tabIndex={0}
    aria-label={t("Resize bottom panel")} aria-orientation="vertical"
    aria-valuemin={0} aria-valuemax={3} aria-valuenow={index}
    aria-valuetext={t(detent==="closed"?"Panel closed":detent==="peek"?"Panel peek":detent==="intermediate"?"Panel open":"Panel nearly full")}
    style={{"--rockdev-sheet-detent-index":index} as CSSProperties}
    onPointerDown={onPointerDown} onPointerMove={onPointerMove}
    onPointerUp={finish} onPointerCancel={()=>finish()} onLostPointerCapture={()=>finish()}
    onClick={()=>{if(!dragged.current)onDetentChange(nextSheetDetent(detent,detent==="near-full"?"down":"up",canPeek));}}
    onKeyDown={onKeyDown}>
    <span aria-hidden="true"/>
  </div>;
}
