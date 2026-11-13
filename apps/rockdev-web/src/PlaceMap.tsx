import {useDiscoveryMapModel,type DiscoveryMapModel} from './discovery-map.js';
import type {MapNodeOptionsV1} from '@topomare/rockexplorer/map/hierarchy';
import {approachDraftLayers} from './approach-draft-layers.js';
import {mapFailure} from '@topomare/rockexplorer/map/map-health';
import {imageryTileRefresh} from './workspace-map-layers.js';
import {installDemandImages} from "@topomare/rockexplorer/map/demand-images";
import {hierarchyFeatures} from '@topomare/rockexplorer/map/hierarchy-features';
import {DISCOVERY_CLUSTER_LAYERS,DISCOVERY_CLUSTER_SOURCES,discoveryClusterIconSize,installDiscoveryGroupImages} from './discovery-group-images.js';
import {activateGymGroup} from '@topomare/rockexplorer/map/gym-group-interaction';
import {mapHierarchyViewport,mapContainerScreen} from '@topomare/rockexplorer/map/selection-camera';
import {containerCamera} from '@topomare/rockexplorer/map/container-zoom';
import {NativeThematicLayers} from './native-thematic-layers.js';
import {MapView,type MapClickDetail,type MapFocusRequest,type MapFrameRequest} from '@topomare/rockexplorer';
import {buildCatalogStyle} from '@topomare/rockexplorer/map/catalog-style';
import {markerScale,markerIconSize} from '@topomare/rockexplorer/map/place-layers';
import {mapHitHighlightColor} from '@topomare/rockexplorer/map/container-footprints';
import type {SourceSpecification} from 'maplibre-gl';
import '@topomare/rockexplorer/styles.css';
import {useMapPickInput} from './use-map-pick-input.js';
import {updateThematicLayers} from './map-thematic-layers.js';
import {applyOutdoorMap,inspectOutdoorLabels,outdoorSources} from './outdoor-map-style.js';
import {outsideOutdoorFilter} from './outdoor-sources.js';
import {useLanguage} from './language.js';
import {attachPrioritySelection} from './priority-selection.js';
import {updateRasterLayers} from "./map-raster-layers.js";
import {rockTypeProtocol,retainRockTypeRenderer} from './rock-type-protocol.js';
import type {DiscoveryMapMarker,RockdevMapCatalog,RockdevMapSource,MapNodeViewportBoundsV1,MapHierarchyExpansion} from '@topomare/rockdev-contracts';
import type {RockdevPlaceV4} from './current-places.js';
import {viaFerrataExpression} from '@topomare/rockdev-contracts';
import maplibregl,{type ExpressionSpecification,type GeoJSONSource,type Map as MapLibreMap,type Marker,type StyleSpecification} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from "react";
import {createMapLibreHitDispatcher,type MapLibreHitContext} from './maplibre-map-hits.js';
import {preserveCameraHandoffSelection} from "./map-view-policy.js";
import {installPersistentPmtilesProtocol} from "./offline-pmtiles.js";
import {DETECTOR_CANDIDATE_HIT_LAYER_IDS,SEARCH_AREA_HIT_LAYER_IDS,mapSelectionVisibilityOperations,overlayLayerPrefix,PLACE_HIT_LAYER_IDS,siteMapContainerClassName,siteMapStyleIdentity,mapSelectionNeedsCenter,terrainConfigurationNeedsApply} from "./site-map-policy.js";
import {AREA_SELECTION_MAX_ZOOM,candidatesFromMapHits,detectorAreaFootprintsGeoJson,detectorSelectionFrameKey,polygonBounds} from "./detector-map-policy.js";
import {discoveryMarkerImage,discoveryMarkerImageId} from "./discovery-marker.js";
import {placeArtworkKeys} from "./place-artwork.js";
import {updateDiscoveryCoverageLayer} from './discovery-coverage-layer.js';
import {setMapSourceData} from './map-source-data.js';
import {isHumanMapPlace,mapPlacePriority} from './map-place-priority.js';
import {geometryDraftGeoJson} from "./place-geometry-map.js";
import {mapLibreRasterSource} from "./map-catalog-api.js";
import {portableMapSourceAvailable} from "./portable-map-registry.js";
import {isDisplayTerrainSource,terrainSourceForViewport,type TerrainDemSource} from "./terrain-selection.js";
import {PublishedTerrainSampler} from './published-terrain-sampler.js';
import {candidateStatusPresentation,lifecyclePresentation,mapMarkerImageId,placeMarkerKey} from "./presentation-registry.js";
import {applyMapAnnotations,annotationLayerPrefix,buildingMapFacts,DEFAULT_MAP_ANNOTATIONS,MAP_FONT,type MapAnnotationPreferences} from "./map-annotations.js";
export type {TerrainMeasurement,TrailSegmentFacts} from './workspace-map-types.js';
import type {WorkspaceMapProps} from './workspace-map-types.js';
import {COMPACT_WORKSPACE_QUERY} from './compact-layout.js';
/** Rockexplorer composes the map (renderer, places, hits, camera, location, guidance,
 * access, footprints, highlight, search marker, context menu). This file adds what
 * only Rockdev shows: discovery candidates and coverage, scanning and priority
 * selection, drafts, terrain tools, the catalog's layer selection and annotations. */
const EMPTY_SELECTED_NODE_IDS:readonly string[]=[];
// Defaults are dependencies of map effects. Recreating empty arrays on every
// status render needlessly rebuilds worker tiles even when no tool is active.
const EMPTY_MAP_ITEMS:never[]=[];
const EMPTY_FEATURES:GeoJSON.FeatureCollection={type:'FeatureCollection',features:[]};
const PLACE_LAYER='rockdev-place-halo';

const sourceName=(_catalog:RockdevMapCatalog,source:RockdevMapSource)=>`rockdev-map-${source.sourceId}`;

export function catalogStyle(catalog:RockdevMapCatalog|undefined,baseSourceId:string|undefined,overlaySourceIds:string[],
  _terrainActive:boolean,online:boolean,annotations:MapAnnotationPreferences=DEFAULT_MAP_ANNOTATIONS,hillshade=false):StyleSpecification {
  return buildCatalogStyle(catalog,baseSourceId,overlaySourceIds,{
    available:source=>online||portableMapSourceAvailable(source.sourceId,source.sourceVersion)!==false,
    source:descriptor=>{
      const source=catalog!.sources.find(item=>item.sourceId===descriptor.sourceId)!;
      if('archiveUrl' in source)installPersistentPmtilesProtocol((scheme,handler)=>maplibregl.addProtocol(scheme,handler),
        source.archiveUrl,source.sourceVersion,source.kind==='RASTER_DEM_PMTILES'&&source.encoding==='terrarium'&&
        'terrainPurpose' in source&&source.terrainPurpose==='VISUALIZATION'&&'derivation' in source&&source.derivation?.algorithm==='DGT_MDT10_MAINLAND_DISPLAY_V1');
      if(source.kind==='VECTOR_PMTILES'||source.kind==='VECTOR_TRAILS_PMTILES')return {type:'vector',url:`pmtiles://${source.archiveUrl}`};
      if(source.kind==='RASTER_DEM_PMTILES')return {type:'raster-dem',url:`pmtiles://${source.archiveUrl}`,tileSize:source.tileSize,encoding:source.encoding};
      return mapLibreRasterSource(source) as SourceSpecification;
    },
  },annotations,hillshade);
}

