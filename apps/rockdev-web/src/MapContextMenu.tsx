import {useLayoutEffect,useRef,useState} from 'react';
import type {MapLayerInspection} from '@topomare/rockdev-contracts';
export interface MapContextPoint {coordinate:[number,number];x:number;y:number}
export function MapContextMenu({point,onClose,actions,geology,geologyLoading,geologyError}:{point:MapContextPoint;onClose:()=>void;
  geology?:MapLayerInspection;geologyLoading?:boolean;geologyError?:string;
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
  const publishedSheets=geology?.samples[0]?.sheets?.filter(sheet=>sheet.published)??[];
  return <div ref={ref} className="map-context-menu" role="menu" aria-label="Actions at map coordinates" style={position}
    onContextMenu={e=>e.preventDefault()} onKeyDown={e=>{
      if(e.key==='Escape'){e.preventDefault();onClose();return;}
      if(!['Tab','ArrowDown','ArrowUp','Home','End'].includes(e.key))return;e.preventDefault();
      const items=[...ref.current!.querySelectorAll<HTMLElement>('a[href],button:not(:disabled)')],at=items.indexOf(document.activeElement as HTMLElement);
      const forward=e.key==='ArrowDown'||(e.key==='Tab'&&!e.shiftKey);
      items[e.key==='Home'?0:e.key==='End'?items.length-1:(at+(forward?1:-1)+items.length)%items.length]?.focus();
    }}>
    <div className="map-context-coordinate">{point.coordinate[1].toFixed(6)}, {point.coordinate[0].toFixed(6)}</div>
    <div className="map-context-geology"><strong>Geological context</strong>
      {geologyLoading?<span>Reading LNEG sheets…</span>:geologyError?<span>{geologyError}</span>:
        publishedSheets.length?publishedSheets.map(sheet=><a key={sheet.code} role="menuitem" href={sheet.url} target="_blank" rel="noreferrer">
          {sheet.code} · {sheet.title} · complete sheet legend</a>):<span>No published LNEG sheet at this point.</span>}
      <small>LNEG 1:50,000 sheet context; check the printed legend for rock units.</small></div>
    {actions.map(action=><button type="button" role="menuitem" key={action.label} disabled={action.disabled} onClick={()=>{onClose();action.run();}}>{action.label}</button>)}
  </div>;
}
