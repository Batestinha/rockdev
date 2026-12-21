import { Alert, Button, Space } from "@topomare/ui";
import {approachDraftLayers} from './approach-draft-layers.js';
import {useLanguage} from './language.js';
import {useContext,useEffect,useRef,useState,type ComponentProps} from 'react';
import {WorkspaceApproachMapContext,WorkspaceApproachMapControls,approachMapDraft} from './workspace-approach-map.js';

import maplibregl,{type GeoJSONSource,type Map as MapLibreMap,type Marker} from 'maplibre-gl';
import {type ApproachCoordinate,type ApproachSection,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {catalogStyle} from './PlaceMap.js';
import {type ApproachDrawing} from './approach-drawing.js';

export function ApproachMap(props:ComponentProps<typeof StandaloneApproachMap>){
  const workspace=useContext(WorkspaceApproachMapContext);
  const {catalog:_catalog,online:_online,onError:_onError,...state}=props;
  return workspace?<WorkspaceApproachMapControls {...state} onMapChange={workspace}/>:<StandaloneApproachMap {...props}/>;
}
function StandaloneApproachMap({catalog,online,center,drawing,candidate,snapLinks,comparisonPaths=[],editing=false,readOnly=false,reviewLabels,free,freeFinalEndpoint=false,freeStart=false,radiusMetres,endpoints=[],footprint,existing,selectedPoint,selectedSection,onSelectPoint,onPick,onDrag,onError}:{
  catalog?:RockdevMapCatalog;online:boolean;center:ApproachCoordinate;drawing?:ApproachDrawing;candidate?:ApproachSection;snapLinks?:[ApproachCoordinate,ApproachCoordinate][];
  free?:boolean;freeFinalEndpoint?:boolean;freeStart?:boolean;radiusMetres?:number;endpoints?:{id:string;name:string;coordinate:ApproachCoordinate}[];
  comparisonPaths?:ApproachCoordinate[][];editing?:boolean;readOnly?:boolean;existing?:string[];selectedPoint?:number;selectedSection?:number;onSelectPoint?:(index:number,section?:number)=>void;
  reviewLabels?:{start:string;end:string};
  footprint?:GeoJSON.Polygon|GeoJSON.MultiPolygon;onPick:(coordinate:ApproachCoordinate)=>void;
  onDrag?:(section:number,vertex:number,coordinate:ApproachCoordinate)=>void;onError?:(message:string)=>void;
}){
  const {t}=useLanguage();
  const container=useRef<HTMLDivElement>(null),map=useRef<MapLibreMap|undefined>(undefined),markers=useRef<Marker[]>([]),[ready,setReady]=useState(0);
  const callbacks=useRef({onPick,onDrag,onError,readOnly,onSelectPoint});callbacks.current={onPick,onDrag,onError,readOnly,onSelectPoint};
  const initialCenter=useRef(center);
  useEffect(()=>{
    if(!container.current)return;
    const base=catalog?.sources.find(s=>s.role==='VECTOR_BASEMAP'),trails=catalog?.sources.filter(s=>s.role==='TRAIL_OVERLAY').map(s=>s.sourceId)??[];
    const instance=new maplibregl.Map({container:container.current,style:catalogStyle(catalog,base?.sourceId,trails,false,online),
      center:initialCenter.current,zoom:16,maxZoom:20});
    instance.addControl(new maplibregl.NavigationControl(),'top-right');
    instance.on('load',()=>{
      if(map.current!==instance)return;
      instance.addSource('approach-edit',{type:'geojson',data:{type:'FeatureCollection',features:[]}});
      for(const layer of approachDraftLayers('approach-edit','approach-'))instance.addLayer(layer);
      setReady(n=>n+1);
    });
    instance.on('click',event=>{
      const target=event.originalEvent.target;
      if(target instanceof Element&&target.closest('[data-approach-vertex]'))return;
      if(!callbacks.current.readOnly)callbacks.current.onPick([event.lngLat.lng,event.lngLat.lat]);
    });
    instance.on('error',event=>callbacks.current.onError?.(event.error.message));
    const resize=new ResizeObserver(()=>instance.resize());resize.observe(container.current);map.current=instance;
    return()=>{resize.disconnect();for(const marker of markers.current)marker.remove();markers.current=[];instance.remove();map.current=undefined;};
  },[catalog?.catalogVersion,online]);
  useEffect(()=>{
    const instance=map.current,source=instance?.getSource('approach-edit') as GeoJSONSource|undefined;if(!instance||!source)return;
    const draft=approachMapDraft({center,comparisonPaths,editing,readOnly,...(drawing?{drawing}:{}),...(candidate?{candidate}:{}),...(snapLinks?{snapLinks}:{}),
      ...(free!==undefined?{free}:{}),freeFinalEndpoint,freeStart,...(radiusMetres?{radiusMetres}:{}),endpoints,...(footprint?{footprint}:{}),
      ...(existing?{existing}:{}),...(selectedPoint!==undefined?{selectedPoint}:{}),...(selectedSection!==undefined?{selectedSection}:{}),...(reviewLabels?{reviewLabels}:{})});
    source.setData(draft.data);for(const marker of markers.current)marker.remove();markers.current=[];
    const vertex=(coordinate:ApproachCoordinate,label:string,text?:string,selected?:boolean,drag?:{section:number;index:number})=>{
      const button=document.createElement('button');button.type='button';button.dataset.approachVertex='true';button.className='approach-map-vertex';
      button.title=label;button.setAttribute('aria-label',label);button.textContent=text??(drag?'•':'◉');if(text){button.classList.add('trail-map-point');button.classList.toggle('is-selected',!!selected);}
      button.addEventListener('click',event=>{event.stopPropagation();if(drag)callbacks.current.onSelectPoint?.(drag.index,drag.section);});
      const marker=new maplibregl.Marker({element:button,draggable:Boolean(drag)}).setLngLat(coordinate).addTo(instance);markers.current.push(marker);
      if(drag){marker.on('dragend',()=>{const point=marker.getLngLat();callbacks.current.onDrag?.(drag.section,drag.index,[point.lng,point.lat]);});
        button.addEventListener('keydown',event=>{if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key))return;event.preventDefault();event.stopPropagation();
          const point=marker.getLngLat(),step=(event.shiftKey?10:1)/111320;
          const next:ApproachCoordinate=[point.lng+(event.key==='ArrowRight'?step/Math.cos(point.lat*Math.PI/180):event.key==='ArrowLeft'?-step/Math.cos(point.lat*Math.PI/180):0),
            point.lat+(event.key==='ArrowUp'?step:event.key==='ArrowDown'?-step:0)];callbacks.current.onDrag?.(drag.section,drag.index,next);});}
    };
    for(const point of draft.vertices)vertex(point.coordinate,point.label,point.text,point.selected,point.drag?{section:point.drag.section,index:point.drag.vertex}:undefined);
  },[drawing,candidate,snapLinks,comparisonPaths,editing,readOnly,reviewLabels,onDrag,free,freeFinalEndpoint,freeStart,radiusMetres,endpoints,footprint,existing,selectedPoint,selectedSection,ready]);
  const [locationError,setLocationError]=useState<string>();
  return <div className="approach-map-group">
    <div ref={container} className="approach-map" role="region" aria-label={t("Approach drawing map")}/>
    <Space wrap><Button onClick={()=>map.current?.easeTo({center,zoom:16})}>{t("Locate path")}</Button>
      <Button onClick={()=>{if(!navigator.geolocation){setLocationError('GPS positioning is unavailable.');return;}
        navigator.geolocation.getCurrentPosition(position=>{setLocationError(undefined);const point:ApproachCoordinate=[position.coords.longitude,position.coords.latitude];
          map.current?.easeTo({center:point,zoom:17});if(!callbacks.current.readOnly)callbacks.current.onPick(point);},error=>setLocationError(error.message),{enableHighAccuracy:true,timeout:15000});}}>{t("Use my location")}</Button></Space>
    {locationError?<Alert tone="warning" title={locationError} />:null}
  </div>;
}
