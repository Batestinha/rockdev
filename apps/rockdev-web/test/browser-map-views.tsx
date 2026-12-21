import "../src/ui.css";
import {osmSources} from './osm-fixture.js';
// Isolated browser fixture: actual React/MapLibre, local fake Google SDK, no accounts.
import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import maplibregl from "maplibre-gl";
import { WorkspaceMap } from "../src/WorkspaceMap.js";
import {MapLayerControl} from '../src/MapLayerControl.js';
import {hierarchyContext} from '../src/map-hierarchy-context.js';
import {useGoogle3DConfiguration} from '../src/google-3d-runtime-api.js';
import {WorkspacePanel} from '../src/WorkspacePanel.js';
import {DiscoveryCandidateChoices,type DiscoveryCandidateChoice} from '../src/DiscoveryCandidateChoices.js';
import {MapHitChooser} from '../src/MapHitChooser.js';
import {preferMarkerHits,type MapHitCollection,type MapHit} from '../src/map-hits.js';
import {MapKey} from '../src/MapKey.js';
import {mapVectorKinds,mapVectorStages} from '../src/map-vector-filter.js';
import {placeMarkerImage,placeArtworkLoaded} from '../src/place-artwork.js';
import { LanguageProvider } from "../src/language.js";
import { initializePreferences } from "../src/workspace-preferences.js";
import { googleRange, type MapViewMode } from "../src/map-view-policy.js";
import "../src/styles.css";
import {buildMapNodesV1} from '@topomare/rockdev-contracts';
import type {DiscoveryScanCoverage} from '@topomare/rockdev-contracts';

const fixture: any = (window as any).viewFixture = { sdkLoads: 0, creations: 0, maps: [], reports: [], googleFrameImages:new WeakSet() };
const noHighlight=()=>undefined;
/** Each family's mark in the canvas pixels all three renderers use (user, 2026-11-12): the amber outline of an
 * opportunity, the slate magnifying glass of a search area, and neither on a saved boulder. */
fixture.markPixels=()=>{
  if(!placeArtworkLoaded())return undefined;
  const amber=(r:number,g:number,b:number)=>r>200&&g>110&&g<180&&b<80,slate=(r:number,g:number,b:number)=>Math.abs(r-0x33)<16&&Math.abs(g-0x41)<16&&Math.abs(b-0x55)<16;
  const count=(key:Parameters<typeof placeMarkerImage>[0],test:(r:number,g:number,b:number)=>boolean)=>{const image=placeMarkerImage(key);let pixels=0;
    for(let i=0;i<image.data.length;i+=4)if(image.data[i+3]!>200&&test(image.data[i]!,image.data[i+1]!,image.data[i+2]!))pixels++;return pixels;};
  return [...(['MACHINE_BOULDER','COMPLEX_CLUSTER','EXPOSED_BEDROCK','ROCKFALL_RECEIVING'] as const).map(key=>({key,mark:'amber outline',changed:count(key,amber),plainBoulder:count('BOULDER',amber)})),
    {key:'BOULDER_SEARCH_AREA',mark:'magnifying glass',changed:count('BOULDER_SEARCH_AREA',slate),plainBoulder:count('BOULDER',slate)}];
};
fixture.resetMarkerWork=()=>fixture.markerWork={connected:0,disconnected:0,positionWrites:0,graphicsChanges:0,appends:0};
fixture.resetMarkerWork();
initializePreferences({language:"en"});
const fixtureOptions=new URLSearchParams(location.search);
let overlayFailures = fixtureOptions.has("overlay-failure") ? 1 : 0;
const coverageInteractiveFailure=fixtureOptions.has('coverage-interactive-failure');
const coverageFailure=fixtureOptions.has('coverage-failure');
const addControl = maplibregl.Map.prototype.addControl;
maplibregl.Map.prototype.addControl = function (...args) { fixture.flat = this; return addControl.apply(this, args); };
class FakeMap extends HTMLElement {
  center: any; private distance = 1000; tilt = 55; heading = 0; mode = "HYBRID";
  cameraPosition?: {lat:number;lng:number;altitude:number};
  get range() { return this.distance; }
  set range(value: number) { this.distance = value; if (this.isConnected) this.changed(); }
  constructor(options: any) { super(); Object.assign(this, options); fixture.creations++; fixture.maps.push(this); }
  append(...nodes:(Node|string)[]){fixture.markerWork.appends++;for(const node of nodes)if(node instanceof Fake3DMarker&&!(node as any).label){
    const template=node.firstElementChild as HTMLTemplateElement|null,image=template?.content?.querySelector('img');
    if(template?.tagName!=="TEMPLATE"||!image||!fixture.googleFrameImages.has(image))
      throw new Error('Optimized RockDev markers require a frame-owned template image, not a direct img or pin');
    if(overlayFailures){overlayFailures--;throw new Error('synthetic marker failure');}
  }super.append(...nodes);}
  connectedCallback() { this.changed(); }
  flyCameraTo({ endCamera }: any) {
    fixture.flights = (fixture.flights ?? 0) + 1;
    if (endCamera.altitudeMode === "CLAMP_TO_GROUND") throw new Error("Google camera animations do not support marker clamping");
    Object.assign(this, endCamera); this.changed();
  }
  changed() { this.cameraPosition={lat:this.center.lat+this.range*1e-7,lng:this.center.lng,altitude:(this.center.altitude??0)+this.range};this.dispatchEvent(new Event("gmp-centerchange"));
    // This fixture exercises a startup failure, before a successful account
    // observation. Do not race a timer against React's first overlay effect.
    if(overlayFailures)return;
    setTimeout(() => this.dispatchEvent(Object.assign(new Event("gmp-steadychange"), { isSteady: true })), 5); }
}
class FakeMarker extends HTMLElement {
  constructor(options:any) { super(); if(!options?.anchorLeft?.includes('px'))throw new Error('Only administrative side slots may use HTML markers; ordinary RockDev markers stay optimized');Object.assign(this,options); }
}
class Fake3DMarker extends HTMLElement {
  private coordinate:any;
  private order:number|undefined;
  get zIndex(){return this.order;}
  set zIndex(value:number|undefined){if(value!==undefined&&value<0)throw new Error('Google 3D zIndex must be nonnegative');this.order=value;}
  get position(){return this.coordinate;}
  set position(value:any){if(this.isConnected)fixture.markerWork.positionWrites++;this.coordinate=value;}
  constructor(options:any){super();Object.assign(this,options);}
  connectedCallback(){fixture.markerWork.connected++;}
  disconnectedCallback(){fixture.markerWork.disconnected++;}
  replaceChildren(...nodes:(Node|string)[]){fixture.markerWork.graphicsChanges++;super.replaceChildren(...nodes);}
}
class FakePin extends HTMLElement { constructor(options: any) { super();
  Object.assign(this, options); } }
