import {discoveryCoverageStage,type DiscoveryCoverageMode,type DiscoveryScanCoverage as DiscoveryCoverage} from '@topomare/rockdev-contracts';
import type {Map as MapLibreMap,GeoJSONSource} from 'maplibre-gl';
import {scanStages} from './discovery-progress.js';
import {setMapSourceData} from './map-source-data.js';

export function scanCoverageStyle(stage:keyof typeof scanStages,{stale=false,paused=false,needsAttention=0,retrying=0}={}) {
  const active=stage==='SCANNING'||stage==='PUBLISHING'||stage==='DOWNLOADING'||stage==='VALIDATING';
  const opacity=active?0.46:stage==='SCANNED'||stage==='READY'?0.38:
    stage==='WAITING_PUBLICATION'||stage==='PREPARING'||stage==='QUEUED'?0.36:stage==='PARTIAL'?0.34:0.30;
  // Pausing or losing connectivity must not erase which cells were completed.
  const emphasized=active||stage==='WAITING_PUBLICATION'||stage==='PARTIAL'||paused;
  return {color:scanStages[stage].color,opacity:opacity*(stale?0.72:1),
    borderColor:needsAttention?'#dc2626':retrying?'#c66a0a':emphasized?scanStages[stage].color:'#334155',
    borderWidth:needsAttention||retrying?3.5:active?4:emphasized?2.5:1.5};
}

export function discoveryCoverageGeoJson(coverage:DiscoveryCoverage|undefined,visible:boolean,stale:boolean,selected:readonly string[]=[],mode:DiscoveryCoverageMode="COMBINED",opacity=1):GeoJSON.FeatureCollection {
  return {type:'FeatureCollection',features:visible?(coverage?.features??[]).map(f=>{
    const stage=discoveryCoverageStage(f.properties,mode),style=scanCoverageStyle(stage,{...f.properties,stale});
    return {...f,properties:{id:f.id,stage,selected:selected.includes(f.id),
      ...style,opacity:style.opacity*opacity}};
  }):[]};
}

// Full cells share exact vertices. Drawing a shared edge once avoids overlapping
// translucent strokes and conflicting dash phases at every cell boundary.
export function discoveryGridLines(data:GeoJSON.FeatureCollection):GeoJSON.FeatureCollection {
  const edges=new Map<string,GeoJSON.Feature<GeoJSON.LineString>>();
  for(const f of data.features) {
    const polygons=f.geometry.type==='Polygon'?[f.geometry.coordinates]:f.geometry.type==='MultiPolygon'?f.geometry.coordinates:[];
    for(const rings of polygons)for(const ring of rings)for(let i=1;i<ring.length;i++) {
      const a=ring[i-1]!,b=ring[i]!,keys=[JSON.stringify(a),JSON.stringify(b)].sort(),key=keys.join('|');
      if(!edges.has(key))edges.set(key,{type:'Feature',geometry:{type:'LineString',coordinates:[a,b]},properties:{}});
    }
  }
  return {type:'FeatureCollection',features:[...edges.values()]};
}
export function updateDiscoveryCoverageLayer(map:MapLibreMap,coverage:DiscoveryCoverage|undefined,visible:boolean,stale:boolean,selected:readonly string[]=[],mode:DiscoveryCoverageMode="COMBINED",opacity=1) {
  const data=discoveryCoverageGeoJson(coverage,visible,stale,selected,mode,opacity),source='rockdev-scan-coverage',lines=source+'-edges';
  for(const [id,value] of [[source,data],[lines,discoveryGridLines(data)]] as const) {
    if(!map.getSource(id))map.addSource(id,{type:'geojson',data:value});
    else setMapSourceData(map.getSource(id) as GeoJSONSource,value);
  }
  const before=map.getStyle().layers.find(l=>l.id.startsWith('rockdev-detector-')||l.type==='symbol')?.id;
  if(!map.getLayer(source+'-fill'))map.addLayer({id:source+'-fill',type:'fill',source,
    paint:{'fill-color':['get','color'],'fill-opacity':['get','opacity'],'fill-opacity-transition':{duration:0}}},before);
  if(!map.getLayer(source+'-casing'))map.addLayer({id:source+'-casing',type:'line',source:lines,
    paint:{'line-color':'#fff','line-width':3.5,'line-opacity':0.8}},before);
  if(!map.getLayer(source+'-line'))map.addLayer({id:source+'-line',type:'line',source:lines,
    paint:{'line-color':'#334155','line-width':1.1,'line-opacity':0.8}},before);
  if(!map.getLayer(source+'-status'))map.addLayer({id:source+'-status',type:'line',source,
    paint:{'line-color':['get','borderColor'],'line-width':['get','borderWidth'],'line-opacity':0.95}},before);
  if(!map.getLayer(source+'-selected'))map.addLayer({id:source+'-selected',type:'line',source,filter:['==',['get','selected'],true],
    paint:{'line-color':'#facc15','line-width':5}},before);
}
