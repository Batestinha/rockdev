import { Accordion, Alert, BodyParagraph, BodyText, Button, Heading, Slider, Space, Switch } from "@topomare/ui";
import {memo,startTransition,useEffect,useState,type ReactNode} from 'react';

import type {MapLayerDescriptor,MapLayerState,MapLayerInspection,LnegLegendsResponse,LnegMapSummary} from '@topomare/rockdev-contracts';
import {ROCK_TYPE_LEAVES} from '@topomare/rockdev-contracts';
import {canListLnegMaps,loadLnegMaps} from './lneg-map-api.js';
import {offlineLnegMaps} from './offline-geology.js';
import {RockTypeTree} from './RockTypeTree.js';
import {useLanguage} from './language.js';

export const RasterLayerPanel=memo(function RasterLayerPanel({layers,states,onChange,onInspect,onOpenMap,viewport,inspectLayer,error,inspection,inspecting,online,children,rockTypes,threeD=false,compact=false}: {
  rockTypes?:{selection:readonly string[];setSelection:(selection:string[])=>void};
  children?:ReactNode;threeD?:boolean;compact?:boolean;
  layers:readonly MapLayerDescriptor[];states:MapLayerState[];onChange:(s:MapLayerState[])=>void;
  onInspect:(id:string)=>void;onOpenMap?:(map:LnegMapSummary)=>void;
  viewport?:{west:number;south:number;east:number;north:number;zoom:number};inspectLayer:string|undefined;error:string|undefined;
  inspection:MapLayerInspection|undefined;inspecting:boolean;online:boolean;
}) {
  const {t,dateLocale,tm}=useLanguage();
  const [lnegMaps,setLnegMaps]=useState<LnegLegendsResponse>(),[lnegError,setLnegError]=useState<string>();
  const [lnegPage,setLnegPage]=useState(1);
  const hasGeology=layers.some(layer=>layer.id==='lneg-geological-sheets');
  const west=viewport?.west,south=viewport?.south,east=viewport?.east,north=viewport?.north,zoom=viewport?.zoom;
  useEffect(()=>{startTransition(()=>setLnegPage(1));},[west,south,east,north]);
  useEffect(()=>{if(!hasGeology||!viewport)return;
    if(!canListLnegMaps(viewport)){startTransition(()=>{setLnegMaps(undefined);setLnegError('Zoom in to list geological maps.');});return;}
    const controller=new AbortController();
    void (online?loadLnegMaps({...viewport,zoom:Math.max(8,Math.min(15,Math.floor(viewport.zoom)))},lnegPage,controller.signal):
      offlineLnegMaps(viewport,lnegPage))
      .then(value=>{if(!controller.signal.aborted)startTransition(()=>{setLnegMaps(value);setLnegError(undefined);});})
      .catch(error=>{if(!controller.signal.aborted)startTransition(()=>setLnegError(error instanceof Error?error.message:'Geological maps unavailable'));});
    return()=>controller.abort();},[hasGeology,online,west,south,east,north,zoom,lnegPage]);
  const update=(id:string,patch:Partial<MapLayerState>)=>onChange(states.map(s=>s.id===id?{...s,...patch}:s));
  const shownStates=states.filter(s=>layers.some(l=>l.id===s.id&&l.availability==='READY'&&!!l.tiles&&(online||l.offlineAllowed)));
  const groups=[{title:'Raster layers',states:shownStates}];
  return <section aria-label={t("Map layers")} className={`raster-layer-panel${compact?' raster-layer-panel--compact':''}`}>
    {!compact?<Heading level={5}>{t("Layers")}</Heading>:null}
    {children}
    {error?<Alert tone="warning" title={tm(error)} />:null}
    {threeD?<BodyParagraph type="secondary">{t("Google photorealistic textures are the 3D basemap. Optional overlays replace surface colours; orthophotos can stretch across walls. 2D layer settings are kept separately. Measurements use retained source data.")}</BodyParagraph>:null}
    {groups.filter(group=>group.states.length>0).map(group=><section key={group.title} className="raster-layer-group" aria-label={t(group.title)}>
      {!compact?<BodyText className="legend-heading">{t(group.title)}</BodyText>:null}
      {group.states.map(state=>{const layer=layers.find(l=>l.id===state.id);if(!layer)return null;
      const unavailable=layer.availability!=='READY'||(!online&&!layer.offlineAllowed);
      return <div key={state.id} className="raster-layer-row">
        <div className="map-tool-toggle"><BodyText strong>{t(layer.title)}</BodyText>
          <Switch size="small" aria-label={t("Show {layer}",{layer:t(layer.title)})} checked={state.visible} onChange={(visible:boolean)=>update(state.id,{visible})} /></div>
        {layer.id==='lneg-geological-sheets'&&rockTypes&&state.visible?<div className="geology-rock-toggles"><BodyText strong>{t('Rock types')}</BodyText>
          <RockTypeTree selection={rockTypes.selection} onChange={rockTypes.setSelection} note={'Turning off a type removes its units from the map. Units with mixed rocks stay while any of their types is on.'}/></div>:null}
        {layer.id==='lneg-rock-types'&&rockTypes?<BodyParagraph role="status" type="secondary" className="rock-type-layer-status">
          {rockTypes.selection.length===ROCK_TYPE_LEAVES.length?t('All rock types selected'):t('{count} rock types selected',{count:rockTypes.selection.length})}
          {' · '}{t(!state.visible?'Layer off':unavailable?'Shading unavailable':error?.includes('Rock types')?'Tile loading failed':rockTypes.selection.length===0?'No shading':state.opacity===0?'Opacity is zero':viewport&&viewport.zoom<layer.minimumZoom?'Zoom in to see shading':'Layer on')}
        </BodyParagraph>:null}
        {unavailable?<BodyText role="status" type="secondary">{t(!online&&!layer.offlineAllowed?'Online service':layer.availability==='PUBLISHING'?'Publishing retained source data…':layer.availability==='FAILED'?'Publication needs attention':'No published data in this view')}</BodyText>:null}
        {state.visible?<><Slider min={0} max={100} value={Math.round(state.opacity*100)} aria-label={t("{layer} opacity",{layer:t(layer.title)})} onChange={(opacity:number)=>update(state.id,{opacity:opacity/100})} />
          <Space wrap>{(layer.kind!=='GEOLOGY'||layer.id==='lneg-rock-types')&&layer.id!=='openstreetmap'&&layer.id!=='ortofotos'?<Button size="small" variant={inspectLayer===state.id?'primary':'default'} disabled={unavailable} onClick={()=>onInspect(state.id)}>{t("Inspect layer")}</Button>:null}</Space></>:null}
        {layer.id==='lneg-rock-types'&&state.visible&&rockTypes?<RockTypeTree selection={rockTypes.selection} onChange={rockTypes.setSelection}/>:null}
        <Accordion size="small" flat sections={[{key:'legend',label:t('Legend & source'),children:<>
          {layer.legend.length?<div className="raster-legend">{layer.legend.map(stop=><span key={stop.value}><i style={{background:stop.color}}/>{stop.value}{layer.units}</span>)}</div>:null}
          {layer.id==='lneg-geological-sheets'?<><p>{t("Reference sheets in the visible area")} · {lnegMaps?.total??0}</p>
            {lnegError?<BodyText type="secondary">{tm(lnegError)}</BodyText>:null}
            <div className="lneg-map-list">{lnegMaps?.maps.map(map=><div key={map.id}>
              {onOpenMap?<Button variant="link" size="small" onClick={()=>onOpenMap(map)}>{map.title}</Button>:map.title}
              <small>1:{map.scale.toLocaleString(dateLocale)} · {t('{count} printed legend images',{count:map.legendCount})}</small>
            </div>)}</div>
            {lnegMaps&&lnegMaps.total>20?<Space><Button size="small" disabled={lnegPage===1} onClick={()=>setLnegPage(p=>p-1)}>{t("Previous")}</Button>
              <span>{lnegPage} / {Math.ceil(lnegMaps.total/20)}</span><Button size="small" disabled={lnegPage>=Math.ceil(lnegMaps.total/20)} onClick={()=>setLnegPage(p=>p+1)}>{t("Next")}</Button></Space>:null}
            <p>{t("Scale follows LNEG polygon coverage. Open a map for its printed legend and retained originals.")}</p></>:null}
          {layer.provider?<><a href={layer.provider.url} target="_blank" rel="noreferrer">{layer.provider.title} · {layer.id==='lneg-geological-sheets' ? t("sheet legends & notes") : t("source & attribution")}</a><p>{layer.provider.note}</p><small>{layer.provider.attribution}</small></>:null}
          {layer.id==='discovery-imagery'?<p>{t("Available within downloaded coverage, independently of the national imagery service.")}</p>:null}
          {layer.sources.map(s=><p key={s.sourceSha256}><strong>{s.sourceId}</strong> · {s.nativeResolutionMetres}{t(" m native")}<br/>
            {s.acquiredAt?new Date(s.acquiredAt).toLocaleDateString(dateLocale):t('Acquisition date unavailable')} · {s.verticalDatum??t('Vertical datum unavailable')}<br/>
            {s.attribution} · {s.license}<br/><small>{t("Version")} {s.sourceVersion} · {s.sourceSha256.slice(0,12)}</small></p>)}
          {layer.sourcesTruncated?<p>{t("More sources in this view; inspect a point for the exact source.")}</p>:null}
          <p>{t("Transparent pixels mean no published value. Zoom level does not increase source accuracy.")}</p>
        </>}]} />
      </div>;
    })}</section>)}
    {inspectLayer?<BodyParagraph role="status">{t("Click the map to inspect the selected layer.")}</BodyParagraph>:null}
    {inspecting?<BodyText role="status">{t("Reading layer…")}</BodyText>:null}
    {inspection?<div aria-label={t("Layer inspection")} className="raster-inspection">{inspection.samples.map((sample,i)=><div key={i}>
      <strong>{sample.status==='UNAVAILABLE'?t('No published value here'):sample.value===null?t('Source at this point'):`${sample.value.toFixed(2)} ${sample.units??''}`}</strong>
      <p>{sample.coordinate[1].toFixed(6)}, {sample.coordinate[0].toFixed(6)}</p>
      {sample.source?<p>{sample.source.sourceId} · {sample.source.sourceVersion}<br/>
        {sample.source.nativeResolutionMetres}{t(" m native · ")}{sample.samplingResolutionMetres?.toFixed(2)}{t(" m sampled")}<br/>
        {sample.source.verticalDatum??t('Vertical datum unavailable')} · {sample.source.acquiredAt?new Date(sample.source.acquiredAt).toLocaleDateString(dateLocale):t('Acquisition date unavailable')}</p>:null}
      {sample.note?<p>{sample.note}</p>:null}
    </div>)}</div>:null}
  </section>;
});