class FakePolygon extends HTMLElement {
  path:any;innerPaths:any;
  constructor(options:any) {super();if(coverageInteractiveFailure||coverageFailure)throw new Error('synthetic interactive polygon failure');
    if('path' in options||'innerPaths' in options)throw new Error('geometry must be assigned after construction');Object.assign(this,options);}
}
class FakePlainPolygon extends HTMLElement {
  path:any;innerPaths:any;
  constructor(options:any) {super();if(coverageFailure)throw new Error('synthetic polygon failure');
    if('path' in options||'innerPaths' in options)throw new Error('geometry must be assigned after construction');Object.assign(this,options);}
}
class FakePolyline extends HTMLElement {constructor(options:any){super();Object.assign(this,options);}}
customElements.define('test-google-polyline',FakePolyline);
customElements.define('test-google-polygon',FakePolygon);
customElements.define('test-google-polygon-fallback',FakePlainPolygon);
customElements.define("test-google-map", FakeMap); customElements.define("test-google-marker", FakeMarker);
customElements.define("test-google-3d-marker",Fake3DMarker);customElements.define("test-google-pin", FakePin);
const fakeGoogle = { maps: { importLibrary: async () => ({ Map3DElement: FakeMap, MarkerElement:FakeMarker, MarkerInteractiveElement:FakeMarker,Marker3DInteractiveElement: Fake3DMarker,
  Polyline3DElement:FakePolyline, Polyline3DInteractiveElement:FakePolyline, PinElement: FakePin, Polygon3DInteractiveElement:FakePolygon,Polygon3DElement:FakePlainPolygon,
  AltitudeMode: { CLAMP_TO_GROUND: "CLAMP_TO_GROUND", RELATIVE_TO_GROUND: "RELATIVE_TO_GROUND" } }) } };
