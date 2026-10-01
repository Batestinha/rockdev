import {useLanguage} from './language.js';
import {useEffect,useRef,useState,type KeyboardEvent,type PointerEvent} from 'react';

const MIN_HEIGHT=18;
const MAX_HEIGHT=90;
const INITIAL_HEIGHT=28;

function clampHeight(value:number){return Math.max(MIN_HEIGHT,Math.min(MAX_HEIGHT,value));}

/** Resize only the fixed mobile sheet. The map frame keeps its dimensions while dragging. */
export function MobilePanelResizeHandle(){
  const {t}=useLanguage();
  const [height,setHeight]=useState(INITIAL_HEIGHT);
  const drag=useRef<{pointerId:number;startY:number;startHeight:number;currentHeight:number}|null>(null);
  const panel=useRef<HTMLElement|null>(null);
  const frame=useRef<number|undefined>(undefined);
  const handle=useRef<HTMLDivElement|null>(null);
  useEffect(()=>{
    const rail=handle.current?.closest<HTMLElement>('.rockdev-tool-rail');if(!rail)return;
    const measure=()=>{const rect=rail.getBoundingClientRect();if(getComputedStyle(rail).position==='fixed'&&rect.height>0)setHeight(rect.height/window.innerHeight*100);};
    const observer=new ResizeObserver(measure);observer.observe(rail);measure();
    return()=>{observer.disconnect();if(frame.current!==undefined)cancelAnimationFrame(frame.current);};
  },[]);
  const apply=(next:number)=>{
    const value=clampHeight(next);
    panel.current?.closest<HTMLElement>('.rockdev-map-workspace')?.style.setProperty('--rockdev-mobile-panel-height',`${value}dvh`);
    return value;
  };
  const finish=()=>{
    if(frame.current!==undefined)cancelAnimationFrame(frame.current);
    frame.current=undefined;
    if(drag.current)setHeight(apply(drag.current.currentHeight));
    drag.current=null;
  };
  const onPointerDown=(event:PointerEvent<HTMLDivElement>)=>{
    if(!event.isPrimary||event.pointerType==='mouse'&&event.button!==0)return;
    const rail=event.currentTarget.closest<HTMLElement>('.rockdev-tool-rail');
    if(!rail)return;
    panel.current=rail;
    drag.current={pointerId:event.pointerId,startY:event.clientY,
      startHeight:rail.getBoundingClientRect().height/window.innerHeight*100,currentHeight:height};
    event.currentTarget.setPointerCapture(event.pointerId);
    // touch-action handles touch scrolling without suppressing later taps.
    if(event.pointerType==='mouse')event.preventDefault();
  };
  const onPointerMove=(event:PointerEvent<HTMLDivElement>)=>{
    const current=drag.current;
    if(!current||current.pointerId!==event.pointerId)return;
    current.currentHeight=clampHeight(current.startHeight+(current.startY-event.clientY)/window.innerHeight*100);
    if(frame.current===undefined)frame.current=requestAnimationFrame(()=>{
      frame.current=undefined;
      if(drag.current)apply(drag.current.currentHeight);
    });
  };
  const onKeyDown=(event:KeyboardEvent<HTMLDivElement>)=>{
    const delta=event.key==='ArrowUp'?5:event.key==='ArrowDown'?-5:
      event.key==='PageUp'?20:event.key==='PageDown'?-20:0;
    if(!delta&&!['Home','End'].includes(event.key))return;
    event.preventDefault();
    panel.current=event.currentTarget.closest<HTMLElement>('.rockdev-tool-rail');
    setHeight(apply(event.key==='Home'?MIN_HEIGHT:event.key==='End'?MAX_HEIGHT:height+delta));
  };
  return <div ref={handle} className="mobile-panel-resize-handle" role="separator" tabIndex={0}
    aria-label={t("Resize bottom panel")} aria-orientation="horizontal"
    aria-valuemin={MIN_HEIGHT} aria-valuemax={MAX_HEIGHT} aria-valuenow={Math.round(height)}
    aria-valuetext={`${Math.round(height)} percent of screen height`}
    onPointerDown={onPointerDown} onPointerMove={onPointerMove}
    onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
    onKeyDown={onKeyDown}>
    <span aria-hidden="true"/>
  </div>;
}
