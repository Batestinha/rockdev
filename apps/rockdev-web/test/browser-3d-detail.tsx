import "../src/ui.css";
import React from 'react';
import {createRoot} from 'react-dom/client';
import {Retained3DMap} from '../src/Retained3DMap.js';
import {LanguageProvider} from '../src/language.js';
import {initializePreferences} from '../src/workspace-preferences.js';
import {viewCamera} from '../src/cesium-map-camera.js';
import {cesiumMovingQuality} from '../src/cesium-motion-quality.js';
import {retainCesiumRefinementPicking} from '../src/cesium-refinement-picking.js';
import {osmGeographicMaximumZoom,classifyOsmLabels,osmLabelVisible,osmHistoricalLabelUsable,OSM_LABEL_SCHEMA,ROCKDEV_POI_CATEGORIES} from '@topomare/rockdev-contracts';
import {selectOsmSymbols} from '../src/osm-label-rendering.js';
import {outdoorMapLayers} from '../src/outdoor-map-style.js';
import {mapAnnotationLayers} from '../src/map-annotations.js';
import {inspectOsmLabels,hasCanonicalGeographicLabels} from '../src/osm-label-capability.js';
import {loadOsmSceneFeatures} from '../src/osm-overlay-features.js';
import {osmSources} from './osm-fixture.js';
import maplibregl from 'maplibre-gl';
import {Viewer,Cesium3DTileset,Cartographic,Cartesian2} from 'cesium';
import '../src/styles.css';

initializePreferences({language:'en'});
const state={loading:true,failed:[],ready:false,trustedInputs:0} as {loading:boolean;failed:string[];ready:boolean;trustedInputs:number};
const camera={center:[-9.15,38.75] as [number,number],zoom:19,bearing:0,revision:1};
function viewer():Viewer|undefined{
 const h=document.querySelector('.cesium-map-host') as any,canvas=h?.querySelector('canvas');let f=h?.[Object.keys(h).find(k=>k.startsWith('__reactFiber'))!];
 for(;f;f=f.return)for(let hook=f.memoizedState;hook&&typeof hook==='object';hook=hook.next){const c=hook.memoizedState?.current;if(c?.scene?.canvas===canvas&&c.isDestroyed)return c;}
}
const snapshot=()=>{const v=viewer(),diagnostics=(window as any).__rockdevCesiumDiagnostics?.();return {...state,diagnostics,
  camera:v?viewCamera(v,camera):undefined,position:v?[v.camera.positionWC.x,v.camera.positionWC.y,v.camera.positionWC.z]:undefined,
  orientation:v?[v.camera.heading,v.camera.pitch,v.camera.roll]:undefined,
  collision:v?.scene.screenSpaceCameraController.enableCollisionDetection,inertiaZoom:v?.scene.screenSpaceCameraController.inertiaZoom};};
