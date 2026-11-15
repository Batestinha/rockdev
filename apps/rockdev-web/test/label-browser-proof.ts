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
import {createGoogleOsmElements} from '../src/google-osm-elements.js';
import type {GoogleMaps3DLibrary} from '../src/google-maps-loader.js';
import type {WorkspaceMapProps} from '../src/workspace-map-types.js';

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
  map.remove();maplibregl.removeProtocol('label-proof');text.remove();
  // The actual Cesium SDK and production overlay reconciler, with an isolated
  // flat height fixture. No terrain/provider session or source measurement.
  const [{Viewer,Cartesian3,Color},{CesiumSceneOverlays}]=await Promise.all([import('cesium'),import('../src/cesium-scene-overlays.js')]);
  const viewer=new Viewer(container,{globe:false,baseLayer:false,baseLayerPicker:false,skyBox:false,skyAtmosphere:false,
    animation:false,timeline:false,geocoder:false,homeButton:false,sceneModePicker:false,navigationHelpButton:false,
    fullscreenButton:false,selectionIndicator:false,infoBox:false,requestRenderMode:true,
    contextOptions:{webgl:{preserveDrawingBuffer:true}}});
  viewer.scene.backgroundColor=Color.fromCssColorString('#fffdf4');
  viewer.scene.renderError.addEventListener((_scene,error)=>errors.push(String(error)));
  viewer.camera.setView({destination:Cartesian3.fromDegrees(-9.4205,38.7002,650),orientation:{heading:0,pitch:-Math.PI/2,roll:0}});
  const overlays=new CesiumSceneOverlays(viewer,()=>0);
  const frame=()=>new Promise<void>(accept=>{const remove=viewer.scene.postRender.addEventListener(()=>{remove();accept();});viewer.scene.requestRender();});
  await overlays.syncOsm(symbols,{namesEnabled:true} as WorkspaceMapProps);
  const until=Date.now()+15000;
  while(Date.now()<until&&overlays.osm.entities.values.some(e=>!e.position?.getValue(viewer.clock.currentTime)))await new Promise(resolve=>setTimeout(resolve,100));
  await frame();await new Promise(resolve=>setTimeout(resolve,400));await frame();
  check('cesium-native-labels-and-address',overlays.osm.entities.values.some(e=>e.label?.text?.getValue(viewer.clock.currentTime)==='Edifício Azul\n18')&&overlays.osm.entities.values.some(e=>e.billboard));
  const pixels3d=()=>{const canvas=viewer.canvas,gl=(canvas.getContext('webgl2')??canvas.getContext('webgl'))!;
    const data=new Uint8Array(canvas.width*canvas.height*4);gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,data);return data;};
  const before=pixels3d();overlays.osm.show=false;await frame();const after=pixels3d();
  check('cesium-native-glyphs-render-pixels',before.some((value,i)=>i%4!==3&&Math.abs(value-after[i]!)>15));
  overlays.osm.show=true;
  await overlays.syncOsm(hidden.features.filter(f=>f.kind==='LABEL'||f.kind==='POI'),{namesEnabled:false} as WorkspaceMapProps);await frame();
  check('cesium-label-toggle-preserves-symbol',overlays.osm.entities.values.length===1&&!!overlays.osm.entities.values[0]?.billboard);
  await overlays.syncOsm(symbols,{namesEnabled:true} as WorkspaceMapProps);await frame();
  check('cesium-restores-labels-without-new-viewer',!viewer.isDestroyed()&&overlays.osm.entities.values.filter(e=>e.label).length===symbols.length-1);
  // Google marker construction is checked in the real DOM. This contract
  // fixture makes no claim about Google's live imagery or SDK rendering.
  class Marker extends HTMLElement {constructor(options:Record<string,unknown>){super();Object.assign(this,options);}}
  if(!customElements.get('label-proof-google-marker'))customElements.define('label-proof-google-marker',Marker);
  const sdk={Marker3DInteractiveElement:Marker,AltitudeMode:{CLAMP_TO_GROUND:'CLAMP_TO_GROUND'}} as unknown as GoogleMaps3DLibrary;
  const callbacks={names:true,onTrail:()=>{},onBuilding:()=>{}};
  const googleName=createGoogleOsmElements(sdk,named,callbacks)[0],googleSymbol=createGoogleOsmElements(sdk,unnamed!,callbacks)[0];
  const nameImage=googleName?.querySelector('template')?.content.querySelector('img'),symbolImage=googleSymbol?.querySelector('template')?.content.querySelector('img');
  check('google-custom-image-construction',!!nameImage?.src.startsWith('data:image/png')&&!!symbolImage?.src.startsWith('data:image/svg+xml')&&nameImage.alt==='Escola Açucena');
  check('google-names-switch-construction',createGoogleOsmElements(sdk,named,{...callbacks,names:false}).length===0);
  check('no-cesium-rendering-errors',errors.length===0,errors);
  return {passed:true,checks,errors,cleanup:()=>{overlays.destroy();viewer.destroy();container.remove();}};
}
