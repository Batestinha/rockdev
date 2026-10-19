import {useLanguage} from './language.js';
import {useContext,useEffect,useRef,useState,type ComponentProps} from 'react';
import {WorkspaceApproachMapContext,WorkspaceApproachMapControls} from './workspace-approach-map.js';
import {Button,Space,Alert} from 'antd';
import maplibregl,{type GeoJSONSource,type Map as MapLibreMap,type Marker} from 'maplibre-gl';
import {type ApproachCoordinate,type ApproachSection,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {catalogStyle} from './PlaceMap.js';
import {approachSnapRadiusRing,type ApproachDrawing} from './approach-drawing.js';
import {drawingSource} from './approach-auto-drawing.js';

export function ApproachMap(props:ComponentProps<typeof StandaloneApproachMap>){
  const workspace=useContext(WorkspaceApproachMapContext);
  const {catalog:_catalog,online:_online,onError:_onError,...state}=props;
  return workspace?<WorkspaceApproachMapControls {...state} onMapChange={workspace}/>:<StandaloneApproachMap {...props}/>;
}
function StandaloneApproachMap({catalog,online,center,drawing,candidate,comparisonPaths=[],readOnly=false,free,freeFinalEndpoint=false,freeStart=false,radiusMetres,endpoints=[],footprint,existing,onPick,onDrag,onError}:{
  catalog?:RockdevMapCatalog;online:boolean;center:ApproachCoordinate;drawing?:ApproachDrawing;candidate?:ApproachSection;
  free?:boolean;freeFinalEndpoint?:boolean;freeStart?:boolean;radiusMetres?:number;endpoints?:{id:string;name:string;coordinate:ApproachCoordinate}[];
  comparisonPaths?:ApproachCoordinate[][];readOnly?:boolean;existing?:string[];
  footprint?:GeoJSON.Polygon;onPick:(coordinate:ApproachCoordinate)=>void;
  onDrag?:(section:number,vertex:number,coordinate:ApproachCoordinate)=>void;onError?:(message:string)=>void;
}){
  const {t}=useLanguage();
  const container=useRef<HTMLDivElement>(null),map=useRef<MapLibreMap|undefined>(undefined),markers=useRef<Marker[]>([]),[ready,setReady]=useState(0);
  const callbacks=useRef({onPick,onDrag,onError,readOnly});callbacks.current={onPick,onDrag,onError,readOnly};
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
      instance.addLayer({id:'approach-radius',type:'fill',source:'approach-edit',filter:['==',['get','kind'],'radius'],paint:{'fill-color':'#37886c','fill-opacity':0.16}});
      instance.addLayer({id:'approach-sector',type:'line',source:'approach-edit',filter:['==',['get','kind'],'sector'],paint:{'line-color':'#57725d','line-width':2,'line-dasharray':[3,2]}});
      instance.addLayer({id:'approach-lines',type:'line',source:'approach-edit',filter:['all',['in',['get','kind'],['literal',['section','anchors','candidate']]],['!=',['get','source'],'new']],
        paint:{'line-color':['match',['get','kind'],'candidate','#d18b28','anchors','#888888',['match',['get','mode'],'FOLLOW','#2879a2','#276c48']],
          'line-width':['match',['get','kind'],'candidate',5,3]}});
      instance.addLayer({id:'approach-new',type:'line',source:'approach-edit',filter:['all',['in',['get','kind'],['literal',['section','anchors']]],['==',['get','source'],'new']],
        paint:{'line-color':'#d9822b','line-width':3.5,'line-dasharray':[2,1.5]}});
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
    const features:GeoJSON.Feature[]=[];
    const line=(kind:string,coordinates:ApproachCoordinate[],mode:string,source?:string)=>{if(coordinates.length>=2)features.push({type:'Feature',properties:{kind,mode,...(source?{source}:{})},geometry:{type:'LineString',coordinates}});};
    const known=new Set(existing??[]);
    drawing?.sections.forEach(s=>line('section',s.coordinates,s.mode,drawingSource(s,known).toLowerCase()));
    if(drawing&&free&&drawing.anchors.length>=2)line('anchors',drawing.anchors,'FREE','new');
    if(candidate)line('candidate',candidate.coordinates,candidate.mode);
    for(const coordinates of comparisonPaths)line('candidate',coordinates,'FREE');
    if(footprint)features.push({type:'Feature',properties:{kind:'sector'},geometry:footprint});
    if(radiusMetres&&drawing?.anchors.length)for(const anchor of drawing.anchors)features.push({type:'Feature',properties:{kind:'radius'},
      geometry:{type:'Polygon',coordinates:[approachSnapRadiusRing(anchor,radiusMetres)]}});
    source.setData({type:'FeatureCollection',features});for(const marker of markers.current)marker.remove();markers.current=[];
    const vertex=(coordinate:ApproachCoordinate,label:string,drag?:{section:number;index:number})=>{
      const button=document.createElement('button');button.type='button';button.dataset.approachVertex='true';button.className='approach-map-vertex';
      button.title=label;button.setAttribute('aria-label',label);button.textContent=drag?'•':'◉';
      const marker=new maplibregl.Marker({element:button,draggable:Boolean(drag)}).setLngLat(coordinate).addTo(instance);markers.current.push(marker);
      if(drag){marker.on('dragend',()=>{const point=marker.getLngLat();callbacks.current.onDrag?.(drag.section,drag.index,[point.lng,point.lat]);});
        button.addEventListener('keydown',event=>{if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key))return;event.preventDefault();event.stopPropagation();
          const point=marker.getLngLat(),step=(event.shiftKey?10:1)/111320;
          const next:ApproachCoordinate=[point.lng+(event.key==='ArrowRight'?step/Math.cos(point.lat*Math.PI/180):event.key==='ArrowLeft'?-step/Math.cos(point.lat*Math.PI/180):0),
            point.lat+(event.key==='ArrowUp'?step:event.key==='ArrowDown'?-step:0)];callbacks.current.onDrag?.(drag.section,drag.index,next);});}
    };
    for(const endpoint of endpoints)vertex(endpoint.coordinate,endpoint.name);
    drawing?.sections.forEach((s,section)=>s.coordinates.forEach((point,index)=>{
      if(!readOnly&&onDrag&&s.mode==='FREE'&&(index>0||freeStart&&section===0)&&(index<s.coordinates.length-1||
        freeFinalEndpoint&&section===drawing!.sections.length-1&&index===s.coordinates.length-1))
        vertex(point,`Free vertex ${index+1}: drag or use arrow keys`,{section,index});
    }));
    drawing?.anchors.forEach((point,index)=>vertex(point,`Path anchor ${index+1}`,!readOnly&&onDrag&&free&&(index>0||freeStart&&!drawing?.sections.length)?{section:-1,index}:undefined));
  },[drawing,candidate,comparisonPaths,readOnly,onDrag,free,freeFinalEndpoint,freeStart,radiusMetres,endpoints,footprint,existing,ready]);
  const [locationError,setLocationError]=useState<string>();
  return <div className="approach-map-group">
    <div ref={container} className="approach-map" role="region" aria-label={t("Approach drawing map")}/>
    <Space wrap><Button onClick={()=>map.current?.easeTo({center,zoom:16})}>{t("Locate path")}</Button>
      <Button onClick={()=>{if(!navigator.geolocation){setLocationError('GPS positioning is unavailable.');return;}
        navigator.geolocation.getCurrentPosition(position=>{setLocationError(undefined);const point:ApproachCoordinate=[position.coords.longitude,position.coords.latitude];
          map.current?.easeTo({center:point,zoom:17});if(!callbacks.current.readOnly)callbacks.current.onPick(point);},error=>setLocationError(error.message),{enableHighAccuracy:true,timeout:15000});}}>{t("Use my location")}</Button></Space>
    {locationError?<Alert type="warning" message={locationError}/>:null}
  </div>;
}