document.addEventListener('pointerdown',e=>{if(e.isTrusted)state.trustedInputs++;});
async function refinementProof(){
 const main=viewer()!;main.useDefaultRenderLoop=false;
 const div=document.createElement('div');div.style.cssText='position:fixed;inset:0;z-index:30000';document.body.append(div);
 const native=new Viewer(div,{globe:false,baseLayer:false,animation:false,timeline:false,baseLayerPicker:false,geocoder:false,homeButton:false,
  sceneModePicker:false,navigationHelpButton:false,fullscreenButton:false,selectionIndicator:false,infoBox:false,requestRenderMode:true,
  maximumRenderTimeChange:Infinity,skyBox:false,skyAtmosphere:false,msaaSamples:1,contextOptions:{webgl:{alpha:false,antialias:false}}});
 try{
  const tiles=await Cesium3DTileset.fromUrl('/fixture/refinement.json',{enableCollision:true});native.scene.primitives.add(tiles);
  native.camera.setView({destination:main.camera.positionWC,orientation:{direction:main.camera.directionWC,up:main.camera.upWC}});
  const ready=async()=>{const end=performance.now()+15000;while(performance.now()<end){native.scene.requestRender();
   if(tiles.tilesLoaded&&(tiles as any)._selectedTiles.length)return;await new Promise(r=>setTimeout(r,75));}throw Error('Refinement did not settle');};
  const pixels=()=>new Promise<number[]>(resolve=>{const remove=native.scene.postRender.addEventListener(()=>{
   remove();const canvas=document.createElement('canvas');canvas.width=1;canvas.height=1;const context=canvas.getContext('2d')!;
   context.drawImage(native.canvas,Math.floor(native.canvas.width/2),Math.floor(native.canvas.height/2),1,1,0,0,1,1);resolve([...context.getImageData(0,0,1,1).data]);});native.scene.requestRender();});
  await ready();const before={pixel:await pixels(),errors:(tiles as any)._selectedTiles.map((t:any)=>t.geometricError)};
  if(!before.errors.includes(64)||before.pixel[0]!<=before.pixel[1]! * 2)throw Error('Coarse parent regression was not reproduced');
  tiles.skipLevelOfDetail=true;native.scene.requestRender();await new Promise(r=>setTimeout(r,500));await ready();
  const unadaptedHeight=tiles.getHeight(Cartographic.fromDegrees(-9.15,38.75),native.scene);
  if(Math.abs(unadaptedHeight!-104)>.1)throw Error('Native coarse collision mismatch must be reproduced');
  const releasePicking=retainCesiumRefinementPicking(tiles);
  const after={pixel:await pixels(),errors:(tiles as any)._selectedTiles.map((t:any)=>t.geometricError),height:tiles.getHeight(Cartographic.fromDegrees(-9.15,38.75),native.scene)};
  if(!after.errors.includes(0)||after.pixel[1]!<=after.pixel[0]! * 2)throw Error('Fine child pixels must replace the coarse parent');
  if(!tiles.enableCollision||!Number.isFinite(after.height)||Math.abs(after.height!-100)>.1)throw Error('Refined collision surface must remain correct');
  const depth=native.scene.pickPosition(new Cartesian2(native.canvas.clientWidth/2,native.canvas.clientHeight/2));
  if(!depth||Math.abs(Cartographic.fromCartesian(depth).height-100)>.2)throw Error('Refined editing depth must match the displayed surface');
  if(!(window as any).__rockdevCesiumDiagnostics().scene.skipLevelOfDetail)throw Error('Application must enable the verified refinement policy');
  const ray=native.camera.getPickRay(new Cartesian2(native.canvas.clientWidth/2,native.canvas.clientHeight/2))!;
  const selected=(tiles as any)._selectedTiles,point=(tiles as any).pick(ray,(native.scene as any).frameState);
  if(!point||Math.abs(Cartographic.fromCartesian(point).height-100)>.2)throw Error('Camera ray must match the visible fine child');
  // A child miss must leave the parent surface available beside the patch.
  const outside=tiles.getHeight(Cartographic.fromDegrees(-9.145,38.75),native.scene);
  if(!selected.length||Math.abs(outside!-104)>.2)throw Error('Uncovered parent surface must remain pickable');
  releasePicking();
  if(Math.abs(tiles.getHeight(Cartographic.fromDegrees(-9.15,38.75),native.scene)!-unadaptedHeight!)>.1)throw Error('Picking adapter must restore native behavior');
  return {before,after,unadaptedHeight,outside,depthHeight:Cartographic.fromCartesian(depth).height};
 }finally{native.destroy();div.remove();main.useDefaultRenderLoop=true;main.scene.requestRender();}
}
async function policyProof(){
 const checks:string[]=[],check=(name:string,pass:boolean)=>{if(!pass)throw Error(name);checks.push(name);};
 const controls={names:true,pois:true,roads:true,trails:true,poiCategories:ROCKDEV_POI_CATEGORIES};
 for(const [p,max] of [[{place:'continent'},5],[{place:'region'},5],[{place:'country'},7],[{place:'state'},10],
   [{boundary:'administrative',admin_level:'6'},12],[{boundary:'statistical'},12],
   [{kind:'country'},7],[{kind:'region'},10],[{label_class:'settlement',display_min_zoom:3},7]] as const){
  check('semantic-maximum-'+checks.length,osmGeographicMaximumZoom(p)===max);
  check('exclusive-maximum-'+checks.length,!osmLabelVisible({...p,name:'Setúbal'},max,controls));
 }
 for(const p of [{place:'town'},{natural:'beach'},{natural:'peak'},{highway:'path'},{leisure:'nature_reserve'},{amenity:'school'}])
  check('local-name-preserved-'+checks.length,osmGeographicMaximumZoom(p)===24);
 check('legacy-fragment-hidden',!osmHistoricalLabelUsable({label_class:'boundary','@relation_id':'42'},true));
 const labels=[1,2].map(id=>({key:'place:'+id,kind:'LABEL' as const,geometry:{type:'Point' as const,coordinates:[-9.15,38.75]},
  properties:{...classifyOsmLabels({place:'town',name:'Setúbal'},'osm:node:'+id)[0]}}));
 check('distinct-same-name-identities',selectOsmSymbols([...labels,labels[0]!]).features.length===2);
 check('near-motion-quality',JSON.stringify(cesiumMovingQuality(19,false))===JSON.stringify({scale:.85,error:24}));
 check('far-motion-quality',JSON.stringify(cesiumMovingQuality(16,false))===JSON.stringify({scale:.35,error:96}));
 check('measured-fallback',JSON.stringify(cesiumMovingQuality(19,false,true))===JSON.stringify({scale:.35,error:96}));
 const evidence=await fetch('/fixture/label-evidence').then(r=>r.json());
 const boundaries=evidence.labels.filter((f:any)=>f.properties.label_class==='boundary');
 check('relation-fragments-collapse-before-encoding',boundaries.length===2&&boundaries.every((f:any)=>f.geometry.type==='Point'));
 check('same-named-distinct-relations-preserved',new Set(boundaries.map((f:any)=>f.properties.source_id)).size===2);
 const anchor=boundaries.find((f:any)=>f.properties.source_id==='osm:relation:42').geometry.coordinates;
 check('canonical-anchor-excludes-hole',!(anchor[0]>-9.1504&&anchor[0]<-9.1496&&anchor[1]>38.7496&&anchor[1]<38.7504));
 const source={...osmSources[1]!,sourceId:'detail',minimumZoom:0,maximumZoom:16,labelSchema:OSM_LABEL_SCHEMA,outdoorContract:'topomare.rockdev.outdoor-vector.v1',archiveUrl:location.origin+'/fixture/labels-old.pmtiles'};
 const current={...source,sourceVersion:'current-labels-v2',archiveUrl:location.origin+'/fixture/labels-current.pmtiles'};
 await Promise.all([inspectOsmLabels(source as any),inspectOsmLabels(current as any)]);
 check('archive-policy-capability',!hasCanonicalGeographicLabels(source as any)&&hasCanonicalGeographicLabels(current as any));
 const catalog={sources:[source,{...osmSources[1]!,sourceId:'fallback'}]} as any;
 const preferences={namesEnabled:true,poisEnabled:true,roadsEnabled:true,buildingsEnabled:false,poiCategories:ROCKDEV_POI_CATEGORIES};
 const layers=[...outdoorMapLayers(catalog,preferences,true,false),...mapAnnotationLayers(catalog,preferences)];
 // Actual MapLibre style parsing, including shared semantic zoom expressions.
 const div=document.createElement('div');div.style.cssText='position:fixed;width:300px;height:240px;left:0;top:0;z-index:20000';document.body.append(div);
 const sources=Object.fromEntries(catalog.sources.map((s:any)=>['rockdev-map-'+s.sourceId,{type:'vector',tiles:[location.origin+'/fixture/labels/{z}/{x}/{y}.pbf'],minzoom:0,maxzoom:16}]));
 const map=new maplibregl.Map({container:div,style:{version:8,glyphs:location.origin+'/map-assets/fonts/{fontstack}/{range}.pbf',sources,layers} as any,center:camera.center,zoom:19,attributionControl:false});
 try{await new Promise<void>((resolve,reject)=>{map.once('idle',()=>resolve());map.once('error',e=>reject(e.error));setTimeout(()=>reject(Error('Style timeout')),20000);});
  check('actual-maplibre-style-valid',map.isStyleLoaded());
  const visible=map.queryRenderedFeatures().filter(f=>f.layer.id.includes('label_'));
  check('local-labels-render-from-encoded-tiles',visible.some(f=>['Setúbal','Praia de teste','Escola Árvore','18'].includes(f.properties.label_text)));
  check('broad-area-labels-hidden-at-detail',visible.every(f=>!['country','continent'].includes(f.properties.place)&&f.properties.label_class!=='boundary'));
  const encoded=map.querySourceFeatures('rockdev-map-detail',{sourceLayer:'label_points'});
  check('overzoom-address-stored-in-z16',encoded.some(f=>f.properties.label_class==='address'&&f.properties.display_min_zoom===18));
  const zoom=async(z:number)=>{await new Promise<void>(resolve=>{map.once('idle',()=>resolve());map.jumpTo({zoom:z});});return map.queryRenderedFeatures();};
  const country=await zoom(6);check('legacy-country-fallback',country.some(f=>f.layer.id.endsWith(':place-names')&&f.properties.kind==='country'));
  const district=await zoom(9);check('legacy-district-fallback',district.some(f=>f.layer.id.endsWith(':place-names')&&f.properties.kind==='county'));
  const detailed=await zoom(12);check('fallback-district-ends-before-twelve',!detailed.some(f=>f.properties.kind==='county'));
 }finally{map.remove();div.remove();}
 // Both 3D engines consume this decoder. Exercise actual PMTiles ranges and
 // encoded features, including the old-archive fallback, before native placement.
 for(const archive of [source,current]){
  const fallback={...osmSources[1]!,sourceId:'decoder-fallback',sourceVersion:'fallback-policy-v1',minimumZoom:0,maximumZoom:16,archiveUrl:source.archiveUrl};
  const catalog={sources:[archive,fallback]} as any;
  const load=(zoom:number)=>loadOsmSceneFeatures(catalog,{west:-9.152,east:-9.148,south:38.748,north:38.752,zoom},[],
   {names:true,pois:true,roads:true,buildings:false,poiCategories:ROCKDEV_POI_CATEGORIES},new AbortController().signal);
  const overview=await load(6),detail=await load(19);
  check('3d-country-one-canonical-anchor-'+archive.sourceVersion,overview.features.filter(f=>f.properties.name==='Portugal').length===1);
  check('3d-broad-names-hidden-at-detail-'+archive.sourceVersion,detail.features.every(f=>osmGeographicMaximumZoom(f.properties)===24));
  check('3d-distinct-same-name-towns-'+archive.sourceVersion,detail.features.filter(f=>f.properties.name==='Setúbal').length===2);
 }
 return checks;
}
Object.assign(window,{detailFixture:{snapshot,viewer,policyProof,refinementProof}});
createRoot(document.getElementById('root')!).render(<LanguageProvider><div style={{height:'100dvh'}}>
 <Retained3DMap provider="cesium-ion" selectionRevision={1} active={true} onAdmissionChange={v=>state.ready=v}
  onLoading={v=>state.loading=v} onFailure={v=>state.failed.push(v)} cameraRequest={camera}
  hierarchyPlaces={[]} overlaySourceIds={[]} terrainEnabled={false} terrainTool="NONE" coordinatePicking={false}
  onSelect={()=>{}} onCoordinatePick={()=>{}} rasterLayers={[]} rasterStates={[]} namesEnabled={false}/>
</div></LanguageProvider>);
