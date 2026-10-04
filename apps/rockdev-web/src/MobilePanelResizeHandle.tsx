import {useLanguage} from "./language.js";
import {nextSheetDetent,settleSheetDetent,type SheetDetent} from "./mobile-sheet.js";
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

/** A mobile bottom-sheet handle whose only resting positions are closed, card, and full. */
export function MobilePanelResizeHandle({
  detent,
  canCard,
  onDetentChange,
}: {
  detent: SheetDetent;
  canCard: boolean;
  onDetentChange: (detent: SheetDetent) => void;
}) {
  const {t}=useLanguage();
  const drag=useRef<DragState|null>(null);
  const frame=useRef<number|undefined>(undefined);
  const handle=useRef<HTMLDivElement|null>(null);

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
    onDetentChange(settleSheetDetent(current.startDetent,current.startHeight,current.currentHeight,window.innerHeight,canCard,current.velocityY));
  };

  const onPointerDown=(event:PointerEvent<HTMLDivElement>)=>{
    if(!event.isPrimary||(event.pointerType==="mouse"&&event.button!==0))return;
    const element=rail();
    if(!element)return;
    const now=performance.now(),height=element.getBoundingClientRect().height;
    drag.current={startDetent:detent,pointerId:event.pointerId,startY:event.clientY,startHeight:height,
      currentHeight:height,previousY:event.clientY,previousTime:now,velocityY:0};
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  const onPointerMove=(event:PointerEvent<HTMLDivElement>)=>{
    const current=drag.current;
    if(!current||current.pointerId!==event.pointerId)return;
    const now=performance.now(),elapsed=Math.max(1,now-current.previousTime);
    current.velocityY=(event.clientY-current.previousY)/elapsed;
    current.previousY=event.clientY;current.previousTime=now;
    current.currentHeight=current.startHeight+(current.startY-event.clientY);
    if(frame.current===undefined)frame.current=requestAnimationFrame(()=>{
      frame.current=undefined;
      if(drag.current)applyPreview(drag.current.currentHeight);
    });
  };
  const onKeyDown=(event:KeyboardEvent<HTMLDivElement>)=>{
    const direction=event.key==="ArrowUp"||event.key==="PageUp"||event.key==="End"?"up":
      event.key==="ArrowDown"||event.key==="PageDown"||event.key==="Home"?"down":undefined;
    if(!direction)return;
    event.preventDefault();
    if(event.key==="Home")onDetentChange("closed");
    else if(event.key==="End")onDetentChange("full");
    else onDetentChange(nextSheetDetent(detent,direction,canCard));
  };
  const index=detent==="closed"?0:detent==="card"?1:2;
  return <div ref={handle} className="mobile-panel-resize-handle" role="slider" tabIndex={0}
    aria-label={t("Resize bottom panel")} aria-orientation="vertical"
    aria-valuemin={0} aria-valuemax={2} aria-valuenow={index}
    aria-valuetext={t(detent==="closed"?"Panel closed":detent==="card"?"Compact card":"Full panel")}
    style={{"--rockdev-sheet-detent-index":index} as CSSProperties}
    onPointerDown={onPointerDown} onPointerMove={onPointerMove}
    onPointerUp={finish} onPointerCancel={()=>finish()} onLostPointerCapture={()=>finish()}
    onKeyDown={onKeyDown}>
    <span aria-hidden="true"/>
  </div>;
}