const installGoogleFrame=(frame:HTMLIFrameElement)=>{const target=frame.contentWindow;if(!target)return;
  const create=target.document.createElement.bind(target.document);
  target.document.createElement=((name:string,...options:any[])=>{const element=create(name,...options);
    if(name.toLowerCase()==='img')fixture.googleFrameImages.add(element);return element;}) as typeof target.document.createElement;
  (target as any).google=fakeGoogle;const append=target.document.head.append.bind(target.document.head);
  target.document.head.append=(...nodes)=>{for(const node of nodes){
  if (node instanceof target.HTMLScriptElement && node.src.startsWith("https://maps.googleapis.com/")) {
    fixture.sdkLoads++; fixture.scriptUrl = node.src;
    fixture.resolveSdk = () => (target as any).rockdevGoogleMapsReady();
  } else append(node);
  }};
};
new MutationObserver(()=>document.querySelectorAll<HTMLIFrameElement>('iframe[title="Google 3D map"]').forEach(frame=>{
  if(frame.dataset.fixtureInstalled)return;frame.dataset.fixtureInstalled='true';
  frame.addEventListener('load',()=>installGoogleFrame(frame));
})).observe(document.documentElement,{childList:true,subtree:true});
const nativeQuery=document.querySelector.bind(document),nativeQueryAll=document.querySelectorAll.bind(document);
const googleFrame=()=>nativeQuery('iframe[title="Google 3D map"]') as HTMLIFrameElement|null;
(document as any).querySelector=(selector:string)=>nativeQuery(selector)??googleFrame()?.contentDocument?.querySelector(selector)??null;
(document as any).querySelectorAll=(selector:string)=>{const parent=[...nativeQueryAll(selector)];
  const child=googleFrame()?.contentDocument?.querySelectorAll(selector);return [...parent,...(child?[...child]:[])];};
const place = { placeId: "place-one", name: "Test boulder", kind: "BOULDER", featureKind: "BOULDER", lifecycle: "DEVELOPMENT_STARTED",source:'DIRECT',
  parentPlaceId: null, location: { type: "Point", coordinates: [-9.09, 38.44] }, revealChildrenAtZoom: 15 };
const sector = {placeId:'test-sector',name:'Test sector',kind:'SECTOR',lifecycle:'DEVELOPMENT_STARTED',
  parentPlaceId:null,revealChildrenAtZoom:17,labelPoint:{type:'Point',coordinates:[-9.09,38.44]},
  footprint:{type:'Polygon',coordinates:[[[-9.0904,38.4396],[-9.0896,38.4396],[-9.0896,38.4404],
    [-9.0904,38.4404],[-9.0904,38.4396]]]}};
const sectorBoulders=[{...place,placeId:'sector-boulder-one',parentPlaceId:sector.placeId},
  {...place,placeId:'sector-boulder-two',parentPlaceId:sector.placeId,
    location:{type:'Point',coordinates:[-9.0899,38.44005]}}];
const candidate = { candidateId: "candidate-one", candidateKind: "BOULDER", status: "UNREVIEWED", score: 0.9,
  modalities: [], location: { type: "Point", coordinates: [-9.091, 38.441] } };
const candidateItems = [candidate,
  { ...candidate, candidateId: "candidate-two", candidateKind: "LOW_CLIFF", location: { type: "Point", coordinates: [-9.09105, 38.44104] } },
  { ...candidate, candidateId: "candidate-three", candidateKind: "CLIFF_TO_APRON", location: { type: "Point", coordinates: [-9.0911, 38.44108] } }];
const counts={total:1,queued:0,running:0,completed:1,retrying:0,skipped:0,unavailable:0};
const facts={measuredAreaSquareMetres:512**2,validAreaSquareMetres:512**2,processedAreaSquareMetres:512**2,sourceRevisions:[],sourcesTruncated:false};
const scanCoverage:DiscoveryScanCoverage={schemaVersion:7,contract:'topomare.rockdev.discovery-coverage.v7',generatedAt:new Date().toISOString(),summaryScope:'VISIBLE_CELLS',
  aggregated:false,cellSizeMetres:512,summary:null,features:[{type:'Feature',id:'scan-one',geometry:{type:'Polygon',coordinates:[[
    [-9.093,38.439],[-9.089,38.439],[-9.089,38.443],[-9.093,38.443],[-9.093,38.439]]]},
    properties:{id:'scan-one',stage:'SCANNED',paused:false,retrying:0,needsAttention:0,updating:false,areas:1,scans:counts,lidar:counts,
      imagery:counts,lastCompletedAt:new Date().toISOString(),retryAt:null,failureCode:null,cellAreaSquareMetres:512**2,sourceCoverage:{lidar:facts,imagery:facts},center:[-9.091,38.441]}}]};