function applyLayerSelection(catalog:RockdevMapCatalog|undefined,instance:MapLibreMap,baseSourceId:string|undefined,overlaySourceIds:readonly string[]):void {
  if(!catalog)return;
  for(const operation of mapSelectionVisibilityOperations(catalog,baseSourceId,overlaySourceIds))
    if(instance.getLayer(operation.layerId))instance.setLayoutProperty(operation.layerId,"visibility",operation.visibility);
}

export function mapPointsGeoJson(places:RockdevPlaceV4[],selectedPlaceId:string|undefined,zoom:number,selectedNodeKey?:string,
  viewport?:MapNodeViewportBoundsV1,selectedNodePlaceIds:readonly string[]=[],expansion?:MapHierarchyExpansion,options?:MapNodeOptionsV1):GeoJSON.FeatureCollection {
  return hierarchyFeatures(places,selectedPlaceId,zoom,(place,selected)=>({priority:mapPlacePriority(place,selected),color:lifecyclePresentation[place.lifecycle].color,iconId:mapMarkerImageId(placeMarkerKey(place),place.lifecycle)}),selectedNodeKey,viewport,selectedNodePlaceIds,expansion,options);
}

function installDiscoveryImages(instance:MapLibreMap){
  const factories=new Map<string,()=>ImageData>();
  for(const artwork of placeArtworkKeys)
    for(const status of Object.keys(candidateStatusPresentation) as DiscoveryMapMarker["status"][])
      factories.set(discoveryMarkerImageId(artwork,status),()=>discoveryMarkerImage(artwork,status));
  installDemandImages(instance,factories);
}

/** Rockdev's own sources and layers, below the shared place markers. Idempotent per style. */
function installRockdevLayers(instance:MapLibreMap,hierarchyPlaces:RockdevPlaceV4[],selectedPlaceId:string|undefined,
  detectorCandidates:DiscoveryMapMarker[],selectedDetectorCandidateId:string|undefined,showDetectorCandidates:boolean,discovery:DiscoveryMapModel,expansion?:MapHierarchyExpansion,bottomInset=0){
  installDiscoveryImages(instance);
  const before=instance.getLayer(PLACE_LAYER)?PLACE_LAYER:undefined;
  if(!instance.getSource("rockdev-profile")){
    instance.addSource("rockdev-profile",{type:"geojson",data:EMPTY_FEATURES});
    instance.addLayer({id:"rockdev-profile",type:"line",source:"rockdev-profile",paint:{"line-color":"#d4380d","line-width":3,"line-dasharray":[2,1]}},before);
  }
  if(instance.getSource("rockdev-detector-candidates"))return;
  // The shared pipeline supplies final nodes. MapLibre does no additional clustering.
  const data=discovery.features(instance.getZoom(),expansion,selectedPlaceId,selectedDetectorCandidateId,mapHierarchyViewport(instance,hierarchyPlaces,bottomInset));
  const clusterLayout=(_family:keyof typeof DISCOVERY_CLUSTER_SOURCES):NonNullable<maplibregl.SymbolLayerSpecification['layout']>=>({'icon-image':['get','iconId'],'icon-size':discoveryClusterIconSize,
    'icon-offset':['get','iconOffset'],'icon-allow-overlap':true,'icon-ignore-placement':true,'icon-pitch-alignment':'viewport','icon-rotation-alignment':'viewport'});
  instance.addSource('rockdev-detector-candidates',{type:'geojson',data:data.OPPORTUNITY,maxzoom:22});
  instance.addSource('rockdev-search-areas',{type:'geojson',data:data.SEARCH_AREA,maxzoom:22});
  instance.addSource("rockdev-detector-areas",{type:"geojson",data:detectorAreaFootprintsGeoJson(detectorCandidates,selectedDetectorCandidateId,showDetectorCandidates)});
  instance.addLayer({id:"rockdev-detector-area-selected-fill",type:"fill",source:"rockdev-detector-areas",filter:["==",["get","selected"],true],
    paint:{"fill-color":["get","color"],"fill-opacity":0.22}},before);
  instance.addLayer({id:"rockdev-detector-area-selected-line",type:"line",source:"rockdev-detector-areas",filter:["==",["get","selected"],true],
    paint:{"line-color":["get","color"],"line-width":3,"line-dasharray":[3,2]}},before);
  instance.addLayer({id:DISCOVERY_CLUSTER_LAYERS.OPPORTUNITY,type:'symbol',source:'rockdev-detector-candidates',filter:['has','point_count'],layout:clusterLayout('OPPORTUNITY')},before);
  instance.addLayer({id:"rockdev-detector-candidate-halo",type:"circle",source:"rockdev-detector-candidates",filter:["!",["has","point_count"]],
    paint:{"circle-radius":markerScale(23/44,17/36),"circle-color":"#102a43","circle-opacity":["case",["get","selected"],0.9,0]}},before);
  instance.addLayer({id:"rockdev-detector-candidates",type:"symbol",source:"rockdev-detector-candidates",filter:["!",["has","point_count"]],
    layout:{"icon-image":["get","iconId"],"icon-size":markerIconSize,"icon-allow-overlap":true,"icon-ignore-placement":true,"icon-pitch-alignment":"viewport",
      "icon-rotation-alignment":"viewport","symbol-sort-key":["case",["get","selected"],1,0]}},before);
  // Search areas draw above opportunities: someone chose them.
  instance.addLayer({id:DISCOVERY_CLUSTER_LAYERS.SEARCH_AREA,type:'symbol',source:'rockdev-search-areas',filter:['has','point_count'],layout:clusterLayout('SEARCH_AREA')},before);
  instance.addLayer({id:"rockdev-search-area-halo",type:"circle",source:"rockdev-search-areas",filter:["!",["has","point_count"]],
    paint:{"circle-radius":markerScale(23/44,17/36),"circle-color":"#102a43","circle-opacity":["case",["get","selected"],0.9,0]}},before);
  instance.addLayer({id:"rockdev-search-areas",type:"symbol",source:"rockdev-search-areas",filter:["!",["has","point_count"]],
    layout:{"icon-image":["get","iconId"],"icon-size":markerIconSize,"icon-allow-overlap":true,"icon-ignore-placement":true,"icon-pitch-alignment":"viewport",
      "icon-rotation-alignment":"viewport","symbol-sort-key":["case",["get","selected"],1,0]}},before);
  instance.addLayer({id:'rockdev-search-area-labels',type:'symbol',source:'rockdev-search-areas',filter:['!',['has','point_count']],
    layout:{'text-field':['get','name'],'text-font':[MAP_FONT],'text-size':['case',['get','selected'],13,12],'text-anchor':'top','text-offset':[0,1.25],'text-max-width':10,'text-padding':2,'text-optional':true},
    paint:{'text-color':'#102a43','text-halo-color':'#ffffff','text-halo-width':1.5}},before);
}

function terrainSourceForMap(catalog:RockdevMapCatalog|undefined,instance:MapLibreMap,purpose:'TERRAIN'|'HILLSHADE'='TERRAIN'):TerrainDemSource|undefined {
  const bounds=instance.getBounds();
  const residentCatalog=catalog?{...catalog,sources:catalog.sources.filter(source=>instance.getSource(sourceName(catalog,source)))} as RockdevMapCatalog:undefined;
  return terrainSourceForViewport(residentCatalog,{west:bounds.getWest(),south:bounds.getSouth(),east:bounds.getEast(),north:bounds.getNorth(),zoom:instance.getZoom()},purpose);
}

