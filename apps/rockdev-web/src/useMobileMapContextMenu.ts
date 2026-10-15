import {useEffect,useRef,type PointerEvent} from 'react';

type Pending={id:number;x:number;y:number;timer:ReturnType<typeof setTimeout>};

/** A deliberate touch hold opens the coordinate actions normally reached with right click. */
export function useMobileMapContextMenu(open:(x:number,y:number)=>void,accept:(target:Element)=>boolean){
  const action=useRef(open);action.current=open;
  const allowed=useRef(accept);allowed.current=accept;
  const pending=useRef<Pending|undefined>(undefined);
  const openedAt=useRef(0);
  const cancel=()=>{if(pending.current)clearTimeout(pending.current.timer);pending.current=undefined;};
  useEffect(()=>cancel,[]);
  const onPointerDown=(event:PointerEvent<HTMLDivElement>)=>{
    cancel();
    if(event.pointerType!=='touch'||!event.isPrimary||(event.target as Node).nodeType!==1||!allowed.current(event.target as Element))return;
    const id=event.pointerId,x=event.clientX,y=event.clientY;
    const timer=setTimeout(()=>{
      pending.current=undefined;openedAt.current=Date.now();action.current(x,y);
    },650);
    pending.current={id,x,y,timer};
  };
  const onPointerMove=(event:PointerEvent<HTMLDivElement>)=>{
    const value=pending.current;
    if(value&&value.id===event.pointerId&&Math.hypot(event.clientX-value.x,event.clientY-value.y)>12)cancel();
  };
  const onPointerEnd=(event:PointerEvent<HTMLDivElement>)=>{
    if(pending.current?.id===event.pointerId)cancel();
  };
  const suppressNative=()=>{cancel();return Date.now()-openedAt.current<1000;};
  return {onPointerDown,onPointerMove,onPointerUp:onPointerEnd,onPointerCancel:onPointerEnd,suppressNative,cancel};
}
