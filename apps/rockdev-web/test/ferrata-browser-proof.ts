import maplibregl from 'maplibre-gl';
import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import {type Viewer,Color} from 'cesium';
import {type RockdevMapCatalog,isViaFerrata,outdoorWayFacts,OUTDOOR_VIA_FERRATA} from '@topomare/rockdev-contracts';
import {openPersistentPmtiles} from '../src/offline-pmtiles.js';
import {loadOsmSceneFeatures,osmTiles} from '../src/osm-overlay-features.js';
import {outdoorMapLayers} from '../src/outdoor-map-style.js';
import {CesiumSceneOverlays} from '../src/cesium-scene-overlays.js';
import {osmMapHit} from '../src/map-hits.js';
import type {WorkspaceMapProps} from '../src/workspace-map-types.js';
export async function ferrataBrowserProof(viewer:Viewer){
 const checks:{name:string;detail?:unknown}[]=[];
 const check=(name:string,value:boolean,detail?:unknown)=>{if(!value)throw Error(name+': '+JSON.stringify(detail));checks.push({name,detail});};
 const expected=['Explicit ferrata','Graded ferrata','Legacy ferrata'];
 const view={west:-9.151,south:38.7493,east:-9.149,north:38.7507,zoom:17};
 for(const version of ['display','old']){
  const source={sourceId:'ferrata-proof',sourceVersion:'owned-ferrata-'+version,kind:'VECTOR_PMTILES',vectorSchema:'ROCKDEV_OUTDOOR_V1',outdoorContract:'topomare.rockdev.outdoor-vector.v1',minimumZoom:10,maximumZoom:16,archiveUrl:new URL('/fixture/ferrata/'+version+'.pmtiles',location.href).href,coverage:{type:'Polygon',coordinates:[[[-9.6,36.9],[-6.1,36.9],[-6.1,42.2],[-9.6,42.2],[-9.6,36.9]]]}};
  const catalog={sources:[source]} as unknown as RockdevMapCatalog,archive=openPersistentPmtiles(source.archiveUrl,source.sourceVersion);
  const encoded=new Map<string,Record<string,unknown>>();
  for(const tile of osmTiles(view,16)){
   const bytes=await archive.getZxy(tile.z,tile.x,tile.y);if(!bytes)continue;
   const decoded=new VectorTile(new Pbf(bytes.data));
   for(const name of ['roads','trails']){const layer=decoded.layers[name];if(layer)for(let i=0;i<layer.length;i++){const p=layer.feature(i).properties;encoded.set(String(p.name),p);}}
  }
  check(version+'-actual-encoded-tags',encoded.size===6&&encoded.get('Graded ferrata')?.via_ferrata_scale==='2+'&&encoded.get('Legacy ferrata')?.ferrata==='yes',[...encoded.keys()]);
  const preferences={roads:false,pois:false,names:false,buildings:false};
  const loaded=await loadOsmSceneFeatures(catalog,view,[source.sourceId],preferences,new AbortController().signal);
  const ferratas=loaded.features.filter(f=>isViaFerrata(f.properties));
  check(version+'-three-explicit-ferratas',new Set(ferratas.map(f=>f.properties.name)).size===3&&ferratas.every(f=>f.kind==='TRAIL'&&expected.includes(String(f.properties.name))),ferratas.map(f=>f.properties.name));
  check(version+'-difficulty-and-route-approach-are-not-ferratas',loaded.features.filter(f=>!isViaFerrata(f.properties)).some(f=>f.properties.name==='Ferrata approach')&&loaded.features.some(f=>f.properties.name==='Difficult ordinary trail'&&!isViaFerrata(f.properties)));
  check(version+'-shared-colour-and-inspection',ferratas.every(f=>outdoorWayFacts(f.properties).color===OUTDOOR_VIA_FERRATA.color&&osmMapHit('TRAIL',f.key,f.geometry,f.properties).objectType==='Via ferrata'));
  const hidden=await loadOsmSceneFeatures(catalog,view,[],{...preferences,roads:true},new AbortController().signal);
  check(version+'-trail-control-hides-ferratas',!hidden.features.some(f=>isViaFerrata(f.properties)));
  const holder=document.body.appendChild(document.createElement('div'));holder.style.cssText='position:fixed;inset:0;z-index:10000;background:#eee';
  const protocol='ferrata-'+version;maplibregl.addProtocol(protocol,async(request,controller)=>{const m=/\/(\d+)\/(\d+)\/(\d+)$/.exec(request.url);if(!m)throw Error('Bad test tile');const tile=await archive.getZxy(Number(m[1]),Number(m[2]),Number(m[3]),controller.signal);return {data:tile?.data??new ArrayBuffer(0)};});
  const preferences2d={roadsEnabled:false,poisEnabled:false,namesEnabled:false,buildingsEnabled:false,poiCategories:[]};
  const layers=outdoorMapLayers(catalog,preferences2d,true,false).filter(l=>/:(roads|trails)(-via-ferrata)?$/.test(l.id));
  const map=new maplibregl.Map({container:holder,center:[-9.15,38.75],zoom:17,fadeDuration:0,attributionControl:false,style:{version:8,sources:{'rockdev-map-ferrata-proof':{type:'vector',tiles:[protocol+'://tile/{z}/{x}/{y}'],minzoom:10,maxzoom:16}},layers:[{id:'background',type:'background',paint:{'background-color':'#eee'}},...layers]}});
  const errors:string[]=[];map.on('error',e=>errors.push(String(e.error)));
  try{
   await new Promise<void>((accept,reject)=>{const timer=setTimeout(()=>reject(Error('Ferrata map timeout: '+errors.join(';'))),30000);map.once('idle',()=>{clearTimeout(timer);accept();});});
   const names=new Set(map.queryRenderedFeatures().filter(f=>f.layer.id.endsWith('-via-ferrata')).map(f=>f.properties.name));
   check(version+'-maplibre-renders-ferratas-with-roads-off',expected.every(name=>names.has(name)),[...names]);
   check(version+'-maplibre-style-valid',errors.length===0,errors);
  }finally{map.remove();maplibregl.removeProtocol(protocol);holder.remove();}
  const overlays=new CesiumSceneOverlays(viewer,()=>100);
  try{
   await overlays.syncOsm(loaded.features,{namesEnabled:false} as WorkspaceMapProps);
   const entities=overlays.osm.entities.values.filter(e=>e.polyline&&!e.id.endsWith(':casing'));
   const purple=entities.filter(e=>{const material=e.polyline!.material?.getValue(viewer.clock.currentTime);return material?.color&&material.color.equalsEpsilon(Color.fromCssColorString(OUTDOOR_VIA_FERRATA.color),.001);});
   check(version+'-native-cesium-ferrata-lines',purple.length===ferratas.length&&entities.length>=6,{purple:purple.length,lines:entities.length});
   await new Promise<void>(accept=>{const remove=viewer.scene.postRender.addEventListener(()=>{remove();accept();});viewer.scene.requestRender();});
  }finally{overlays.destroy();}
 }
 return checks;
}
