// Actual encoded PMTiles, browser decoding, shared 3D preparation and MapLibre.
// Provider SDK acceptance remains a separate live-provider check.
import maplibregl from 'maplibre-gl';
import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import {OSM_LABEL_COVERAGE,OSM_LABEL_SCHEMA,ROCKDEV_POI_CATEGORIES,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {openPersistentPmtiles} from '../src/offline-pmtiles.js';
import {loadOsmSceneFeatures,osmTiles} from '../src/osm-overlay-features.js';
import {outdoorMapLayers,installOutdoorImages} from '../src/outdoor-map-style.js';
import {osmLabelCanvas,osmMakiSvg,selectOsmSymbols} from '../src/osm-label-rendering.js';
import {osmSources} from './osm-fixture.js';

export async function labelBrowserProof(){
  const checks:{name:string;passed:boolean;detail?:unknown}[]=[],errors:string[]=[];
  const check=(name:string,passed:boolean,detail?:unknown)=>{checks.push({name,passed,detail});if(!passed)throw Error(name);};
  const url=new URL('/__validation/labels.pmtiles',location.href).href,version='encoded-label-fixture-v1';
  const archive=openPersistentPmtiles(url,version),header=await archive.getHeader(),metadata=await archive.getMetadata() as {name?:string};
  check('archive-label-metadata',header.maxZoom===16&&metadata.name===OSM_LABEL_SCHEMA);
  const view={west:-9.423,south:38.698,east:-9.417,north:38.702,zoom:18};
  const labels=new Map<string,Record<string,unknown>>();
  for(const tile of osmTiles(view,16)){
    const raw=await archive.getZxy(tile.z,tile.x,tile.y);if(!raw)continue;
    const decoded=new VectorTile(new Pbf(raw.data));
    for(const name of ['label_points','label_lines']){
      const layer=decoded.layers[name];if(!layer)continue;
      for(let i=0;i<layer.length;i++){const p=layer.feature(i).properties;labels.set(String(p.label_id),p);}
    }
  }
  const properties=[...labels.values()];
  check('every-label-family-encoded',Object.keys(OSM_LABEL_COVERAGE).every(cls=>properties.some(p=>p.label_class===cls)),properties.map(p=>[p.label_class,p.label_text]));
  check('address-stored-at-16-displays-at-18',properties.some(p=>p.label_class==='address'&&p.label_text==='18'&&p.display_min_zoom===18));
  check('school-label-deduplicated',properties.filter(p=>p.label_text==='Escola Açucena').length===1);
  check('portuguese-and-elevation-preserved',properties.some(p=>p.label_text==='Cume\n245 m')&&properties.some(p=>p.label_text==='Ribeira da Água'));
  const source={...osmSources[1]!,sourceId:'encoded-labels',sourceVersion:version,archiveUrl:url,minimumZoom:6,maximumZoom:16,
    vectorSchema:'ROCKDEV_OUTDOOR_V1',outdoorContract:'topomare.rockdev.outdoor-vector.v1',labelSchema:OSM_LABEL_SCHEMA};
  const catalog={sources:[source]} as unknown as RockdevMapCatalog;
  const preferences={roads:true,pois:true,names:true,buildings:false,poiCategories:ROCKDEV_POI_CATEGORIES};
  const scene=await loadOsmSceneFeatures(catalog,view,[source.sourceId],preferences,new AbortController().signal);
  const symbols=scene.features.filter(f=>f.kind==='LABEL'||f.kind==='POI');
  check('shared-3d-preparation-preserves-labels',symbols.length+symbols.filter(f=>f.properties.address_label_id).length===labels.size&&symbols.every(f=>f.geometry.type==='Point'),{prepared:symbols.length,encoded:labels.size});
  check('shared-3d-name-and-address-visible-together',symbols.some(f=>f.properties.label_text==='Edifício Azul\n18'));
  const unnamed=symbols.find(f=>f.properties.symbol==='drinking-water');
  check('unnamed-amenity-pictogram',!!unnamed&&!!osmMakiSvg(unnamed.properties)&&!osmLabelCanvas(unnamed.properties));
  const below=await loadOsmSceneFeatures(catalog,{...view,zoom:17},[source.sourceId],preferences,new AbortController().signal);
  check('address-hidden-below-display-zoom',!below.features.some(f=>f.properties.label_class==='address'));
  const hidden=await loadOsmSceneFeatures(catalog,view,[source.sourceId],{...preferences,names:false},new AbortController().signal);
  check('names-switch-preserves-unnamed-symbols',hidden.features.filter(f=>f.kind==='POI'||f.kind==='LABEL').length===1&&hidden.features.some(f=>f.properties.symbol==='drinking-water'));
  const categories=await loadOsmSceneFeatures(catalog,view,[source.sourceId],{...preferences,poiCategories:[]},new AbortController().signal);
  check('category-selection-hides-poi-labels',!categories.features.some(f=>f.kind==='POI'));
  const noWays=await loadOsmSceneFeatures(catalog,view,[],{...preferences,roads:false},new AbortController().signal);
  check('road-and-trail-controls',!noWays.features.some(f=>['road','trail'].includes(String(f.properties.label_class))));
  const dense=Array.from({length:300},(_,i)=>({...symbols[0]!,key:'dense:'+i,properties:{...symbols[0]!.properties,label_id:'dense:'+i,label_text:'Dense '+i,priority:i%5}}));
  const selected=selectOsmSymbols(dense),reversed=selectOsmSymbols([...dense].reverse());
  check('deterministic-250-symbol-limit',selected.limited&&selected.features.length===250&&JSON.stringify(selected.features.map(f=>f.key))===JSON.stringify(reversed.features.map(f=>f.key)));
  await Promise.all([document.fonts.load('13px "Noto Sans"'),document.fonts.load('italic 13px "Noto Sans"')]);
  const named=symbols.find(f=>f.properties.label_text==='Escola Açucena')!;
  const text= document.body.appendChild(osmLabelCanvas(named.properties)!);text.style.cssText='position:fixed;bottom:0;left:0;z-index:10001;background:white';
  const pixels=text.getContext('2d')!.getImageData(0,0,text.width,text.height).data;
  check('text-only-marker-has-visible-glyphs',pixels.some((value,index)=>index%4===3&&value>0));
  const container=document.createElement('div');container.style.cssText='position:fixed;inset:0;z-index:10000;background:white';document.body.appendChild(container);
  maplibregl.addProtocol('label-proof',async(request,controller)=>{
    const match=/\/(\d+)\/(\d+)\/(\d+)$/u.exec(request.url);if(!match)throw Error('Invalid label fixture tile');
    const tile=await archive.getZxy(Number(match[1]),Number(match[2]),Number(match[3]),controller.signal);
    return {data:tile?.data??new ArrayBuffer(0)};
  });
  const annotations={roadsEnabled:true,poisEnabled:true,namesEnabled:true,buildingsEnabled:false,poiCategories:ROCKDEV_POI_CATEGORIES};
  const layers=outdoorMapLayers(catalog,annotations,true,false).filter(layer=>layer.id.includes(':label_'));
  const map=new maplibregl.Map({container,style:{version:8,glyphs:location.origin+'/map-assets/fonts/{fontstack}/{range}.pbf',
    sources:{'rockdev-map-encoded-labels':{type:'vector',tiles:['label-proof://tiles/{z}/{x}/{y}'],minzoom:6,maxzoom:16}},
    layers:[{id:'label-background',type:'background',paint:{'background-color':'#fffdf4'}},...layers]},
    center:[-9.4205,38.7002],zoom:18,attributionControl:false,fadeDuration:0,canvasContextAttributes:{preserveDrawingBuffer:true}});
  map.on('error',event=>errors.push(String(event.error)));
  const idle=()=>new Promise<void>((accept,reject)=>{const timer=setTimeout(()=>reject(Error('Label map did not become idle: '+errors.join(';'))),30000);map.once('idle',()=>{clearTimeout(timer);accept();});map.triggerRepaint();});
  await new Promise<void>((accept,reject)=>{map.once('load',()=>accept());map.once('error',e=>reject(e.error));});
  installOutdoorImages(map);await idle();
  const rendered=()=>map.queryRenderedFeatures().filter(f=>f.layer.id.includes(':label_'));
  check('maplibre-renders-encoded-labels',rendered().length>0,rendered().map(f=>f.properties.label_text));
  map.jumpTo({center:[-9.42085,38.70065],zoom:19});await idle();
  check('overzoomed-address-visible',rendered().some(f=>f.properties.label_class==='address'));
  map.jumpTo({bearing:35,pitch:50});await idle();
  check('rotation-and-tilt-render-labels',rendered().length>0);
  for(const layer of layers)map.setLayoutProperty(layer.id,'visibility','none');await idle();
  check('map-labels-hide-in-place',rendered().length===0);
  for(const layer of layers)map.setLayoutProperty(layer.id,'visibility',layer.layout?.visibility??'visible');await idle();
  check('no-rendering-errors',errors.length===0,errors);
  return {passed:true,checks,errors,cleanup:()=>{map.remove();maplibregl.removeProtocol('label-proof');container.remove();text.remove();}};
}
