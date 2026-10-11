import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {RockdevMapCatalogSchema,areaContains} from '@topomare/rockdev-contracts';
import {catalogStyle} from '../../src/PlaceMap.js';
import {installOutdoorImages,applyOutdoorMap} from '../../src/outdoor-map-style.js';
import {DEFAULT_MAP_ANNOTATIONS} from '../../src/map-annotations.js';
const style=document.createElement('style');style.textContent='html,body,#map{margin:0;width:100%;height:100%}#result{position:absolute;top:0;left:0;max-width:40%;max-height:30%;overflow:auto;background:#ffffffdd;font:11px monospace;padding:8px;pointer-events:none}';document.head.append(style);
const catalog=RockdevMapCatalogSchema.parse(await(await fetch('/__catalog')).json());
for(const source of catalog.sources){
  if('archiveUrl' in source)source.archiveUrl=location.origin+'/__archives/'+source.archiveUrl.split('/').at(-1);
  if(source.kind==='XYZ_RASTER')source.urlTemplate=location.origin+'/__upstream'+new URL(source.urlTemplate).pathname;
}
const overlays=catalog.sources.filter(s=>s.role==='LIDAR_CONTOURS'||'outdoorContract' in s).map(s=>s.sourceId);
const annotations={...DEFAULT_MAP_ANNOTATIONS,roadsEnabled:true,poisEnabled:true,namesEnabled:true};
const errors:string[]=[],map=new maplibregl.Map({container:'map',center:[-9.04,38.47],zoom:14,attributionControl:{},
  canvasContextAttributes:{preserveDrawingBuffer:true}});
map.on('error',event=>errors.push(event.error.message));
map.on('styleimagemissing',()=>installOutdoorImages(map));
await new Promise<void>((resolve,reject)=>{
  map.once('error',event=>reject(event.error));
  map.once('load',()=>{installOutdoorImages(map);resolve();});
  map.setStyle(catalogStyle(catalog,catalog.sources.find(s=>'outdoorContract' in s)?.sourceId,overlays,false,true,annotations,true));
});
const idle=()=>new Promise<void>((resolve,reject)=>{
  const timer=setTimeout(()=>reject(Error('Map did not finish loading')),90_000);
  const done=()=>{clearTimeout(timer);resolve();};if(map.loaded())done();else map.once('idle',done);
});
async function pose(center:[number,number],zoom:number,aerial=false,plain=false,categories=annotations.poiCategories){
  errors.splice(0);map.jumpTo({center,zoom,bearing:0,pitch:0});
  const prefs={...annotations,poiCategories:categories};applyOutdoorMap(map,catalog,prefs,true,!plain&&!aerial);
  for(const layer of map.getStyle().layers){
    if(layer.type==='raster'&&layer.id.startsWith('rockdev-base:'))map.setLayoutProperty(layer.id,'visibility',aerial?'visible':'none');
    if(layer.id.includes(':contours')||layer.id.endsWith(':contour-labels'))map.setLayoutProperty(layer.id,'visibility',plain?'none':'visible');
    if(layer.type==='hillshade'){
      const source=catalog.sources.find(s=>layer.id==='terrain-hillshade-'+s.sourceId)!;
      map.setLayoutProperty(layer.id,'visibility',!plain&&!aerial&&areaContains(source.coverage,center)?'visible':'none');
    }
  }
  await idle();await new Promise(resolve=>setTimeout(resolve,300));
  const features=map.queryRenderedFeatures(),counts:Record<string,number>={};
  for(const feature of features)counts[feature.layer.id]=(counts[feature.layer.id]??0)+1;
  const result={center,zoom,aerial,plain,categories,counts,errors:[...errors],camera:{center:map.getCenter().toArray(),zoom:map.getZoom()},
    sample:features.filter(f=>f.layer.id.includes('rockdev-outdoor:')).slice(0,5).map(f=>({layer:f.layer.id,properties:f.properties}))};
  document.querySelector('#result')!.textContent=JSON.stringify(result,null,2);return result;
}
(window as unknown as {outdoor:unknown}).outdoor={pose,map};
await pose([-9.04,38.47],14);document.title='READY · Rockdev outdoor style';
