import {useLayoutEffect,useRef,useState} from 'react';
import type {GeologyContextResponse,LnegContextResponse,LnegMapSummary,LnegUnit,MapLayerInspection} from '@topomare/rockdev-contracts';
export interface MapContextPoint {coordinate:[number,number];x:number;y:number}
export function MapContextMenu({point,onClose,onOpenSheet,onOpenMap,onHighlightUnit,actions,geology,geologyLoading,geologyError,context,contextLoading,contextError}:{point:MapContextPoint;onClose:()=>void;
  onHighlightUnit?:(unit:LnegUnit)=>void;onOpenMap?:(map:LnegMapSummary)=>void;
  onOpenSheet?:(code:string)=>void;
  geology?:MapLayerInspection;geologyLoading?:boolean;geologyError?:string;
  context?:LnegContextResponse['samples'][number]|GeologyContextResponse['samples'][number];contextLoading?:boolean;contextError?:string;
  actions:{label:string;run:()=>void;disabled?:boolean}[]}) {
  const ref=useRef<HTMLDivElement>(null),[position,setPosition]=useState({left:point.x,top:point.y});
  useLayoutEffect(()=>{
    const menu=ref.current!,previous=document.activeElement;
    const place=()=>{
      const rect=menu.getBoundingClientRect();
      const left=Math.max(8,Math.min(point.x,window.innerWidth-rect.width-8));
      const top=Math.max(8,Math.min(point.y,window.innerHeight-rect.height-8));
      setPosition(current=>current.left===left&&current.top===top?current:{left,top});
    };
    place();
    const resize=new ResizeObserver(place);
    resize.observe(menu);
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const dismiss=(e:PointerEvent)=>{if(!menu.contains(e.target as Node))onClose();};
    const close=()=>onClose();
    document.addEventListener('pointerdown',dismiss);window.addEventListener('resize',close);window.addEventListener('scroll',close,true);
    return()=>{resize.disconnect();document.removeEventListener('pointerdown',dismiss);window.removeEventListener('resize',close);window.removeEventListener('scroll',close,true);
      if(menu.contains(document.activeElement)&&previous instanceof HTMLElement)previous.focus();};
  },[point,onClose]);
  const publishedSheets=geology?.samples[0]?.sheets?.filter(sheet=>sheet.published)??[];
  const live=context&&'selectedScale' in context?context:undefined;
  const frozen=context&&!('selectedScale' in context)?context:undefined;
  return <div ref={ref} className="map-context-menu" role="menu" aria-label="Actions at map coordinates" style={position}
    onContextMenu={e=>e.preventDefault()} onKeyDown={e=>{
      if(e.key==='Escape'){e.preventDefault();onClose();return;}
      if(!['Tab','ArrowDown','ArrowUp','Home','End'].includes(e.key))return;e.preventDefault();
      const items=[...ref.current!.querySelectorAll<HTMLElement>('a[href],button:not(:disabled)')],at=items.indexOf(document.activeElement as HTMLElement);
      const forward=e.key==='ArrowDown'||(e.key==='Tab'&&!e.shiftKey);
      items[e.key==='Home'?0:e.key==='End'?items.length-1:(at+(forward?1:-1)+items.length)%items.length]?.focus();
    }}>
    <div className="map-context-coordinate">{point.coordinate[1].toFixed(6)}, {point.coordinate[0].toFixed(6)}</div>
    <div className="map-context-geology"><strong>Mapped geological unit</strong>
      {contextLoading?<span>Reading mapped unit…</span>:contextError?<span>{contextError}</span>:live?.status==='MISSING'?<span>No LNEG lithology polygon at this point.</span>:null}
      {live?.units.map(unit=><div className="map-context-units" key={`${unit.collectionId}:${unit.featureId}`}>
        <strong>{unit.name}</strong><small>{[unit.lithology,unit.age].filter(Boolean).join(' · ')}</small>
        <small>LNEG 1:{unit.scale.toLocaleString()} · {unit.collectionId} · feature {unit.featureId}</small>
        {onHighlightUnit?<button type="button" onClick={()=>onHighlightUnit(unit)}>Highlight mapped unit</button>:null}
      </div>)}
      {live?<><strong>Matching local maps</strong>{live.maps.length?live.maps.map(map=>onOpenMap
        ?<button type="button" key={map.id} role="menuitem" onClick={()=>{onOpenMap(map);onClose();}}>{map.title} · 1:{map.scale.toLocaleString()} · printed legend</button>
        :<a key={map.id} role="menuitem" href={map.sourcePage} target="_blank" rel="noreferrer">{map.title}</a>)
        :<span>No local map at the selected scale here.</span>}</>:null}
      {frozen?<><small>Frozen geology from an earlier offline bundle</small>{frozen.units.map(unit=><span key={`${unit.sourceId}:${unit.unitId}`}>{unit.name} · 1:{unit.scaleDenominator.toLocaleString()}</span>)}
        {geologyLoading?<span>Reading retained sheets…</span>:geologyError?<span>{geologyError}</span>:publishedSheets.map(sheet=>onOpenSheet
          ?<button type="button" key={sheet.code} role="menuitem" onClick={()=>{onOpenSheet(sheet.code);onClose();}}>Open {sheet.title}</button>
          :<a key={sheet.code} href={sheet.url} target="_blank" rel="noreferrer">{sheet.title}</a>)}</>:null}
      <small>Mapped units describe regional context, not confirmed material at a particular rock.</small></div>
    {actions.map(action=><button type="button" role="menuitem" key={action.label} disabled={action.disabled} onClick={()=>{onClose();action.run();}}>{action.label}</button>)}
  </div>;
}