export function applyTerrainSource(catalog:RockdevMapCatalog|undefined,instance:MapLibreMap,active:boolean,hillshadeEnabled=false):TerrainDemSource|undefined {
  const candidate=active||hillshadeEnabled?terrainSourceForMap(catalog,instance,active?'TERRAIN':'HILLSHADE'):undefined;
  // Keep this invariant immediately adjacent to setTerrain.  Selection policy
  // changes cannot accidentally turn an ANALYSIS/DETAIL source into terrain.
  const selected=isDisplayTerrainSource(candidate)?candidate:undefined;
  const selectedSourceName=active&&selected?sourceName(catalog!,selected):undefined;
  for(const source of catalog?.sources??[]){
    if(source.kind!=="RASTER_DEM_PMTILES")continue;
    const layerId=`terrain-hillshade-${source.sourceId}`;
    if(instance.getLayer(layerId))instance.setLayoutProperty(layerId,"visibility",hillshadeEnabled&&source.sourceId===selected?.sourceId?"visible":"none");
  }
  if(terrainConfigurationNeedsApply(instance.getTerrain(),selectedSourceName,1))instance.setTerrain(selectedSourceName?{source:selectedSourceName,exaggeration:1}:null);
  return active?selected:undefined;
}

function updateProfileLine(instance:MapLibreMap,from:[number,number],to:[number,number]){
  setMapSourceData(instance.getSource("rockdev-profile") as GeoJSONSource|undefined,{type:"FeatureCollection",features:[{type:"Feature",properties:{},geometry:{type:"LineString",coordinates:[from,to]}}]});
}

