import {useLayoutEffect,useRef,useState} from 'react';
import type {GeologyContextResponse,GeologyContextUnit,MapLayerInspection} from '@topomare/rockdev-contracts';
export interface MapContextPoint {coordinate:[number,number];x:number;y:number}
export function MapContextMenu({point,onClose,onOpenSheet,onHighlightUnit,actions,geology,geologyLoading,geologyError,context,contextLoading,contextError}:{point:MapContextPoint;onClose:()=>void;
  onHighlightUnit?:(unit:GeologyContextUnit)=>void;
  onOpenSheet?:(code:string)=>void;
  geology?:MapLayerInspection;geologyLoading?:boolean;geologyError?:string;
  context?:GeologyContextResponse['samples'][number];contextLoading?:boolean;contextError?:string;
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
    <div className="map-context-geology"><strong>Mapped geological unit</strong>
      {contextLoading?<span>Reading mapped unit…</span>:contextError?<span>{contextError}</span>:context?.status==='MISSING'&&!context.units.length?<span>No mapped unit at this point.</span>:
        context?.units.length?<div className="map-context-units">
          {context.interpretation&&context.interpretation!=='VERIFIED'?<span>{context.interpretation==='UNKNOWN'?'Unknown printed region':context.interpretation==='CONFLICT'?'Conflicting printed interpretations':'Provisional 1:50,000 interpretation'} · does not prevent scanning</span>:null}
          {context.status==='AMBIGUOUS'?<span>Multiple mapped units overlap this point:</span>:null}
          {context.units.map(unit=><div key={`${unit.sourceId}:${unit.unitId}`}>
            <strong>{unit.name}</strong><small>{[unit.lithology,unit.age].filter(Boolean).join(' · ')}</small>
            {onHighlightUnit?<button type="button" onClick={()=>onHighlightUnit(unit)}>Highlight mapped unit</button>:null}
            {unit.sheetCode&&onOpenSheet?<button type="button" onClick={()=>{onOpenSheet(unit.sheetCode!);onClose();}}>Open {unit.sheetCode} · {unit.legendSymbol??'unresolved symbol'}</button>:null}
            <small>{unit.unitId} · LNEG 1:{unit.scaleDenominator.toLocaleString()} · {unit.sourceId}</small>
          </div>)}
          {context.degradedFallback?<span className="map-context-fallback">No verified 1:50,000 vector unit covers this point. The mapped unit above uses its stated coarser scale.</span>:null}
          {context.referenceUnits?.length?<div><strong>Coarser verified reference</strong>{context.referenceUnits.map(unit=><small key={unit.unitId}>{unit.name} · 1:{unit.scaleDenominator.toLocaleString()}</small>)}</div>:null}
          {context.boundaryUncertain?<small>Within the mapped contact uncertainty band; confirm against the original sheet.</small>:null}
        </div>:null}
      <strong>LNEG 1:50,000 sheet image</strong>
      {geologyLoading?<span>Reading LNEG sheets…</span>:geologyError?<span>{geologyError}</span>:
        publishedSheets.length?publishedSheets.map(sheet=>onOpenSheet
          ?<button type="button" key={sheet.code} role="menuitem" onClick={()=>{onOpenSheet(sheet.code);onClose();}}>
            Open {sheet.code} · {sheet.title} legend</button>
          :<a key={sheet.code} role="menuitem" href={sheet.url} target="_blank" rel="noreferrer">{sheet.code} · {sheet.title} legend</a>)
          :<span>No published LNEG sheet at this point.</span>}
      <small>Mapped units describe regional context, not confirmed material at a particular rock.</small></div>
    {actions.map(action=><button type="button" role="menuitem" key={action.label} disabled={action.disabled} onClick={()=>{onClose();action.run();}}>{action.label}</button>)}
  </div>;
}