function Harness() {
  const [mode, setMode] = useState<MapViewMode>("DGT_2D"), [active, setActive] = useState(true), [mounted, setMounted] = useState(true);
  const [selected, setSelected] = useState<string>(), [selectedCandidate, setSelectedCandidate] = useState<string>();
  const [places, setPlaces] = useState<any[]>([place]), [candidates, setCandidates] = useState(true);
  const [selectedFootprint,setSelectedFootprint]=useState<any>();
  const [areaContext,setAreaContext]=useState(false);
  const containerFootprints=useMemo(()=>areaContext?hierarchyContext(places,selected,new Set(places.map(place=>place.placeId))).footprints:undefined,
    [areaContext,places,selected]);
  const [selectedNode,setSelectedNode]=useState<any>(),[exploreNode,setExploreNode]=useState<any>();
  const [candidateKind, setCandidateKind] = useState<string>();
  const [candidateData,setCandidateData]=useState(candidateItems);
  const [candidateGroup,setCandidateGroup]=useState<DiscoveryCandidateChoice>();
  const [collectHits,setCollectHits]=useState(false),[hits,setHits]=useState<MapHitCollection>();
  const [legendVisible,setLegendVisible]=useState(false);
  const [candidateGroupExplore,setCandidateGroupExplore]=useState<{coordinate:[number,number];zoom:number;revision:number}>();
  const selectCandidate=(id:string)=>{setSelectedCandidate(id);setSelected(undefined);setCandidateGroup(undefined);};
  const selectHit=(hit:MapHit)=>{setHits(undefined);if(hit.kind==='PLACE'){setSelected(hit.id);setSelectedCandidate(undefined);}else if(hit.kind==='CANDIDATE')selectCandidate(hit.id);};
  const selectNode=(node:any)=>{if(node.kind==='PLACE'){setSelected(node.placeId);setSelectedNode(undefined);
    if(node.nextExpansionZoom!==null)setExploreNode({node,revision:Date.now()});
  }else setSelectedNode(node);};
  const visibleCandidates=useMemo(()=>candidateData.filter(item=>!candidateKind||item.candidateKind===candidateKind),[candidateData,candidateKind]);
  const [labels, setLabels] = useState(true), [editing, setEditing] = useState(false), [failure, setFailure] = useState<string>();
  const [googleAttempt,setGoogleAttempt]=useState(0);
  const [googleAdmission,setGoogleAdmission]=useState<string>();
  const [trails,setTrails]=useState(false),[pois,setPois]=useState(false);
  const [coverageVisible,setCoverageVisible]=useState(true),[coverageStale,setCoverageStale]=useState(false),[selectedScan,setSelectedScan]=useState<string>();
  const configured = !new URLSearchParams(location.search).has("unconfigured");
  const configuration=useGoogle3DConfiguration();
  const unavailableReason=!configured?'No Google account is enabled.':configuration.unavailableReason(
    googleAdmission===`${configuration.selectionRevision}:${googleAttempt}`);
  const effectiveMode = editing || unavailableReason ? "DGT_2D" : mode;
  useEffect(()=>{if(unavailableReason)setMode('DGT_2D');},[unavailableReason]);
  const changeMode=(next:MapViewMode)=>{if(next==='GOOGLE_3D'&&failure){setFailure(undefined);setGoogleAttempt(value=>value+1);}setMode(next);};
  Object.assign(fixture, { setMode:changeMode, setActive, setMounted, setLabels, setCandidates, setCandidateKind, setEditing, setPlaces,
    setSelected,setSelectedCandidate,setSelectedFootprint,setSelectedNode,setAreaContext,sector,sectorBoulders,selectedNode,
    setCandidateData,candidateItems,candidate,googleAdmission,unavailableReason,setCollectHits,setHits,hits,setLegendVisible,
    namedHierarchy:[{...sector,placeId:'test-region',name:'Test region',kind:'REGION'},
      {...sector,placeId:'test-area',name:'Test area',kind:'AREA',parentPlaceId:'test-region'},
      {...sector,parentPlaceId:'test-area'},...sectorBoulders],
    setGoogleZoom:(zoom:number)=>{const map=fixture.maps.at(-1);map.dispatchEvent(new WheelEvent('wheel'));
      map.range=googleRange({center:[map.center.lng,map.center.lat],zoom,bearing:0,pitch:0},map.clientHeight||document.querySelector('.google-place-map')!.clientHeight);},
    nodeAtZoom:(zoom:number)=>buildMapNodesV1(places,zoom).find(node=>node.kind==='PLACE'&&node.placeId===sector.placeId),
    exploreSector:()=>setExploreNode({node:buildMapNodesV1(places,16)[0],revision:Date.now()}),
    exploreSelectedNode:()=>selectedNode&&setExploreNode({node:selectedNode,revision:Date.now()}),
    setTrails,setPois,setCoverageVisible,setCoverageStale,selectedScan,mode: effectiveMode, active, selected, selectedCandidate, failure, place });
  return <><div style={{position:'fixed',left:40,top:0,zIndex:20,background:'#173126'}}><MapLayerControl viewMode={effectiveMode}
    onViewModeChange={changeMode} {...(unavailableReason?{threeDUnavailableReason:unavailableReason}:{})}/></div>
    <div hidden={!active}>{mounted ? <WorkspaceMap viewMode={effectiveMode} active={active} googleSelectionRevision={configured?configuration.selectionRevision:undefined} retryRevision={googleAttempt}
    onAdmissionChange={(provider,admitted)=>{if(provider==='google-maps')setGoogleAdmission(admitted?`${configuration.selectionRevision}:${googleAttempt}`:undefined);}}
    labelsEnabled={labels} onLoading={loading => { fixture.loading = loading; }}
    onFailure={(_provider,message) => { setFailure(message); setMode("DGT_2D"); }}
    hierarchyPlaces={places} selectedPlaceId={selected} selectedFootprint={selectedFootprint} containerFootprints={containerFootprints}
    {...(collectHits?{onMapHits:(collection:MapHitCollection)=>setHits(preferMarkerHits(collection))}:{})}
    {...(selectedNode?{selectedNodeKey:selectedNode.key,selectedNodePlaceIds:selectedNode.children.map((child:any)=>child.placeId)}:{})}
    {...(exploreNode?{exploreNode}:{})} {...(selectedNode?.kind==='COUNT_GROUP'?{fanNode:selectedNode}:{})} onNodeSelect={selectNode}
    onCandidateGroupSelect={setCandidateGroup} {...(candidateGroupExplore?{candidateGroupExplore}:{})}
    detectorCandidates={visibleCandidates as any} showDetectorCandidates={candidates}
    mapCatalog={{schemaVersion:4,catalogVersion:'osm-fixture',sources:osmSources} as any} namesEnabled={false} poisEnabled={pois} selectedDetectorCandidateId={selectedCandidate} overlaySourceIds={trails?['portugal-trails']:[]} terrainEnabled={false} terrainTool="NONE"
    scanCoverage={scanCoverage} showScanCoverage={coverageVisible} scanCoverageStale={coverageStale} onScanCoverageSelect={setSelectedScan}
    coordinatePicking={editing} onCoordinatePick={() => { fixture.picks = (fixture.picks ?? 0) + 1; }}
    onMapContextMenu={value => { fixture.contextPoint = value;
      if(value)fixture.contextPoints=[...(fixture.contextPoints??[]),value]; }}
    onSelect={id => { setSelected(id); setSelectedCandidate(undefined); }}
    onDetectorCandidateSelect={selectCandidate}
    onViewportChange={viewport => { fixture.reports.push({ mode: effectiveMode, viewport }); }}/>:null}</div>
    <aside id="workspace-context" style={{position:'absolute',right:0,top:0,width:320,maxHeight:'95vh',overflow:'auto',zIndex:10,background:'#173126'}}/>
    {legendVisible?<MapKey open onOpenChange={setLegendVisible} content={{places:true,candidates:true,kinds:mapVectorKinds,stages:mapVectorStages,
      approaches:false,osmTrails:false,rockdevTrails:false,roads:false,viaFerratas:false,officialRoutes:false,outdoor:false,pois:false,rasters:[],scanCoverage:false}}/>:null}
    <WorkspacePanel title="Choose an object" open={!!hits} onClose={()=>setHits(undefined)}>
      {hits?<MapHitChooser collection={hits} onSelect={selectHit} onHighlight={noHighlight}
        onZoom={()=>setCandidateGroupExplore({coordinate:hits.coordinate!,zoom:hits.zoom??21,revision:Date.now()})}/>:null}
    </WorkspacePanel>
    <WorkspacePanel title="Opportunities" open={!!candidateGroup} onClose={()=>setCandidateGroup(undefined)}>
      {candidateGroup?<DiscoveryCandidateChoices choice={candidateGroup} candidates={visibleCandidates as any}
        places={places} onSelectPlace={id=>{setSelected(id);setCandidateGroup(undefined);}}
        onZoom={(coordinate,zoom)=>setCandidateGroupExplore({coordinate,zoom,revision:Date.now()})} onSelect={selectCandidate}/>:null}
    </WorkspacePanel></>;
}
createRoot(document.getElementById("root")!).render(
  <React.StrictMode><LanguageProvider><Harness/></LanguageProvider></React.StrictMode>,
);
