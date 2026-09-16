import type {DiscoveryCoverage} from '@topomare/rockdev-contracts';
import type {Map,GeoJSONSource} from 'maplibre-gl';
import {scanStages} from './discovery-progress.js';
import {setMapSourceData} from './map-source-data.js';

export function scanCoverageStyle(stage:keyof typeof scanStages,{stale=false,paused=false,needsAttention=0,retrying=0}={}) {
  return {color:stale||paused?'#747b83':needsAttention?'#ba3434':retrying?'#a65e00':scanStages[stage].color,
    opacity:stale?0.04:stage==='SCANNED'?0.12:stage==='SCANNING'?0.15:stage==='PARTIAL'?0.06:0.025,
    dashed:paused||stage==='PARTIAL'||stage==='AWAITING_DATA'||stage==='QUEUED'};
}

export function discoveryCoverageGeoJson(coverage:DiscoveryCoverage|undefined,visible:boolean,stale:boolean,selected:readonly string[]=[]):GeoJSON.FeatureCollection {
  return {type:'FeatureCollection',features:visible?(coverage?.features??[]).map(f=>({...f,properties:{id:f.id,stage:f.properties.stage,selected:selected.includes(f.id),
    ...scanCoverageStyle(f.properties.stage,{...f.properties,stale})}})):[]};
}
export function updateDiscoveryCoverageLayer(map:Map,coverage:DiscoveryCoverage|undefined,visible:boolean,stale:boolean,selected:readonly string[]=[]) {
  const data=discoveryCoverageGeoJson(coverage,visible,stale,selected),source='rockdev-scan-coverage';
  if(!map.getSource(source))map.addSource(source,{type:'geojson',data});
  else setMapSourceData(map.getSource(source) as GeoJSONSource,data);
  const before=map.getStyle().layers.find(l=>l.id.startsWith('rockdev-detector-')||l.type==='symbol')?.id;
  if(!map.getLayer(source+'-fill'))map.addLayer({id:source+'-fill',type:'fill',source,
    paint:{'fill-color':['get','color'],'fill-opacity':['get','opacity']}},before);
  if(!map.getLayer(source+'-line'))map.addLayer({id:source+'-line',type:'line',source,filter:['==',['get','dashed'],false],
    paint:{'line-color':['get','color'],'line-width':['case',['==',['get','stage'],'SCANNING'],2.5,0.7],'line-opacity':0.7}},before);
  if(!map.getLayer(source+'-selected'))map.addLayer({id:source+'-selected',type:'line',source,filter:['==',['get','selected'],true],paint:{'line-color':'#1677ff','line-width':3}},before);
  if(!map.getLayer(source+'-dash'))map.addLayer({id:source+'-dash',type:'line',source,filter:['==',['get','dashed'],true],
    paint:{'line-color':['get','color'],'line-width':0.8,'line-dasharray':[3,3],'line-opacity':0.7}},before);
}