export function PlaceMap({
  hierarchyPlaces:rawHierarchyPlaces,hierarchyExpansion,containerFootprints,containerColors,onMapHits,highlightedHit,selectedPlaceId,selectedFootprint,thematicFeatures=EMPTY_MAP_ITEMS,
  navigation,navigationMode,onNavigationPan,locationSource,mapCatalog,baseSourceId,overlaySourceIds,
  terrainEnabled,terrainTool,coordinatePicking,imageryArchiveRevision,geologyArchiveRevision,portablePackRevision,
  onSelect,onCoordinatePick,
  onNodeSelect,selectedNodeKey,selectedNodePlaceIds=EMPTY_SELECTED_NODE_IDS,exploreNode,fanNode,
  online=true,
  imageryRefresh=0,discoverySummary,detectorCandidates=EMPTY_MAP_ITEMS,showDetectorCandidates=false,selectedDetectorCandidateId,
  markerPlacementEnabled=false,draftMarker,
  geometryDraft,geometryFrame,approachDraft,sketchDraft,accessOverlay,accessFitRevision=0,
  onDetectorCandidateSelect,onCandidateGroupSelect,candidateGroupExplore,onDraftMarkerChange,onMapContextMenu,
  onTrailSegment,onTerrainMeasurement,onViewportChange,
  namesEnabled=true,roadsEnabled=false,
  trailsEnabled=overlaySourceIds.some(id=>mapCatalog?.sources.some(s=>s.sourceId===id&&(s.role==='TRAIL_OVERLAY'||'outdoorContract' in s))),
  viaFerratasEnabled=trailsEnabled,poisEnabled=true,poiCategories=DEFAULT_MAP_ANNOTATIONS.poiCategories,
  buildingsEnabled=false,hillshadeEnabled=false,geographicSelection,geographicLocateRevision=0,discoveryLocate,
  onBuildingSelect,active=true,cameraRequest,onCameraChange,registerCameraReader,mapRevealRevision=0,
  nativeThematicLayers=EMPTY_MAP_ITEMS,nativeThematicRevision=0,onNativeThematicReport,
  rasterLayers=EMPTY_MAP_ITEMS,rasterStates=EMPTY_MAP_ITEMS,inspectCoordinate,onInspectCoordinate,onRasterError,mapBottomInset=0,
  coverageMode="LIDAR",coverageOpacity=1,scanCoverage,showScanCoverage=false,scanCoverageStale=false,onScanCoverageSelect,selectingScanCells=false,selectedScanCellIds=EMPTY_MAP_ITEMS,prioritySelection=EMPTY_MAP_ITEMS,priorityRulePreview=EMPTY_MAP_ITEMS,priorityRuleArea,scanningOrigin,scanningCells=EMPTY_MAP_ITEMS,geologyOutline,selectionMode="REPLACE",onSelectionGesture,
}:WorkspaceMapProps){
  const {t,language}=useLanguage();
  const discovery=useDiscoveryMapModel({hierarchyPlaces:rawHierarchyPlaces,detectorCandidates,showDetectorCandidates,discoverySummary},language);
  const hierarchyPlaces=discovery.places;
  const discoveryRef=useRef(discovery);discoveryRef.current=discovery;
  const nativeThematic=useRef<NativeThematicLayers|undefined>(undefined);
  const geologyShown=rasterStates.some(state=>state.id==='lneg-geological-sheets'&&state.visible);
  const mapHitsRef=useRef(onMapHits);
  const context=useMemo<MapLibreHitContext>(()=>({places:hierarchyPlaces,footprints:containerFootprints,candidates:detectorCandidates,candidatesVisible:showDetectorCandidates,access:accessOverlay,discovery,hierarchyExpansion,bottomInset:mapBottomInset}),
    [hierarchyPlaces,containerFootprints,detectorCandidates,showDetectorCandidates,accessOverlay,discovery,hierarchyExpansion,mapBottomInset]);
  const hitContext=useRef(context);
  const [hitDispatch]=useState(createMapLibreHitDispatcher);
  // Native events must see committed props, never speculative transition renders.
  useLayoutEffect(()=>{mapHitsRef.current=onMapHits;hitContext.current=context;},[onMapHits,context]);
  useLayoutEffect(()=>()=>hitDispatch.cancel(),[hitDispatch,active,selectedPlaceId,selectedDetectorCandidateId,
    approachDraft,geometryDraft,markerPlacementEnabled,coordinatePicking,terrainTool,inspectCoordinate,selectingScanCells,
    roadsEnabled,poisEnabled,buildingsEnabled,showScanCoverage]);
  const selectionRef=useRef({selectionMode,onSelectionGesture});selectionRef.current={selectionMode,onSelectionGesture};
  const activeRef=useRef(active);activeRef.current=active;
  const lastMapReveal=useRef(0);
  const surface=useRef<HTMLDivElement>(null);
  const pickInput=useMapPickInput(surface);
  const map=useRef<MapLibreMap|null>(null);
  const [mapRevision,setMapRevision]=useState(0);
  const loaded=useRef(false);
  const profileStart=useRef<[number,number]|undefined>(undefined);
  const approachDrag=useRef(approachDraft?.onDrag);approachDrag.current=approachDraft?.onDrag;
  const sketchDrag=useRef(sketchDraft?.onDrag);sketchDrag.current=sketchDraft?.onDrag;
  const sketchHandle=useRef<{marker:Marker;dragging:boolean}|undefined>(undefined);
  const activeTerrainSource=useRef<TerrainDemSource|undefined>(undefined);
  const annotations={namesEnabled,roadsEnabled,trailsEnabled,viaFerratasEnabled,poisEnabled,poiCategories,buildingsEnabled};
  const latest=useRef({annotations,hillshadeEnabled,terrainEnabled,baseSourceId,overlaySourceIds,hierarchyPlaces,selectedPlaceId,detectorCandidates,selectedDetectorCandidateId,showDetectorCandidates,
    onSelect,onNodeSelect,hierarchyExpansion,onDetectorCandidateSelect,onCandidateGroupSelect,onCoordinatePick,onTerrainMeasurement,coordinatePicking,markerPlacementEnabled,onDraftMarkerChange,onTrailSegment,terrainTool,
    inspectCoordinate,onInspectCoordinate,selectingScanCells,onScanCoverageSelect,onBuildingSelect,onMapContextMenu,accessOverlay,approachDraft,mapCatalog,mapBottomInset});
  latest.current={annotations,hillshadeEnabled,terrainEnabled,baseSourceId,overlaySourceIds,hierarchyPlaces,selectedPlaceId,detectorCandidates,selectedDetectorCandidateId,showDetectorCandidates,
    onSelect,onNodeSelect,hierarchyExpansion,onDetectorCandidateSelect,onCandidateGroupSelect,onCoordinatePick,onTerrainMeasurement,coordinatePicking,markerPlacementEnabled,onDraftMarkerChange,onTrailSegment,terrainTool,
    inspectCoordinate,onInspectCoordinate,selectingScanCells,onScanCoverageSelect,onBuildingSelect,onMapContextMenu,accessOverlay,approachDraft,mapCatalog,mapBottomInset};
  const samplerRef=useRef(new PublishedTerrainSampler(rasterLayers.find(l=>l.kind==='ELEVATION'),online));
  samplerRef.current=new PublishedTerrainSampler(rasterLayers.find(l=>l.kind==='ELEVATION'),online);
  const lastCenteredDetectorCandidateRef=useRef<string|undefined>(undefined);
  const styleIdentity=`${siteMapStyleIdentity(mapCatalog?.catalogVersion)}:${portablePackRevision??"online"}:${portablePackRevision&&!online?"portable":"connected"}`;
  // The style is built once per renderer; layer selection, annotations and hillshade are applied to the live map.
  const style=useMemo(()=>catalogStyle(mapCatalog,baseSourceId,overlaySourceIds,terrainEnabled,online,annotations,hillshadeEnabled),[styleIdentity]);
  const featuresAt=useMemo(()=>(zoom:number,viewport:MapNodeViewportBoundsV1)=>mapPointsGeoJson(hierarchyPlaces,selectedPlaceId,zoom,selectedNodeKey,viewport,selectedNodePlaceIds,hierarchyExpansion,discovery.hierarchyOptions),
    [hierarchyPlaces,selectedPlaceId,selectedNodeKey,selectedNodePlaceIds,hierarchyExpansion,discovery]);
  const picking=coordinatePicking||markerPlacementEnabled||terrainTool!=="NONE";

  const activateDiscoveryGroup=(instance:MapLibreMap,detail:MapClickDetail):boolean=>{
    const layers=Object.values(DISCOVERY_CLUSTER_LAYERS).filter(id=>instance.getLayer(id));
    const key=layers.length?instance.queryRenderedFeatures(detail.point,{layers})[0]?.properties?.nodeKey:undefined;
    if(typeof key!=='string')return false;
    const p=latest.current,model=discoveryRef.current,node=model.nodes(instance.getZoom(),p.hierarchyExpansion,mapHierarchyViewport(instance,p.hierarchyPlaces,p.mapBottomInset)).find(n=>n.key===key);
    if(!node)return true;
    if(node.nextExpansionZoom!==null){const target=node.area?containerCamera(node,mapContainerScreen(instance,p.mapBottomInset)):undefined;
      instance.easeTo({...target??{center:node.point,zoom:node.nextExpansionZoom},offset:[0,-(p.mapBottomInset??0)/2],duration:350});}
    else p.onCandidateGroupSelect?.(model.choice(node));
    return true;
  };
  /** Rockdev's tools consume clicks before the shared selection; the hit dispatcher reads committed props. */
  const onMapPoint=(coordinate:[number,number],detail:MapClickDetail):boolean=>{
    const instance=map.current,p=latest.current;if(!instance)return false;
    hitDispatch.cancel();
    if(detail.originalEvent.target instanceof Element&&detail.originalEvent.target.closest('[data-approach-vertex],[data-sketch-handle]'))return true;
    if(p.inspectCoordinate){p.onInspectCoordinate?.(coordinate,{...pickInput.current,ctrlKey:detail.originalEvent.ctrlKey,metaKey:detail.originalEvent.metaKey});return true;}
    if(p.selectingScanCells)return true;
    if(p.markerPlacementEnabled){p.onDraftMarkerChange?.(coordinate);return true;}
    if(p.coordinatePicking){p.onCoordinatePick(coordinate[0],coordinate[1]);return true;}
    if(p.terrainTool==="ELEVATION"){void samplerRef.current.point(coordinate).then(sample=>p.onTerrainMeasurement?.({kind:"ELEVATION",...sample}));return true;}
    if(p.terrainTool==="PROFILE"){
      if(!profileStart.current){profileStart.current=coordinate;updateProfileLine(instance,coordinate,coordinate);return true;}
      const from=profileStart.current;profileStart.current=undefined;updateProfileLine(instance,from,coordinate);
      void samplerRef.current.profile(from,coordinate).then(profile=>p.onTerrainMeasurement?.({kind:"PROFILE",from,to:coordinate,...profile}));return true;
    }
    if(activateDiscoveryGroup(instance,detail))return true;
    if(activateGymGroup(instance,detail.point,p.hierarchyPlaces,node=>p.onNodeSelect?.(node),p.hierarchyExpansion,discoveryRef.current.hierarchyOptions,p.mapBottomInset))return true;
    if(mapHitsRef.current){
      hitDispatch.dispatch(instance,detail.point,()=>hitContext.current,collection=>{if(map.current===instance&&activeRef.current)mapHitsRef.current?.(collection);});
      return true;
    }
    return false;
  };
  /** Legacy embedded map consumers retain their one-feature callbacks: clusters, candidates and basemap features, in layer order. */
  const onUnhandledClick=(coordinate:[number,number],detail:MapClickDetail)=>{
    const instance=map.current,p=latest.current;if(!instance)return;
    if(activateDiscoveryGroup(instance,detail))return;
    const detectorLayers=[...SEARCH_AREA_HIT_LAYER_IDS,...DETECTOR_CANDIDATE_HIT_LAYER_IDS].filter(id=>instance.getLayer(id));
    const detectorHits=detectorLayers.length?instance.queryRenderedFeatures(detail.point,{layers:detectorLayers}):[];
    const searchAreaId=detectorHits.find(hit=>typeof hit.properties?.placeId==='string')?.properties?.placeId;
    if(typeof searchAreaId==='string'){p.onSelect(searchAreaId);return;}
    const choices=candidatesFromMapHits(p.detectorCandidates,detectorHits);
    if(choices.length>1){p.onCandidateGroupSelect?.({ids:choices.map(candidate=>candidate.candidateId),coordinate});return;}
    const detectorCandidateId=choices[0]?.candidateId;
    if(detectorCandidateId){lastCenteredDetectorCandidateRef.current=detectorCandidateId;p.onDetectorCandidateSelect?.(detectorCandidateId);return;}
    const trailLayers=(p.mapCatalog?.sources??[]).filter(source=>source.role==="TRAIL_OVERLAY").map(source=>`${overlayLayerPrefix(source.sourceId)}trails`).filter(layerId=>instance.getLayer(layerId)!==undefined);
    if(trailLayers.length>0){
      const trail=instance.queryRenderedFeatures(detail.point,{layers:trailLayers})[0];
      if(trail){
        const property=(name:string)=>typeof trail.properties?.[name]==="string"?trail.properties[name] as string:undefined;
        const osmWayId=property("osmWayId"),trailClass=property("trailClass"),name=property("name"),ref=property("ref"),surface=property("surface"),accessClass=property("accessClass");
        p.onTrailSegment?.({...(osmWayId?{osmWayId}:{}),...(trailClass?{trailClass}:{}),...(name?{name}:{}),...(ref?{ref}:{}),...(surface?{surface}:{}),...(accessClass?{accessClass}:{})});
        return;
      }
    }
    if(instance.getLayer('rockdev-scan-coverage-fill')){
      const cell=instance.queryRenderedFeatures(detail.point,{layers:['rockdev-scan-coverage-fill']})[0];
      if(cell?.properties?.id){p.onScanCoverageSelect?.(String(cell.properties.id));return;}
    }
    const buildingLayers=(p.mapCatalog?.sources??[]).map(source=>`${annotationLayerPrefix(source.sourceId)}buildings-3d`).filter(layer=>instance.getLayer(layer));
    if(buildingLayers.length){
      const building=instance.queryRenderedFeatures(detail.point,{layers:buildingLayers})[0];
      if(building?.properties)p.onBuildingSelect?.(buildingMapFacts(building.properties));
    }
  };
  const onStyleReady=(instance:MapLibreMap)=>{
    const p=latest.current;
    installRockdevLayers(instance,p.hierarchyPlaces,p.selectedPlaceId,p.detectorCandidates,p.selectedDetectorCandidateId,p.showDetectorCandidates,discoveryRef.current,p.hierarchyExpansion,p.mapBottomInset);
    loaded.current=true;
    applyLayerSelection(p.mapCatalog,instance,p.baseSourceId,p.overlaySourceIds);
    activeTerrainSource.current=applyTerrainSource(p.mapCatalog,instance,p.terrainEnabled,p.hillshadeEnabled);
    applyMapAnnotations(instance,p.mapCatalog,p.annotations);
    if(p.mapCatalog)void inspectOutdoorLabels(instance,p.mapCatalog,()=>{if(map.current===instance)setMapRevision(value=>value+1);}).catch(()=>undefined);
    setMapRevision(current=>current+1);
  };
  const attach=(instance:MapLibreMap)=>{
    map.current=instance;
    const releaseClusterImages=installDiscoveryGroupImages(instance);
    return()=>{hitDispatch.cancel();releaseClusterImages();nativeThematic.current?.dispose();nativeThematic.current=undefined;loaded.current=false;if(map.current===instance)map.current=null;};
  };

  useEffect(()=>{
    const instance=map.current;if(!instance||!loaded.current)return;
    applyLayerSelection(mapCatalog,instance,baseSourceId,overlaySourceIds);
  },[baseSourceId,mapCatalog,mapRevision,overlaySourceIds]);

  useEffect(()=>{const m=map.current;if(!m||!loaded.current)return;nativeThematic.current??=new NativeThematicLayers(m);},[mapRevision]);
  useEffect(()=>{nativeThematic.current?.update(active?nativeThematicLayers:[],nativeThematicRevision,onNativeThematicReport??(()=>{}),geologyShown);},
    [nativeThematicLayers,nativeThematicRevision,onNativeThematicReport,active,mapRevision,geologyShown]);
  useEffect(()=>{const m=map.current;if(!m||!loaded.current)return;updateThematicLayers(m,thematicFeatures);},[thematicFeatures,mapRevision]);

  useEffect(()=>{
    if(!map.current||!loaded.current||!selectingScanCells||!active)return;
    return attachPrioritySelection(map.current,()=>selectionRef.current.selectionMode,g=>selectionRef.current.onSelectionGesture?.(g));
  },[selectingScanCells,active,mapRevision]);
  useEffect(()=>{
    const m=map.current;if(!m||!loaded.current)return;
    const id='rockdev-priority-selection',data:GeoJSON.FeatureCollection={type:'FeatureCollection',features:prioritySelection.map(c=>({type:'Feature',id:c.id,geometry:c.geometry,properties:{}}))};
    if(!m.getSource(id))m.addSource(id,{type:'geojson',data});else setMapSourceData(m.getSource(id) as GeoJSONSource,data);
    if(!m.getLayer(id))m.addLayer({id,type:'line',source:id,paint:{'line-color':'#facc15','line-width':5}});
  },[prioritySelection,mapRevision]);
  useEffect(()=>{
    const m=map.current;if(!m||!loaded.current)return;
    const id='rockdev-priority-rule-preview',features:GeoJSON.Feature[]=priorityRulePreview.map(c=>({type:'Feature',geometry:c.geometry,properties:{}}));
    if(priorityRuleArea)features.push({type:'Feature',geometry:priorityRuleArea,properties:{}});
    const data:GeoJSON.FeatureCollection={type:'FeatureCollection',features};
    if(!m.getSource(id))m.addSource(id,{type:'geojson',data});else setMapSourceData(m.getSource(id) as GeoJSONSource,data);
    if(!m.getLayer(id))m.addLayer({id,type:'line',source:id,paint:{'line-color':'#06b6d4','line-width':3,'line-dasharray':[1,2]}});
  },[priorityRulePreview,priorityRuleArea,mapRevision]);
  useEffect(()=>{
    const m=map.current;if(!m||!loaded.current)return;
    const id='rockdev-scanning-plan',features:GeoJSON.Feature[]=scanningCells.flatMap(c=>[
      {type:'Feature' as const,geometry:c.geometry,properties:{kind:'CELL',status:c.unknown.length?'UNKNOWN':c.stageId?'ASSIGNED':'UNASSIGNED'}},
      ...c.mask.components.filter(part=>part.geometry).map(part=>({type:'Feature' as const,geometry:part.geometry!,properties:{kind:part.kind,sourceIds:part.sourceIds.join(',')}})),
    ]);
    if(geologyOutline)features.push({type:'Feature',geometry:geologyOutline,properties:{kind:'UNIT'}});
    if(scanningOrigin)features.push({type:'Feature',geometry:{type:'Point',coordinates:scanningOrigin},properties:{kind:'ORIGIN'}});
    const data:GeoJSON.FeatureCollection={type:'FeatureCollection',features};
    if(!m.getSource(id))m.addSource(id,{type:'geojson',data});else setMapSourceData(m.getSource(id) as GeoJSONSource,data);
    if(!m.getLayer(id+'-mask'))m.addLayer({id:id+'-mask',type:'fill',source:id,filter:['in',['get','kind'],['literal',['URBAN','GEOLOGY']]],
      paint:{'fill-color':['match',['get','kind'],'URBAN','#b45309','#7e22ce'],'fill-opacity':.25}});
    if(!m.getLayer(id+'-cells'))m.addLayer({id:id+'-cells',type:'line',source:id,filter:['==',['get','kind'],'CELL'],
      paint:{'line-color':['match',['get','status'],'UNKNOWN','#d97706','UNASSIGNED','#64748b','#0891b2'],'line-width':2}});
    if(!m.getLayer(id+'-unit'))m.addLayer({id:id+'-unit',type:'line',source:id,filter:['==',['get','kind'],'UNIT'],paint:{'line-color':'#e11d48','line-width':3}});
    if(!m.getLayer(id+'-origin'))m.addLayer({id:id+'-origin',type:'circle',source:id,filter:['==',['get','kind'],'ORIGIN'],
      paint:{'circle-radius':8,'circle-color':'#0e7490','circle-stroke-color':'#fff','circle-stroke-width':3}});
  },[scanningCells,scanningOrigin,geologyOutline,mapRevision]);
  useEffect(()=>{
    if(map.current&&loaded.current)updateDiscoveryCoverageLayer(map.current,scanCoverage,showScanCoverage,scanCoverageStale,selectedScanCellIds,coverageMode,coverageOpacity);
  },[scanCoverage,showScanCoverage,scanCoverageStale,selectedScanCellIds,coverageMode,coverageOpacity,mapRevision]);

  useEffect(()=>{const release=retainRockTypeRenderer();return()=>{maplibregl.removeProtocol('rocktypes');release();};},[]);
  useEffect(()=>{
    if(!map.current||!loaded.current)return;
    maplibregl.addProtocol('rocktypes',rockTypeProtocol);
    const displayLayers=rasterLayers.map(layer=>layer.id==='ortofotos'&&imageryRefresh&&!layer.tiles.startsWith('pmtiles://')?{...layer,tiles:imageryTileRefresh(layer.tiles,imageryRefresh)}:layer);
    updateRasterLayers(map.current,displayLayers,rasterStates,online);
  },[rasterLayers,rasterStates,online,mapRevision,imageryRefresh]);
  useEffect(()=>{const instance=map.current;if(!instance||!loaded.current)return;
    onRasterError?.(undefined);
    const failed=new Set<string>();
    const error=(event:Parameters<typeof mapFailure>[0])=>{const layer=rasterLayers.find(l=>'rockdev-raster-'+l.id===event.sourceId);
      // No data, such as open water, is a coverage boundary and not a failed load.
      // Orthophotos come from a provider that can be slow; the map's own notice retries them and says so.
      if(layer&&layer.id!=='ortofotos'&&mapFailure(event)&&rasterStates.some(s=>s.id===layer.id&&s.visible)){
        failed.add(layer.title);
        onRasterError?.(`${[...failed].join(', ')} could not load some map tiles. Check the connection or toggle the layer to retry.`);
      }};
    instance.on('error',error);return()=>{instance.off('error',error);};
  },[rasterLayers,rasterStates,mapRevision,onRasterError]);
  useEffect(()=>{
    const instance=map.current;
    if(!instance||!loaded.current||!imageryArchiveRevision||!mapCatalog)return;
    const imagery=mapCatalog.sources.find(source=>source.sourceId===baseSourceId);
    if(!imagery||imagery.kind!=="COMPOSITE_IMAGERY")return;
    (instance.getSource(sourceName(mapCatalog,imagery)) as {setUrl?:(url:string)=>unknown}|undefined)?.setUrl?.(`pmtiles://${imagery.archiveUrl}`);
  },[baseSourceId,imageryArchiveRevision,mapCatalog,mapRevision]);
  useEffect(()=>{
    const instance=map.current;
    if(!instance||!loaded.current||!geologyArchiveRevision||mapCatalog?.schemaVersion!==4)return;
    const geology=mapCatalog.sources.find(source=>source.kind==="GEOLOGY_RASTER_PMTILES");
    if(!geology||geology.kind!=="GEOLOGY_RASTER_PMTILES")return;
    (instance.getSource(sourceName(mapCatalog,geology)) as {setUrl?:(url:string)=>unknown}|undefined)?.setUrl?.(`pmtiles://${geology.archiveUrl}`);
  },[geologyArchiveRevision,mapCatalog,mapRevision]);

  useEffect(()=>{
    const instance=map.current;if(!instance||!loaded.current)return;
    let source=instance.getSource("rockdev-geometry-draft") as GeoJSONSource|undefined;
    if(!source&&geometryDraft){
      instance.addSource("rockdev-geometry-draft",{type:"geojson",data:geometryDraftGeoJson()});
      instance.addLayer({id:"rockdev-geometry-area",source:"rockdev-geometry-draft",type:"fill",filter:["==",["get","kind"],"area"],paint:{"fill-color":"#fa8c16","fill-opacity":0.17}});
      instance.addLayer({id:"rockdev-geometry-boundary",source:"rockdev-geometry-draft",type:"line",filter:["==",["get","kind"],"boundary"],paint:{"line-color":"#d46b08","line-width":3}});
      instance.addLayer({id:"rockdev-geometry-points",source:"rockdev-geometry-draft",type:"circle",filter:["==",["geometry-type"],"Point"],paint:{
        "circle-radius":["case",["==",["get","kind"],"label"],8,["==",["get","selected"],true],7,4],
        "circle-color":["match",["get","kind"],"label","#722ed1","seed","#389e0d","#fa8c16"],"circle-stroke-color":"#fff","circle-stroke-width":2}});
      source=instance.getSource("rockdev-geometry-draft") as GeoJSONSource;
    }
    setMapSourceData(source,geometryDraftGeoJson(geometryDraft));
  },[geometryDraft,mapRevision]);

  useEffect(()=>{
    const instance=map.current;if(!instance||!loaded.current)return;
    let source=instance.getSource('rockdev-approach-draft') as GeoJSONSource|undefined;
    if(!source&&approachDraft){
      instance.addSource('rockdev-approach-draft',{type:'geojson',data:approachDraft.data});
      for(const layer of approachDraftLayers('rockdev-approach-draft','rockdev-approach-'))instance.addLayer(layer);
      source=instance.getSource('rockdev-approach-draft') as GeoJSONSource;
    }
    setMapSourceData(source,approachDraft?.data??EMPTY_FEATURES);
    const handles:Marker[]=[];
    for(const vertex of approachDraft?.vertices??[]){
      const button=document.createElement('button');button.type='button';button.dataset.approachVertex='true';button.className='approach-map-vertex';
      button.title=vertex.label;button.setAttribute('aria-label',vertex.label);button.textContent=vertex.text??(vertex.drag?'•':'◉');
      if(vertex.text){button.classList.add('trail-map-point');button.classList.toggle('is-selected',!!vertex.selected);}
      const marker=new maplibregl.Marker({element:button,draggable:Boolean(vertex.drag)}).setLngLat(vertex.coordinate).addTo(instance);handles.push(marker);
      button.addEventListener('click',event=>{event.stopPropagation();if(vertex.drag)approachDraft?.onSelectVertex?.(vertex.drag.vertex,vertex.drag.section);});
      const drag=vertex.drag;
      if(drag){marker.on('dragend',()=>{const p=marker.getLngLat();approachDrag.current?.(drag.section,drag.vertex,[p.lng,p.lat]);});
        button.addEventListener('keydown',event=>{if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key))return;
          event.preventDefault();event.stopPropagation();const p=marker.getLngLat(),step=(event.shiftKey?10:1)/111320;
          approachDrag.current?.(drag.section,drag.vertex,[p.lng+(event.key==='ArrowRight'?step/Math.cos(p.lat*Math.PI/180):event.key==='ArrowLeft'?-step/Math.cos(p.lat*Math.PI/180):0),
            p.lat+(event.key==='ArrowUp'?step:event.key==='ArrowDown'?-step:0)]);});}
    }
    return()=>{for(const handle of handles)handle.remove();};
  },[approachDraft,mapRevision]);

  // Sketch cluster correction: the transformed boulders are a plain preview layer; one draggable handle at the
  // centroid translates the whole cluster. The handle survives preview updates so a drag in progress is never cut.
  useEffect(()=>{
    const instance=map.current;if(!instance||!loaded.current)return;
    let source=instance.getSource('rockdev-sketch-draft') as GeoJSONSource|undefined;
    if(!source&&sketchDraft){
      instance.addSource('rockdev-sketch-draft',{type:'geojson',data:sketchDraft.data});
      instance.addLayer({id:'rockdev-sketch-shift',type:'line',source:'rockdev-sketch-draft',filter:['==',['get','kind'],'shift'],
        paint:{'line-color':'#8c8c8c','line-width':1.5,'line-dasharray':[2,2]}});
      instance.addLayer({id:'rockdev-sketch-hull',type:'line',source:'rockdev-sketch-draft',filter:['==',['get','kind'],'hull'],
        paint:{'line-color':'#d46b08','line-width':1.5,'line-dasharray':[3,2],'line-opacity':.8}});
      instance.addLayer({id:'rockdev-sketch-origin',type:'circle',source:'rockdev-sketch-draft',filter:['==',['get','kind'],'origin'],
        paint:{'circle-radius':4,'circle-color':'#ffffff','circle-opacity':.6,'circle-stroke-color':'#8c8c8c','circle-stroke-width':1.5}});
      instance.addLayer({id:'rockdev-sketch-preview',type:'circle',source:'rockdev-sketch-draft',filter:['==',['get','kind'],'preview'],
        paint:{'circle-radius':7,'circle-color':'#d46b08','circle-stroke-color':'#fff','circle-stroke-width':2}});
      instance.addLayer({id:'rockdev-sketch-labels',type:'symbol',source:'rockdev-sketch-draft',filter:['==',['get','kind'],'preview'],
        layout:{'text-field':['get','name'],'text-font':[MAP_FONT],'text-size':12,'text-anchor':'top','text-offset':[0,.9],'text-max-width':10,'text-optional':true},
        paint:{'text-color':'#102a43','text-halo-color':'#ffffff','text-halo-width':1.5}});
      source=instance.getSource('rockdev-sketch-draft') as GeoJSONSource;
    }
    setMapSourceData(source,sketchDraft?.data??EMPTY_FEATURES);
  },[sketchDraft,mapRevision]);
  useEffect(()=>{
    const instance=map.current;if(!instance||!loaded.current||!sketchDraft)return;
    const button=document.createElement('button');button.type='button';button.dataset.sketchHandle='true';button.className='approach-map-vertex sketch-cluster-handle';
    button.title=sketchDraft.label;button.setAttribute('aria-label',sketchDraft.label);button.textContent='✥';
    const marker=new maplibregl.Marker({element:button,draggable:true}).setLngLat(sketchDraft.handle).addTo(instance);
    const handle={marker,dragging:false};sketchHandle.current=handle;
    marker.on('dragstart',()=>{handle.dragging=true;});
    marker.on('drag',()=>{const p=marker.getLngLat();sketchDrag.current?.([p.lng,p.lat]);});
    marker.on('dragend',()=>{handle.dragging=false;const p=marker.getLngLat();sketchDrag.current?.([p.lng,p.lat]);});
    button.addEventListener('keydown',event=>{if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key))return;
      event.preventDefault();event.stopPropagation();const p=marker.getLngLat(),step=(event.shiftKey?10:1)/111320;
      sketchDrag.current?.([p.lng+(event.key==='ArrowRight'?step/Math.cos(p.lat*Math.PI/180):event.key==='ArrowLeft'?-step/Math.cos(p.lat*Math.PI/180):0),
        p.lat+(event.key==='ArrowUp'?step:event.key==='ArrowDown'?-step:0)]);});
    return()=>{marker.remove();if(sketchHandle.current===handle)sketchHandle.current=undefined;};
  },[Boolean(sketchDraft),sketchDraft?.label,mapRevision]);
  useEffect(()=>{const handle=sketchHandle.current;if(handle&&sketchDraft&&!handle.dragging)handle.marker.setLngLat(sketchDraft.handle);},[sketchDraft?.handle]);

  useEffect(()=>{
    const instance=map.current;if(!instance||!loaded.current)return;
    activeTerrainSource.current=applyTerrainSource(mapCatalog,instance,terrainEnabled,hillshadeEnabled);
  },[mapCatalog,mapRevision,terrainEnabled,hillshadeEnabled]);

  useEffect(()=>{
    const instance=map.current;if(!instance||!loaded.current)return;
    applyMapAnnotations(instance,mapCatalog,{namesEnabled,roadsEnabled,poisEnabled,poiCategories,buildingsEnabled});
    applyOutdoorMap(instance,mapCatalog,{namesEnabled,roadsEnabled,trailsEnabled,viaFerratasEnabled,poisEnabled,poiCategories,buildingsEnabled},
      outdoorSources(mapCatalog).some(source=>overlaySourceIds.includes(source.sourceId)),hillshadeEnabled);
    if(mapCatalog)for(const source of mapCatalog.sources){
      if(source.kind!=='VECTOR_TRAILS_PMTILES'||source.role!=='TRAIL_OVERLAY')continue;
      const paths=['case',viaFerrataExpression(),viaFerratasEnabled,trailsEnabled];
      for(const suffix of ['casing','trails','labels']){
        const id=overlayLayerPrefix(source.sourceId)+suffix;
        if(instance.getLayer(id))instance.setFilter(id,outsideOutdoorFilter(mapCatalog,suffix==='labels'?['all',['has','name'],paths]:paths));
      }
    }
  },[mapCatalog,mapRevision,namesEnabled,roadsEnabled,trailsEnabled,viaFerratasEnabled,poisEnabled,poiCategories,buildingsEnabled,overlaySourceIds,hillshadeEnabled]);

  useEffect(()=>{if(terrainTool!=="PROFILE")profileStart.current=undefined;if(terrainTool==="NONE")setMapSourceData(map.current?.getSource("rockdev-profile") as GeoJSONSource|undefined,EMPTY_FEATURES);},[terrainTool]);

  useEffect(()=>{
    const instance=map.current;if(!instance||!loaded.current||!active)return;
    const update=()=>{
      const data=discovery.features(instance.getZoom(),hierarchyExpansion,selectedPlaceId,selectedDetectorCandidateId,mapHierarchyViewport(instance,hierarchyPlaces,latest.current.mapBottomInset));
      setMapSourceData(instance.getSource('rockdev-detector-candidates') as GeoJSONSource|undefined,data.OPPORTUNITY);
      setMapSourceData(instance.getSource('rockdev-search-areas') as GeoJSONSource|undefined,data.SEARCH_AREA);
    };
    update();instance.on('moveend',update);
    setMapSourceData(instance.getSource('rockdev-detector-areas') as GeoJSONSource|undefined,detectorAreaFootprintsGeoJson(detectorCandidates,selectedDetectorCandidateId,showDetectorCandidates));
    return()=>{instance.off('moveend',update);};
  },[discovery,hierarchyExpansion,selectedPlaceId,selectedDetectorCandidateId,detectorCandidates,showDetectorCandidates,mapBottomInset,mapRevision]);

  useEffect(()=>{
    if(!selectedDetectorCandidateId){lastCenteredDetectorCandidateRef.current=undefined;return;}
    const instance=map.current;
    const selected=detectorCandidates.find(candidate=>candidate.candidateId===selectedDetectorCandidateId);
    const frameKey=detectorSelectionFrameKey(selectedDetectorCandidateId,Boolean(selected?.footprint));
    if(!instance||!loaded.current||!active||!mapSelectionNeedsCenter(lastCenteredDetectorCandidateRef.current,frameKey))return;
    if(!selected)return;
    lastCenteredDetectorCandidateRef.current=frameKey;
    const bounds=selected.footprint?polygonBounds(selected.footprint):undefined;
    if(bounds){
      const [[west,south],[east,north]]=bounds;
      const mobile=window.matchMedia(COMPACT_WORKSPACE_QUERY).matches;
      const padding=mobile?{left:24,right:24,top:40,bottom:Math.min(mapBottomInset+24,instance.getCanvas().clientHeight*.45)}:{left:48,right:Math.min(440,instance.getCanvas().clientWidth*.4),top:56,bottom:56};
      const camera=instance.cameraForBounds([[west,south],[east,north]],{padding,maxZoom:AREA_SELECTION_MAX_ZOOM});
      if(camera){instance.easeTo({...camera,duration:300});return;}
    }
    instance.easeTo({center:selected.location.coordinates,zoom:Math.max(instance.getZoom(),16),offset:[0,-mapBottomInset/2],duration:300});
  },[detectorCandidates,mapRevision,selectedDetectorCandidateId,active,mapBottomInset]);

  // What the shared map frames, focuses and marks, expressed as Rockdev's revisions.
  const frameRequests=useMemo<MapFrameRequest[]>(()=>{
    const requests:MapFrameRequest[]=[];
    if(accessOverlay&&accessFitRevision>0){
      const coordinates:[number,number][]=[...accessOverlay.parkings.map(value=>value.coordinate),...accessOverlay.lines.flatMap(value=>value.coordinates)];
      if(selectedFootprint?.footprint)coordinates.push(...selectedFootprint.footprint.coordinates.flat() as [number,number][]);
      if(coordinates.length)requests.push({key:`access:${accessFitRevision}`,coordinates,padding:{top:48,right:48,bottom:Math.max(48,mapBottomInset+24),left:48},maxZoom:18});
    }
    if(geometryFrame?.coordinates.length)requests.push({key:`geometry:${geometryFrame.key}`,coordinates:geometryFrame.coordinates,padding:40,maxZoom:18});
    return requests;
  },[accessOverlay,accessFitRevision,selectedFootprint,geometryFrame,mapBottomInset]);
  const focusRequests=useMemo<MapFocusRequest[]>(()=>[
    ...(candidateGroupExplore?[{key:`group:${candidateGroupExplore.revision}`,center:candidateGroupExplore.coordinate,zoom:candidateGroupExplore.zoom}]:[]),
    ...(discoveryLocate?[{key:`discovery:${discoveryLocate.revision}`,center:discoveryLocate.coordinate,minimumZoom:17}]:[]),
  ],[candidateGroupExplore?.revision,discoveryLocate?.revision]);
  const geographic=useMemo(()=>geographicSelection?{name:geographicSelection.name,location:geographicSelection.location,bounds:geographicSelection.bounds??null}:undefined,
    [geographicSelection,geographicLocateRevision]);
  const access=useMemo(()=>({
    parkings:(accessOverlay?.parkings??[]).map(p=>({id:p.parkingId,name:p.name,coordinate:p.coordinate})),
    lines:(accessOverlay?.lines??[]).map(line=>({id:line.lineId,routeIds:line.choices.map(choice=>`${choice.approachId}:${choice.pathId}`),coordinates:line.coordinates,connectorRanges:line.connectorRanges,preferred:line.preferred,name:[...new Set(line.choices.map(choice=>choice.name))].join(' / ')})),
  }),[accessOverlay]);
  const footprints=useMemo(()=>containerFootprints??(selectedFootprint?[{place:selectedFootprint,active:true,interactive:false}]:[]),[containerFootprints,selectedFootprint]);
  const label=markerPlacementEnabled?t("Place a draft marker on the map"):coordinatePicking?t("Choose coordinates for the new location"):terrainTool==="PROFILE"?t("Choose two points for a LiDAR elevation profile"):terrainTool==="ELEVATION"?t("Choose a point to sample LiDAR elevation"):t("RockDev locations map");

  return <div ref={surface} className="site-map-surface">
    <MapView style={style} identity={styleIdentity} features={EMPTY_FEATURES} featuresAt={featuresAt} hierarchyPlaces={hierarchyPlaces} hierarchyExpansion={hierarchyExpansion} hierarchyOptions={discovery.hierarchyOptions}
      selectedId={selectedPlaceId} active={active} bottomInset={mapBottomInset}
      {...(cameraRequest?{cameraRequest}:{})}
      onCameraRequest={()=>{
        if(!preserveCameraHandoffSelection(lastMapReveal.current,mapRevealRevision))lastMapReveal.current=mapRevealRevision;
        else lastCenteredDetectorCandidateRef.current=selectedDetectorCandidateId;
      }}
      onCameraReader={registerCameraReader}
      onViewport={(viewport,camera)=>{onCameraChange?.(camera);onViewportChange?.(viewport);}}
      onSelect={onSelect} onNodeSelect={onNodeSelect} selectionPeers={(clicked,other)=>!isHumanMapPlace(clicked as RockdevPlaceV4)||isHumanMapPlace(other as RockdevPlaceV4)}
      fanNode={fanNode} exploreNode={exploreNode} frameRequests={frameRequests} focusRequests={focusRequests}
      access={access} onAccessParking={parking=>{
        const instance=map.current;if(!instance)return true;
        if(mapHitsRef.current)hitDispatch.dispatch(instance,instance.project(parking.coordinate),()=>hitContext.current,collection=>{if(map.current===instance&&activeRef.current)mapHitsRef.current?.(collection);},
          [{key:'parking:'+parking.id,kind:'PARKING',id:parking.id,name:parking.name,objectType:'Parking',geometry:{type:'Point',coordinates:parking.coordinate},marker:true,activate:()=>latest.current.accessOverlay?.onParking(parking.id)}]);
        else latest.current.accessOverlay?.onParking(parking.id);
        return true;}}
      onAccessLine={(line,event)=>{if(mapHitsRef.current||latest.current.approachDraft)return;
        const record=latest.current.accessOverlay?.lines.find(p=>p.lineId===line.id);
        if(record){event.originalEvent.stopPropagation();latest.current.accessOverlay?.onPaths(record.choices);}}}
      footprints={footprints} containerColors={containerColors}
      highlightedGeometry={active?highlightedHit?.geometry:undefined} highlightedColor={highlightedHit?mapHitHighlightColor(highlightedHit,containerColors):undefined}
      draftMarker={draftMarker} onDraftMarkerChange={onDraftMarkerChange}
      geographicSelection={geographic}
      navigation={navigation} navigationMode={navigationMode} allowPitch={terrainEnabled||navigation?.phase==='NAVIGATING'} maxPitch={55} onNavigationPan={onNavigationPan}
      locationSource={locationSource}
      cursor={picking?'crosshair':undefined} hoverLayers={[...PLACE_HIT_LAYER_IDS,...SEARCH_AREA_HIT_LAYER_IDS,...DETECTOR_CANDIDATE_HIT_LAYER_IDS,...Object.values(DISCOVERY_CLUSTER_LAYERS)]}
      onMapPoint={onMapPoint} onUnhandledClick={onUnhandledClick}
      onContextPoint={point=>{if(point&&(latest.current.selectingScanCells||latest.current.terrainTool!=="NONE"||latest.current.coordinatePicking||latest.current.markerPlacementEnabled))return;latest.current.onMapContextMenu?.(point);}}
      onStyleReady={onStyleReady} attach={attach}
      onFrame={instance=>{if(loaded.current)activeTerrainSource.current=applyTerrainSource(latest.current.mapCatalog,instance,latest.current.terrainEnabled,latest.current.hillshadeEnabled);}}
      label={label} canvasClassName={siteMapContainerClassName(picking)}/>
  </div>;
}
