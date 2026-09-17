import {discoveryCoverageStage,type DiscoveryCoverageMode,type DiscoveryScanCoverage as DiscoveryCoverage} from '@topomare/rockdev-contracts';
import type {Map as MapLibreMap,GeoJSONSource} from 'maplibre-gl';
import {scanStages} from './discovery-progress.js';
import {setMapSourceData} from './map-source-data.js';

export function scanCoverageStyle(stage:keyof typeof scanStages,{stale=false,paused=false,needsAttention=0,retrying=0}={}) {
  const opacity=stage==='SCANNING'||stage==='PUBLISHING'||stage==='DOWNLOADING'?0.38:stage==='SCANNED'||stage==='READY'?0.28:stage==='VALIDATING'?0.30:stage==='QUEUED'?0.23:stage==='PARTIAL'?0.19:0.10;
  // Pausing or losing connectivity must not erase which cells were completed.
  return {color:scanStages[stage].color,opacity:opacity*(stale?0.7:1),
    borderColor:needsAttention?'#dc2626':retrying?'#c66a0a':scanStages[stage].color,
    pattern:stage==='PUBLISHING'?'cross':stage==='WAITING_PUBLICATION'?'horizontal':stage==='DOWNLOADING'?'vertical':stage==='PARTIAL'?'diagonal':stage==='PREPARING'?'horizontal':
      stage==='VALIDATING'?'dots':stage==='SKIPPED'||stage==='NO_COVERAGE'?'cross':'none',
    dashed:stage==='WAITING_PUBLICATION'||stage==='PARTIAL'||stage==='AWAITING_DATA'||stage==='QUEUED'||(paused&&stage!=='SCANNED'&&stage!=='READY')};
}

export function discoveryCoverageGeoJson(coverage:DiscoveryCoverage|undefined,visible:boolean,stale:boolean,selected:readonly string[]=[],mode:DiscoveryCoverageMode="COMBINED",opacity=1):GeoJSON.FeatureCollection {
  return {type:'FeatureCollection',features:visible?(coverage?.features??[]).map(f=>{
    const stage=discoveryCoverageStage(f.properties,mode),style=scanCoverageStyle(stage,{...f.properties,stale});
    return {...f,properties:{id:f.id,stage,selected:selected.includes(f.id),
      ...style,patternId:`scan-pattern-${stage}`,patternOpacity:opacity*(stale?0.45:0.65),opacity:style.opacity*opacity}};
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
  for(const stage of Object.keys(scanStages) as (keyof typeof scanStages)[]) {
    const id=`scan-pattern-${stage}`;if(map.hasImage(id))continue;
    const style=scanCoverageStyle(stage),rgb=style.color.slice(1).match(/../gu)!.map(v=>parseInt(v,16)),data=new Uint8Array(16*16*4);
    for(let y=0;y<16;y++)for(let x=0;x<16;x++) {
      const ink=style.pattern==='vertical'?x%8<2:style.pattern==='horizontal'?y%8<2:style.pattern==='diagonal'?(x+y)%16<2:
        style.pattern==='cross'?((x+y)%16<2||(x-y+16)%16<2):style.pattern==='dots'?(x%8<2&&y%8<2):false;
      if(ink)data.set([...rgb,255],(y*16+x)*4);
    }
    map.addImage(id,{width:16,height:16,data});
  }
  if(!map.getLayer(source+'-fill'))map.addLayer({id:source+'-fill',type:'fill',source,
    paint:{'fill-color':['get','color'],'fill-opacity':['get','opacity'],'fill-opacity-transition':{duration:0}}},before);
  if(!map.getLayer(source+'-pattern'))map.addLayer({id:source+'-pattern',type:'fill',source,
    paint:{'fill-pattern':['get','patternId'],'fill-opacity':['get','patternOpacity'],'fill-opacity-transition':{duration:0}}},before);
  if(!map.getLayer(source+'-casing'))map.addLayer({id:source+'-casing',type:'line',source:lines,
    paint:{'line-color':'#fff','line-width':3.5,'line-opacity':0.8}},before);
  if(!map.getLayer(source+'-line'))map.addLayer({id:source+'-line',type:'line',source:lines,
    paint:{'line-color':'#334155','line-width':1.1,'line-opacity':0.8}},before);
  if(!map.getLayer(source+'-dash'))map.addLayer({id:source+'-dash',type:'line',source,filter:['==',['get','dashed'],true],
    paint:{'line-color':['get','borderColor'],'line-width':2,'line-dasharray':[3,3]}},before);
  if(!map.getLayer(source+'-active'))map.addLayer({id:source+'-active',type:'line',source,filter:['==',['get','stage'],'SCANNING'],
    paint:{'line-color':scanStages.SCANNING.color,'line-width':4}},before);
  if(!map.getLayer(source+'-download'))map.addLayer({id:source+'-download',type:'line',source,filter:['in',['get','stage'],['literal',['DOWNLOADING','VALIDATING']]],
    paint:{'line-color':['get','color'],'line-width':4}},before);
  if(!map.getLayer(source+'-attention'))map.addLayer({id:source+'-attention',type:'line',source,filter:['!=',['get','color'],['get','borderColor']],
    paint:{'line-color':['get','borderColor'],'line-width':3}},before);
  if(!map.getLayer(source+'-selected'))map.addLayer({id:source+'-selected',type:'line',source,filter:['==',['get','selected'],true],
    paint:{'line-color':'#facc15','line-width':5}},before);
}
