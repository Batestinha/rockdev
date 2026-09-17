import {useLayoutEffect,useRef,useState} from 'react';
export interface MapContextPoint {coordinate:[number,number];x:number;y:number}
export function MapContextMenu({point,onClose,actions}:{point:MapContextPoint;onClose:()=>void;
  actions:{label:string;run:()=>void;disabled?:boolean}[]}) {
  const ref=useRef<HTMLDivElement>(null),[position,setPosition]=useState({left:point.x,top:point.y});
  useLayoutEffect(()=>{
    const menu=ref.current!,previous=document.activeElement;
    const rect=menu.getBoundingClientRect();
    setPosition({left:Math.max(8,Math.min(point.x,window.innerWidth-rect.width-8)),top:Math.max(8,Math.min(point.y,window.innerHeight-rect.height-8))});
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const dismiss=(e:PointerEvent)=>{if(!menu.contains(e.target as Node))onClose();};
    const close=()=>onClose();
    document.addEventListener('pointerdown',dismiss);window.addEventListener('resize',close);window.addEventListener('scroll',close,true);
    return()=>{document.removeEventListener('pointerdown',dismiss);window.removeEventListener('resize',close);window.removeEventListener('scroll',close,true);
      if(menu.contains(document.activeElement)&&previous instanceof HTMLElement)previous.focus();};
  },[point,onClose]);
  return <div ref={ref} className="map-context-menu" role="menu" aria-label="Actions at map coordinates" style={position}
    onContextMenu={e=>e.preventDefault()} onKeyDown={e=>{
      if(e.key==='Escape'||e.key==='Tab'){e.preventDefault();onClose();return;}
      if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;e.preventDefault();
      const items=[...ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')],at=items.indexOf(document.activeElement as HTMLButtonElement);
      items[e.key==='Home'?0:e.key==='End'?items.length-1:(at+(e.key==='ArrowDown'?1:-1)+items.length)%items.length]?.focus();
    }}>
    <div className="map-context-coordinate">{point.coordinate[1].toFixed(6)}, {point.coordinate[0].toFixed(6)}</div>
    {actions.map(action=><button type="button" role="menuitem" key={action.label} disabled={action.disabled} onClick={()=>{onClose();action.run();}}>{action.label}</button>)}
  </div>;
}
