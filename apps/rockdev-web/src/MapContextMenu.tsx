import {useLanguage} from './language.js';
import {useLayoutEffect,useRef,useState} from 'react';
import type {GeologyContextResponse,LnegContextResponse,LnegMapSummary,LnegUnit,MapLayerInspection} from '@topomare/rockdev-contracts';
export interface MapContextPoint {coordinate:[number,number];x:number;y:number}
export function MapContextMenu({point,onClose,actions}:{point:MapContextPoint;onClose:()=>void;actions:{label:string;run:()=>void;disabled?:boolean;reason?:string}[]}) {
  const {t}=useLanguage();
  const [copied,setCopied]=useState(false),[fallback,setFallback]=useState(false);
  const ref=useRef<HTMLDivElement>(null),[position,setPosition]=useState({left:point.x,top:point.y});
  useLayoutEffect(()=>{
    setCopied(false);setFallback(false);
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
    // Moving keyboard focus must not scroll the workspace and immediately trip
    // our scroll-to-dismiss listener, particularly after returning from an editor.
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({preventScroll:true});
    const dismiss=(e:PointerEvent)=>{if(!menu.contains(e.target as Node))onClose();};
    const close=()=>onClose();
    document.addEventListener('pointerdown',dismiss);window.addEventListener('resize',close);window.addEventListener('scroll',close,true);
    return()=>{resize.disconnect();document.removeEventListener('pointerdown',dismiss);window.removeEventListener('resize',close);window.removeEventListener('scroll',close,true);
      if(menu.contains(document.activeElement)&&previous instanceof HTMLElement)previous.focus({preventScroll:true});};
  },[point,onClose]);
  return <div ref={ref} className="map-context-menu" role="menu" aria-label={t("Actions at map coordinates")} style={position}
    onContextMenu={e=>e.preventDefault()} onKeyDown={e=>{
      if(e.key==='Escape'){e.preventDefault();onClose();return;}
      if(!['Tab','ArrowDown','ArrowUp','Home','End'].includes(e.key))return;e.preventDefault();
      const items=[...ref.current!.querySelectorAll<HTMLElement>('a[href],button:not(:disabled),input[readonly]')],at=items.indexOf(document.activeElement as HTMLElement);
      const forward=e.key==='ArrowDown'||(e.key==='Tab'&&!e.shiftKey);
      items[e.key==='Home'?0:e.key==='End'?items.length-1:(at+(forward?1:-1)+items.length)%items.length]?.focus();
    }}>
    <button type="button" role="menuitem" className="map-context-coordinate" onClick={()=>{
      const value=`${point.coordinate[1].toFixed(6)}, ${point.coordinate[0].toFixed(6)}`;
      void Promise.resolve().then(()=>navigator.clipboard.writeText(value)).then(()=>setCopied(true)).catch(()=>setFallback(true));
    }}>{point.coordinate[1].toFixed(6)}, {point.coordinate[0].toFixed(6)}{copied?` · ${t('Copied')}`:''}</button>
    {fallback?<input aria-label={t('Coordinates to copy')} readOnly value={`${point.coordinate[1].toFixed(6)}, ${point.coordinate[0].toFixed(6)}`} onFocus={e=>e.currentTarget.select()} autoFocus/>:null}

    {actions.map(action=><button type="button" role="menuitem" key={action.label} disabled={action.disabled} title={action.disabled?action.reason:undefined} onClick={()=>{onClose();action.run();}}>{action.label}{action.disabled&&action.reason?<small>{action.reason}</small>:null}</button>)}
  </div>;
}

export function GeologyContextDetails({geology,geologyLoading,geologyError,context,contextLoading,contextError,onHighlightUnit,onOpenMap,onOpenSheet}:{geology?:MapLayerInspection;geologyLoading?:boolean;geologyError?:string;context?:LnegContextResponse['samples'][number]|GeologyContextResponse['samples'][number];contextLoading?:boolean;contextError?:string;onHighlightUnit?:(unit:LnegUnit)=>void;onOpenMap?:(map:LnegMapSummary)=>void;onOpenSheet?:(code:string)=>void}){
  const {t}=useLanguage();
  const publishedSheets=geology?.samples[0]?.sheets?.filter(sheet=>sheet.published)??[];
  const live=context&&'selectedScale' in context?context:undefined;
  const frozen=context&&!('selectedScale' in context)?context:undefined;
  return <>    <div className="map-context-geology"><strong>{t("Mapped geological unit")}</strong>
      {contextLoading?<span>{t("Reading mapped unit…")}</span>:contextError?<span>{contextError}</span>:live?.status==='MISSING'?<span>{t("No LNEG lithology polygon at this point.")}</span>:null}
      {live?.units.map(unit=><div className="map-context-units" key={`${unit.collectionId}:${unit.featureId}`}>
        <strong>{unit.name}</strong><small>{[unit.lithology,unit.age].filter(Boolean).join(' · ')}</small>
        <small>{t("LNEG 1:{value1} · {value2} · feature {value3}", {value1: unit.scale.toLocaleString(), value2: unit.collectionId, value3: unit.featureId})}</small>
        {onHighlightUnit?<button type="button" onClick={()=>onHighlightUnit(unit)}>{t("Highlight mapped unit")}</button>:null}
      </div>)}
      {live?<><strong>{t("Matching local maps")}</strong>{live.maps.length?live.maps.map(map=>onOpenMap
        ?<button type="button" key={map.id} onClick={()=>{onOpenMap(map);}}>{t("{value1} · 1:{value2} · printed legend", {value1: map.title, value2: map.scale.toLocaleString()})}</button>
        :<a key={map.id} href={map.sourcePage} target="_blank" rel="noreferrer">{map.title}</a>)
        :<span>{t("No local map at the selected scale here.")}</span>}</>:null}
      {frozen?<><small>{t("Frozen geology from an earlier offline bundle")}</small>{frozen.units.map(unit=><span key={`${unit.sourceId}:${unit.unitId}`}>{unit.name} · 1:{unit.scaleDenominator.toLocaleString()}</span>)}
        {geologyLoading?<span>{t("Reading retained sheets…")}</span>:geologyError?<span>{geologyError}</span>:publishedSheets.map(sheet=>onOpenSheet
          ?<button type="button" key={sheet.code} onClick={()=>{onOpenSheet(sheet.code);}}>{t("Open {value1}", {value1: sheet.title})}</button>
          :<a key={sheet.code} href={sheet.url} target="_blank" rel="noreferrer">{sheet.title}</a>)}</>:null}
      <small>{t("Mapped units describe regional context, not confirmed material at a particular rock.")}</small></div></>;
}
