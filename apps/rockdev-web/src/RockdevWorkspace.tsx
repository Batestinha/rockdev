import {offlinePlaceDrafts} from "./offline-field-journal.js";
import {readOfflineGeology,inspectOfflineCartas,offlineGeologyOutline} from './offline-geology.js';
import { loadOfflineWorkspace } from "./offline-api.js";
import {PhotoUploadsProvider,PhotoPicker,usePhotoUploads} from './PhotoUploads.js';
import {SavedPhotoDrafts} from "./SavedPhotoDrafts.js";
import {manualPhotoKey,pendingPhotos} from './photo-upload-queue.js';
import {extractPhotoGps} from './photo-gps-client.js';
import {photoPositionSource} from './photo-gps.js';
import {useOsmLayers} from './OsmLayerControls.js';
import {PlaceDiscoverySource} from './PlaceDiscoverySource.js';
import {MapContextMenu,type MapContextPoint} from './MapContextMenu.js';
import {LnegSheetLegendDrawer} from './LnegSheetLegendDrawer.js';
import {LnegMapLegendDrawer} from './LnegMapLegendDrawer.js';
import {ScanningPlanPanel} from './ScanningPlanPanel.js';
import type {ScanningCellPreviewSchema,ScanningPlanStatus} from '@topomare/rockdev-contracts';
import type {z as ScanningZod} from 'zod';
import type {GeologyContextResponse,LnegContextResponse,LnegMapSummary,MapLayerInspection,PrioritySelectedCell,PriorityRulesStatus} from '@topomare/rockdev-contracts';
import {loadGeologyContext,loadGeologyOutline} from './geology-context-api.js';
import {usePrioritySelection} from './use-priority-selection.js';
import type {WorkspaceMapEditing} from "./workspace-map-editing.js";
import {WorkspacePanel} from './WorkspacePanel.js';
import {useMapLayers} from './useMapLayers.js';
import {RasterLayerPanel} from './RasterLayerPanel.js';
import {DgtAcquisitionPanel} from './DgtAcquisitionPanel.js';
import {NationalDetectorAdminPanel} from './NationalDetectorAdminPanel.js';
import type {DiscoveryCoverageMode} from '@topomare/rockdev-contracts';
import type {DiscoveryMapMarker} from "@topomare/rockdev-contracts";
import {characteristicFiltersRequireRemoteSubjects,matchesCharacteristicPath,RockdevPlaceV5Schema} from "@topomare/rockdev-contracts";
import {buildMapNodesV1,mapPlaceOverlapV1,type MapNodeV1} from '@topomare/rockdev-contracts';
import type {
  DiscoveryCandidate,
  DiscoveryScanCoverageProperties as DiscoveryCoverageProperties,
  DiscoveryStatus,
  RockdevCurrentMapCatalog,
  RockdevPlaceLifecycle,
  RockdevBootstrapV5,
  RockdevPlaceActionCapability,
  RockdevPlaceFeedResponse,
  RockdevPlaceKind,
  RockdevParentCandidatesResponse,
  RockdevPlaceV5,
  RockdevPlaceV4,
  GeographicSearchEntry,
  CharacteristicFilterQueryV2,
} from "@topomare/rockdev-contracts";
import {DiscoveryProgressPanel} from './DiscoveryProgressPanel.js';
import {DiscoveryScanControls} from './DiscoveryScanControls.js';
import {useDiscoveryProgress} from './useDiscoveryProgress.js';
import {NationalCoveragePanel} from "./NationalCoveragePanel.js";
import {
  Alert,
  Avatar,
  Checkbox,
  Button,
  Card,
  Collapse,
  Dropdown,
  Tabs,
  Form,
  Input,
  InputNumber,
  Modal,
  Popover,
  Segmented,
  Select,
  Skeleton,
  Space,
  Switch,
  Tag,
  Typography,
} from "antd";
import {
  ExternalLink,
  Crosshair,
  Info,
  ListTree,
  Map as MapIcon,
  MapPinPlus,
  Navigation,
  Play,
  Pencil,
  RefreshCw,
  Replace,
  Search,
  Square,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { subscribeToRockdevApplicationUpdates, updateRockdevApplication } from "./application-update.js";
import { ServerContractError } from "./server-contract.js";
import { MapAttribution } from "./MapAttribution.js";
import { MapLayerControl, type TerrainTool } from "./MapLayerControl.js";
import {
  loadMapCatalog,
  mapAreaCoversPoint,
} from "./map-catalog-api.js";
import {
  type MapNavigationOverlay,
  type TerrainMeasurement,
  type TrailSegmentFacts,
} from "./PlaceMap.js";
import { RockdevPromotionPanel } from "./RockdevPromotionPanel.js";
import { RockdevMediaPanel } from "./RockdevMediaPanel.js";
import { RockdevAccessPanel } from "./RockdevAccessPanel.js";
import {CollaborativePlaceName} from "./CollaborativePlaceName.js";
import {CharacteristicTags} from "./TopoProblemDetails.js";
import { RockdevFieldProjectionPanel } from "./RockdevFieldProjectionPanel.js";
import { RockdevPlaceCommandsPanel } from "./RockdevPlaceCommandsPanel.js";
import { BoulderPositionEditor } from "./BoulderPositionEditor.js";
import { ContainerGeometryEditor, type ContainerGeometryIntent } from "./ContainerGeometryEditor.js";
import { PlaceSearchResults, geographicResultContext } from "./PlaceSearchResults.js";
import { visibleOfflinePlaces } from "./hierarchy-model.js";
import {PlaceInventory} from "./PlaceInventory.js";
import {CharacteristicFilterControl} from "./CharacteristicFilterControl.js";
import {UnifiedSearchResults} from "./UnifiedSearchResults.js";
import {workspaceDisplayCatalog,workspaceOfflineSourceIds} from './workspace-map-layers.js';
import {readWorkspaceLocation,writeWorkspaceLocation,type BrowseArchive,type BrowseMode,type BrowseSort,type MainView} from './workspace-location.js';
import { useRockdevOffline } from "./RockdevOfflineContext.js";
import {offlineBoulderDraftPlaces} from "./offline-boulder-drafts.js";
import type { RockdevMapViewport } from "./RockdevOfflinePanel.js";
import { RockdevOfflinePanel } from "./RockdevOfflinePanel.js";
import {TerrainProfileView} from './TerrainProfileView.js';
import { TrailRoutingClient } from "./trail-routing-client.js";
import {
  distanceFromPolylineMetres,
  type TrailRouteResult,
} from "./trail-navigation.js";
import { DetectorReviewPanel } from "./DetectorReviewPanel.js";
import { loadDetectorCandidate, loadDetectorCandidates, loadDetectorStatus } from "./detector-review-api.js";
import {
  createPointProposal,
  createBoulder,
  deletePlace,
  loadParentCandidates,
  loadMapNodeViewport,
  loadPlaceTreeChildren,
  renamePlace,
  transitionPlace,
  loadRockdevBootstrap,
  loadPlaceDetail,
} from "./place-api.js";
import { WorkspaceMap } from "./WorkspaceMap.js";
import {collaborationActivityLabel,currentCollaborators,subscribePlaceCollaboration} from "./place-collaboration-stream.js";
import {loadActorLabels} from "./actor-labels-api.js";
import { google3DConfiguration, type MapViewMode } from "./map-view-policy.js";
import { MapLegend } from "./MapLegend.js";
import {GroupingDistances} from './GroupingDistances.js';
import {filterMapCandidates,filterMapPlaces,mapVectorKinds,mapVectorStages,type MapVectorKind,type MapVectorStage} from "./map-vector-filter.js";
import { candidateGroupPresentation, candidatePresentation, candidateStatusPresentation, lifecyclePresentation } from "./presentation-registry.js";
import {
  isValidDraftMarkerCoordinate,
  mapViewportNeedsUpdate,
} from "./site-map-policy.js";

const states: RockdevPlaceLifecycle[] = [
  "POTENTIAL_UNVISITED",
  "BUSTED",
  "DEVELOPMENT_STARTED",
  "DEVELOPMENT_ADVANCED",
];

const statePresentation: Record<RockdevPlaceLifecycle, { label: string; color: string }> = Object.fromEntries(
  Object.entries(lifecyclePresentation)
    .map(([key, value]) => [key, { label: value.label, color: value.color }]),
) as Record<RockdevPlaceLifecycle, { label: string; color: string }>;

type WorkspaceView = "MAP" | "HIERARCHY";
type TaskWorkspace="places"|"discovery"|"administration";
const scanCoverageStorageKey='rockdev-scan-coverage-visible-v1';
// Rollout gate: keep the new device area and field controls hidden until the
// signed permit, v9 sync, and disconnected live journeys are complete.
const offlineFieldEnabled=import.meta.env.VITE_ROCKDEV_OFFLINE_FIELD_ENABLED==='true';
const EMPTY_OFFLINE_PLACES:RockdevPlaceV5[]=[];

function savedScanCoverageVisibility():boolean|undefined {
  try{const value=localStorage.getItem(scanCoverageStorageKey);return value==='true'?true:value==='false'?false:undefined;}
  catch{return undefined;}
}
function initialLocation(){const location=readWorkspaceLocation(new URL(window.location.href));return {
  ...location,workspace:location.panel==='offline'?'places':(location.panel??'places') as TaskWorkspace};}
type CanvasMapTool = "BROWSE" | "PLACE_MARKER" | "ELEVATION" | "PROFILE" | "NAVIGATING" | "INSPECT" | "SCAN_CELLS";

interface CreateFields {
  featureKind?:"BOULDER"|"LOW_CLIFF";
  kind: RockdevPlaceKind;
  name: string;
  parentPlaceId?: string;
  notes?: string;
  unlocated?: boolean;
  longitude: number;
  latitude: number;
}

interface TransitionFields {
  state: RockdevPlaceLifecycle;
}

function terrainMeasurementText(measurement: TerrainMeasurement): string {
  const completeness = measurement.status === "COMPLETE" ? "complete"
    : measurement.status === "PARTIAL" ? "partial" : "unavailable";
  const source = measurement.sourceId
    ? ` · ${measurement.sourceTitle??measurement.sourceId}${measurement.nativeResolutionMetres
      ? ` (${measurement.nativeResolutionMetres} m native resolution)` : ""}`
    : "";
  const datum=measurement.verticalDatum?` · ${measurement.verticalDatum}`:"";
  const label=measurement.surfaceModel?"Approximate surface height (includes vegetation and buildings)":"Terrain elevation";
  if (measurement.kind === "ELEVATION") {
    const location = `${measurement.coordinate[1].toFixed(6)}, ${measurement.coordinate[0].toFixed(6)}`;
    return measurement.elevationMetres === undefined
      ? `Terrain elevation unavailable at ${location}${source}.`
      : `${label} · ${measurement.elevationMetres.toFixed(1)} m${datum} · ${location}${source} · ${measurement.samplingResolutionMetres?.toFixed(2)??'unknown'} m sampled · ${completeness}`;
  }
  const measured = measurement.samples.flatMap((sample) =>
    sample.elevationMetres === undefined ? [] : [sample.elevationMetres]);
  const distance = measurement.samples.at(-1)?.distanceMetres ?? 0;
  return measured.length === 0
    ? `Terrain profile · ${distance.toFixed(0)} m · elevation unavailable${source}.`
    : `${measurement.surfaceModel?"Approximate surface profile":"Terrain profile"} · ${distance.toFixed(0)} m · ${Math.min(...measured).toFixed(1)}–${Math.max(...measured).toFixed(1)} m${datum}${source} · ${completeness}.`;
}

function coordinateDistanceMetres(left: [number, number], right: [number, number]): number {
  const radians = (value: number) => value * Math.PI / 180;
  const latitude = radians((left[1] + right[1]) / 2);
  return Math.hypot(
    radians(right[0] - left[0]) * Math.cos(latitude),
    radians(right[1] - left[1]),
  ) * 6_371_008.8;
}

interface RockdevWorkspaceProps {
  active?: boolean;
  drawpileClientOrigin?: string;
  drawpileConfigurationError?: string;
  catalogReviewUrlTemplate?: string;
  catalogReviewConfigurationError?: string;
  onBootstrap?: (bootstrap: RockdevBootstrapV5 | undefined) => void;
}
export function RockdevWorkspace(props: RockdevWorkspaceProps) {
  return <PhotoUploadsProvider><RockdevWorkspaceBody {...props}/></PhotoUploadsProvider>;
}
function RockdevWorkspaceBody({active=true,drawpileClientOrigin,drawpileConfigurationError,catalogReviewUrlTemplate,catalogReviewConfigurationError,onBootstrap}:RockdevWorkspaceProps) {
  const [workspace,setWorkspace]=useState<TaskWorkspace>(()=>initialLocation().workspace);
  const [offlinePanelOpen,setOfflinePanelOpen]=useState(()=>offlineFieldEnabled&&initialLocation().panel==='offline');
  const [mainView,setMainView]=useState<MainView>(()=>initialLocation().view);
  const [placeTab,setPlaceTab]=useState(()=>initialLocation().tab);
  const [legendOpen,setLegendOpen]=useState(false);
  const [query, setQuery] = useState("");
  const [inventoryKind,setInventoryKind]=useState<RockdevPlaceKind|'LOW_CLIFF'|'CLIFF_TO_APRON'|'PHOTO'|'PROBLEM'|'CANDIDATE'>();
  const [inventoryLifecycle,setInventoryLifecycle]=useState<RockdevPlaceLifecycle|'UNREVIEWED'|'ARCHIVED'>();
  const [includeArchived,setIncludeArchived]=useState(()=>['ARCHIVED','ALL'].includes(initialLocation().browseArchive??''));
  const [browseMode,setBrowseMode]=useState<BrowseMode>(()=>initialLocation().browseMode??'tree');
  const [browseSort,setBrowseSort]=useState<BrowseSort>(()=>initialLocation().browseSort??'path');
  const [browseArchive,setBrowseArchive]=useState<BrowseArchive>(()=>initialLocation().browseArchive??'ACTIVE');
  const [browseBoulder,setBrowseBoulder]=useState<string|undefined>(()=>initialLocation().boulder);
  const [characteristicFilters,setCharacteristicFilters]=useState<CharacteristicFilterQueryV2>([]);
  const unavailableOfflineFilter=characteristicFiltersRequireRemoteSubjects(characteristicFilters)||browseArchive!=='ACTIVE';
  const [selectedPlaceRecord,setSelectedPlaceRecord]=useState<RockdevPlaceV5>();
  const [placeCollaborators,setPlaceCollaborators]=useState<{actor_user_id:string;field_key:string}[]>([]);
  const [collaboratorLabels,setCollaboratorLabels]=useState<Map<string,string>>(new Map());
  const [placeActivity,setPlaceActivity]=useState<string[]>([]);
  const [collaborationUnavailable,setCollaborationUnavailable]=useState<string>();
  const [selectedPlaceLoading,setSelectedPlaceLoading]=useState(false);
  const [selectedPlaceError,setSelectedPlaceError]=useState<string>();
  const [positionTarget,setPositionTarget]=useState<Extract<RockdevPlaceV5,{kind:"BOULDER"}>>();
  const [positionOpen,setPositionOpen]=useState(false);
  const [positionMap,setPositionMap]=useState<WorkspaceMapEditing>();
  const [geometryMap,setGeometryMap]=useState<WorkspaceMapEditing>();
  const [geometryIntent,setGeometryIntent]=useState<ContainerGeometryIntent>();
  const [geometryOpen,setGeometryOpen]=useState(false);
  function showGeometryDraft(){setOfflinePanelOpen(false);setMainView('map');setPositionOpen(false);setCreateOpen(false);setGeometryOpen(true);}
  function showPositionDraft(){setOfflinePanelOpen(false);setMainView('map');setGeometryOpen(false);setCreateOpen(false);setPositionOpen(true);}
  const [view, setView] = useState<WorkspaceView>("MAP");
  const [detailsOpen, setDetailsOpen] = useState(!!initialLocation().place);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [bootstrapError, setBootstrapError] = useState<string>();
  const [bootstrapContractMismatch, setBootstrapContractMismatch] = useState(false);
  const [catalogContractMismatch, setCatalogContractMismatch] = useState(false);
  const [applicationUpdateAvailable, setApplicationUpdateAvailable] = useState(false);
  const [applicationUpdating, setApplicationUpdating] = useState(false);
  const [applicationUpdateError, setApplicationUpdateError] = useState<string>();
  useEffect(() => subscribeToRockdevApplicationUpdates(() => setApplicationUpdateAvailable(true)), []);
  const applyApplicationUpdate = async () => {
    setApplicationUpdating(true);
    setApplicationUpdateError(undefined);
    try { await updateRockdevApplication(); }
    catch (caught) {
      setApplicationUpdateError(caught instanceof Error ? caught.message : "The update could not be loaded. Try again when connected.");
    } finally { setApplicationUpdating(false); }
  };
  const [reloadVersion, setReloadVersion] = useState(0);
  const refreshPlaces = useCallback(() => setReloadVersion(current => current + 1), []);
  const [createOpen, setCreateOpen] = useState(false);
  const [createMutationId, setCreateMutationId] = useState<string>();
  const photoProposalInput=useRef<HTMLInputElement>(null),photoImportGeneration=useRef(0);
  const replaceProposalPhoto=useRef(false),proposalPhotoAttachment=useRef<{key:string;id:string}|undefined>(undefined);
  const [photoGps,setPhotoGps]=useState<[number,number]>(),[pendingPhotoGps,setPendingPhotoGps]=useState<[number,number]>();
  const [photoImportNotice,setPhotoImportNotice]=useState<string>(),[photoImportBusy,setPhotoImportBusy]=useState(false);
  const manualPhotosKey=manualPhotoKey(createMutationId??'new');
  const {queue:photoUploads,draft:manualPhotos}=usePhotoUploads(manualPhotosKey);
  const [createdInline,setCreatedInline]=useState<RockdevPlaceV4>();
  const [queuedInline,setQueuedInline]=useState<{batchId:string;name:string;featureId:string}>();
  const [createParentContextId, setCreateParentContextId] = useState<string>();
  const [parentCandidates, setParentCandidates] = useState<RockdevParentCandidatesResponse>();
  const [parentCandidatesLoading, setParentCandidatesLoading] = useState(false);
  const [parentCandidatesError, setParentCandidatesError] = useState<string>();
  const [transitionPlaceRecord, setTransitionPlaceRecord] = useState<RockdevPlaceV4>();
  const [transitionMutationId, setTransitionMutationId] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const creating = useRef(false);
  const [createForm] = Form.useForm<CreateFields>();
  const [transitionForm] = Form.useForm<TransitionFields>();
  const [viewport, setViewport] = useState<RockdevMapViewport>();
  const [placeFeed, setPlaceFeed] = useState<RockdevPlaceFeedResponse>();
  const [placeFeedError, setPlaceFeedError] = useState<string>();
  const [selectedPlaceId, setSelectedPlaceId] = useState<string|undefined>(()=>initialLocation().place);
  const [selectedMapNode,setSelectedMapNode]=useState<MapNodeV1>();
  const [exploreNode,setExploreNode]=useState<{node:MapNodeV1;revision:number}>();
  const [overlapChooserOpen,setOverlapChooserOpen]=useState(false);
  const [footprintFocusRevision,setFootprintFocusRevision]=useState(0);
  const [selectedChildren,setSelectedChildren]=useState<{parentId:string;places:RockdevPlaceV4[]}>();
  const [renamePlaceRecord, setRenamePlaceRecord] = useState<RockdevPlaceV4>();
  const [transitionCapability, setTransitionCapability] = useState<RockdevPlaceActionCapability>();
  const [actionStatus, setActionStatus] = useState<string>();
  const [deletePlaceRecord, setDeletePlaceRecord] = useState<RockdevPlaceV4>();
  const [deleteMutationId, setDeleteMutationId] = useState<string>();
  const [placeCorrectionBusy, setPlaceCorrectionBusy] = useState(false);
  const [mapCatalog, setMapCatalog] = useState<RockdevCurrentMapCatalog>();
  const [mapCatalogError, setMapCatalogError] = useState<string>();
  const [panelOpen,setPanelOpen]=useState(true);
  const mapWorkspace=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const element=mapWorkspace.current;if(!element)return;
    let frame=0;
    const measure=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>element.style.setProperty('--workspace-map-top',`${Math.max(0,Math.round(element.getBoundingClientRect().top+window.scrollY))}px`));};
    const observer=new ResizeObserver(measure);observer.observe(element.parentElement!);measure();
    window.addEventListener('resize',measure);return()=>{cancelAnimationFrame(frame);observer.disconnect();window.removeEventListener('resize',measure);};
  },[]);
  // Alerts and workspace controls can move the map without resizing its parent.
  useLayoutEffect(()=>{
    const element=mapWorkspace.current;
    if(element)element.style.setProperty('--workspace-map-top',`${Math.max(0,Math.round(element.getBoundingClientRect().top+window.scrollY))}px`);
  });
  const [placesVisible,setPlacesVisible]=useState(true);
  const [mapContext,setMapContext]=useState<MapContextPoint>();
  const [legendSheetCode,setLegendSheetCode]=useState<string>();
  const [legendMap,setLegendMap]=useState<LnegMapSummary>();
  const [contextGeology,setContextGeology]=useState<MapLayerInspection>(),[contextGeologyError,setContextGeologyError]=useState<string>();
  const [contextGeologyLoading,setContextGeologyLoading]=useState(false);
  const [pointGeology,setPointGeology]=useState<LnegContextResponse['samples'][number]|GeologyContextResponse['samples'][number]>(),[pointGeologyError,setPointGeologyError]=useState<string>();
  const [pointGeologyLoading,setPointGeologyLoading]=useState(false);
  const [geologyOutline,setGeologyOutline]=useState<Awaited<ReturnType<typeof loadGeologyOutline>>>();
  const outlineRequest=useRef(0);
  const closeMapContext=useCallback(()=>setMapContext(undefined),[]);
  const osm=useOsmLayers();
  // Keep transparent OSM overlays independent from imagery.
  const displayMapCatalog=useMemo(()=>mapCatalog?workspaceDisplayCatalog(mapCatalog):undefined,[mapCatalog]);
  const osmTrails=useMemo(()=>mapCatalog?.sources.filter(s=>s.role==='TRAIL_OVERLAY').map(s=>s.sourceId)??[],[mapCatalog]);
  const osmPoisAvailable=mapCatalog?.sources.some(s=>s.kind==='VECTOR_PMTILES'&&s.vectorSchema==='PROTOMAPS')??false;
  const [viewMode, setViewMode] = useState<MapViewMode>("DGT_2D");
  const [googleLabelsEnabled, setGoogleLabelsEnabled] = useState(true);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [googleError, setGoogleError] = useState<string>();
  const [googleAttempt, setGoogleAttempt] = useState(0);
  const googleConfiguration = useMemo(() => google3DConfiguration(import.meta.env), []);
  const [geographicSelection, setGeographicSelection] = useState<GeographicSearchEntry>();
  const [geographicLocateRevision, setGeographicLocateRevision] = useState(0);
  const [terrainTool, setTerrainTool] = useState<TerrainTool>("NONE");
  const [localTerrainEnabled,setLocalTerrainEnabled]=useState(false);
  const [localHillshadeEnabled,setLocalHillshadeEnabled]=useState(false);
  const [localSlopeEnabled,setLocalSlopeEnabled]=useState(false);
  const [localContoursEnabled,setLocalContoursEnabled]=useState(false);
  const [terrainMeasurement, setTerrainMeasurement] = useState<TerrainMeasurement>();
  const [canvasTool, setCanvasTool] = useState<CanvasMapTool>("BROWSE");


  const [draftMarker, setDraftMarker] = useState<[number, number]>();
  const [navigationStart, setNavigationStart] = useState<[number, number]>();
  const [navigationDestination, setNavigationDestination] = useState<[number, number]>();
  const [navigationPosition, setNavigationPosition] = useState<[number, number]>();
  const [navigationAccuracy, setNavigationAccuracy] = useState<number>();
  const [navigationRoute, setNavigationRoute] = useState<TrailRouteResult>();
  const [navigationStatus, setNavigationStatus] = useState<string>();
  const [trailFacts, setTrailFacts] = useState<TrailSegmentFacts>();
  const [portablePackRevision, setPortablePackRevision] = useState<string>();
  const [routingReady, setRoutingReady] = useState(false);
  const routingClient = useRef<TrailRoutingClient | undefined>(undefined);
  const geolocationWatch = useRef<number | undefined>(undefined);
  const offRouteFixes = useRef<{ count: number; startedAt: number }>({ count: 0, startedAt: 0 });
  const navigationRouteRef = useRef<TrailRouteResult | undefined>(undefined);
  const navigationDestinationRef = useRef<[number, number] | undefined>(undefined);
  const [detectorStatus, setDetectorStatus] = useState<DiscoveryStatus>();
  const [detectorCandidates, setDetectorCandidates] = useState<DiscoveryMapMarker[]>([]);
  // Layer visibility is a user choice, independent of the optional global summary.
  const [detectorEnabled, setDetectorEnabled] = useState(false);
  const [detectorMinimumScore, setDetectorMinimumScore] = useState(0);
  const [visibleVectorKinds,setVisibleVectorKinds]=useState<MapVectorKind[]>(()=>[...mapVectorKinds]);
  const [visibleVectorStages,setVisibleVectorStages]=useState<MapVectorStage[]>(()=>[...mapVectorStages]);
  const [detectorExcluded, setDetectorExcluded] = useState(false);
  const [discoveryLocate, setDiscoveryLocate] = useState<{coordinate:[number,number];revision:number}>();
  const searchLocateRequest=useRef(0);
  const [mapRevealRevision,setMapRevealRevision]=useState(0);
  const [selectedDetectorCandidateId,setSelectedDetectorCandidateId]=useState<string|undefined>(()=>initialLocation().candidate);
  const [detectorDetailsError,setDetectorDetailsError]=useState<string>();
  const [detectorLoading,setDetectorLoading]=useState(false);
  const [detectorTruncated,setDetectorTruncated]=useState(false);
  const [imageryRefresh,setImageryRefresh]=useState(0);
  const refreshImagery=useCallback(()=>setImageryRefresh(n=>n+1),[]);
  const [selectedDetectorCandidate, setSelectedDetectorCandidate] = useState<DiscoveryCandidate>();
  const [detectorDetailsOpen, setDetectorDetailsOpen] = useState(!!initialLocation().candidate);
  const [detectorError, setDetectorError] = useState<string>();
  const [detectorStatusError, setDetectorStatusError] = useState<string>();
  const [detectorReloadVersion, setDetectorReloadVersion] = useState(0);
  const offline = useRockdevOffline();
  const storedOfflineWorkspace=offline.snapshot?.workspace;
  const currentOfflineWorkspace=storedOfflineWorkspace?.schemaVersion===8||storedOfflineWorkspace?.schemaVersion===9||
    (storedOfflineWorkspace?.schemaVersion===11||storedOfflineWorkspace?.schemaVersion===12)
    ? storedOfflineWorkspace:undefined;
  const offlineDrafts=useMemo(()=>offlinePlaceDrafts(offline.queue,offline.actorId),[offline.queue,offline.actorId]);
  const offlineBoulderDrafts=useMemo(()=>offlineBoulderDraftPlaces(offline.queue,offline.actorId),
    [offline.queue,offline.actorId]);
  const offlineBoulderDraftIds=useMemo(()=>new Set(offlineBoulderDrafts.map(place=>place.placeId)),
    [offlineBoulderDrafts]);
  const offlinePlaces=useMemo(()=>currentOfflineWorkspace?[
    ...currentOfflineWorkspace.placeHierarchy.places.map(place=>
      offlineDrafts.apply(RockdevPlaceV5Schema.parse({...place,characteristics:"characteristics" in place?place.characteristics:[]}))),
    ...offlineBoulderDrafts,
  ]:EMPTY_OFFLINE_PLACES,[currentOfflineWorkspace,offlineDrafts,offlineBoulderDrafts]);
  const [scanCoveragePreference,setScanCoverageVisible]=useState(savedScanCoverageVisibility);
  // Workspace defaults apply only until the user chooses. Navigation, selection
  // tools and incoming progress must never overwrite that choice.
  const scanCoverageVisible=scanCoveragePreference??(workspace==='discovery');
  useEffect(()=>{if(scanCoveragePreference===undefined)return;
    try{localStorage.setItem(scanCoverageStorageKey,String(scanCoveragePreference));}catch{/* Keep the in-memory choice if storage is unavailable. */}
  },[scanCoveragePreference]);
  const [coverageMode,setCoverageMode]=useState<DiscoveryCoverageMode>('LIDAR');
  const [coverageOpacity,setCoverageOpacity]=useState(1);
  const discoveryProgress=useDiscoveryProgress(offline.online,active&&workspace==='discovery',viewport,scanCoverageVisible,active&&mainView==='map');
  const [rasterSource,setRasterSource]=useState<string>();
  const [rasterTileError,setRasterTileError]=useState<string>();
  const raster=useMapLayers(offline.online,viewport,rasterSource,mapCatalog);
  const geologyRevision=raster.layers.find(layer=>layer.id==='lneg-rock-types')?.revision;
  useEffect(()=>{if(!mapContext)return;
    setContextGeology(undefined);setContextGeologyError(undefined);setContextGeologyLoading(false);
    if(offline.online)return;
    const controller=new AbortController();setContextGeologyLoading(true);
    void Promise.resolve(inspectOfflineCartas([mapContext.coordinate]))
      .then(result=>{if(!controller.signal.aborted)setContextGeology(result);})
      .catch(error=>{if(!controller.signal.aborted)setContextGeologyError(error instanceof Error?error.message:'Geological context unavailable');})
      .finally(()=>{if(!controller.signal.aborted)setContextGeologyLoading(false);});return()=>controller.abort();
  },[mapContext,offline.online]);
  useEffect(()=>{if(!mapContext)return;
    setPointGeology(undefined);setPointGeologyError(undefined);setPointGeologyLoading(false);
    const controller=new AbortController();setPointGeologyLoading(true);
    void (async()=>offline.online?loadGeologyContext([mapContext.coordinate],controller.signal,undefined,geologyRevision):readOfflineGeology([mapContext.coordinate]))()
      .then(result=>{if(!controller.signal.aborted)setPointGeology(result.samples[0]);})
      .catch(error=>{if(!controller.signal.aborted)setPointGeologyError(error instanceof Error?error.message:'Mapped unit unavailable');})
      .finally(()=>{if(!controller.signal.aborted)setPointGeologyLoading(false);});return()=>controller.abort();
  },[mapContext,offline.online,geologyRevision]);
  const selectingScanCells=canvasTool==='SCAN_CELLS';
  const setSelectingScanCells=(enabled:boolean)=>{if(enabled)setMainView('map');setCanvasTool(enabled?'SCAN_CELLS':'BROWSE');setTerrainTool('NONE');setViewMode('DGT_2D');};
  useEffect(()=>{setTerrainTool(canvasTool==='ELEVATION'||canvasTool==='PROFILE'?canvasTool:'NONE');
    if(canvasTool!=='INSPECT')raster.setInspectLayer(undefined);},[canvasTool]);
  useEffect(()=>{if(createOpen||positionOpen||geometryOpen){setCanvasTool('BROWSE');setTerrainTool('NONE');setLegendOpen(false);}},[createOpen,positionOpen,geometryOpen]);
  useEffect(()=>{const pop=()=>{const next=initialLocation();setOfflinePanelOpen(offlineFieldEnabled&&next.panel==='offline');setWorkspace(next.workspace);setMainView(next.view);setPlaceTab(next.tab);
    setCreateOpen(false);setGeometryOpen(false);setPositionOpen(false);setCanvasTool('BROWSE');
    setBrowseMode(next.browseMode??'tree');setBrowseSort(next.browseSort??'path');setBrowseArchive(next.browseArchive??'ACTIVE');
    setBrowseBoulder(next.boulder);setIncludeArchived(['ARCHIVED','ALL'].includes(next.browseArchive??''));
    setSelectedPlaceId(next.place);setDetailsOpen(!!next.place);setSelectedDetectorCandidateId(next.candidate);setDetectorDetailsOpen(!!next.candidate);setLegendOpen(false);};
    window.addEventListener('popstate',pop);return()=>window.removeEventListener('popstate',pop);},[]);
  useEffect(()=>{const url=new URL(window.location.href),before=url.search;
    const next=writeWorkspaceLocation(url,{view:mainView,panel:offlinePanelOpen?'offline':workspace==='places'?null:workspace,tab:placeTab,
      place:selectedPlaceId,candidate:selectedDetectorCandidateId,browseMode,browseSort,browseArchive,
      ...(browseBoulder?{boulder:browseBoulder}:{})});
    if(next.search!==before)window.history.pushState(null,'',next);
  },[mainView,workspace,offlinePanelOpen,placeTab,selectedPlaceId,selectedDetectorCandidateId,browseMode,browseSort,browseArchive,browseBoulder]);
  const prioritySelection=usePrioritySelection(offline.online);
  const [priorityMapIntent,setPriorityMapIntent]=useState<'AREA'|'POINT'|'SCANNING_ORIGIN'>();
  const [priorityDrawnArea,setPriorityDrawnArea]=useState<PrioritySelectedCell['geometry']>();
  const [priorityAreaDraft,setPriorityAreaDraft]=useState<PrioritySelectedCell['geometry']>();
  const [priorityReference,setPriorityReference]=useState<[number,number]>();
  const [priorityRulePreview,setPriorityRulePreview]=useState<PriorityRulesStatus['examples']>([]);
  const [scanningCells,setScanningCells]=useState<ScanningZod.infer<typeof ScanningCellPreviewSchema>['cells']>([]);
  const [scanningOrigin,setScanningOrigin]=useState<[number,number]>();
  const [scanningStatus,setScanningStatus]=useState<ScanningPlanStatus>();
  const selectedScanCells=prioritySelection.cells;
  const [selectedScanArea,setSelectedScanArea]=useState<DiscoveryCoverageProperties>();
  const [scanDetailsOpen,setScanDetailsOpen]=useState(false);
  const resultsRevision=useRef<string|undefined>(undefined);
  useEffect(()=>{
    const next=discoveryProgress.progress?.resultsRevision;
    if(next&&resultsRevision.current&&resultsRevision.current!==next)setDetectorReloadVersion(n=>n+1);
    if(next)resultsRevision.current=next;
  },[discoveryProgress.progress?.resultsRevision]);
  const locateScanArea=(coordinate:[number,number])=>{setMainView('map');setDiscoveryLocate(current=>({coordinate,revision:(current?.revision??0)+1}));};
  useEffect(()=>{if(createOpen||geometryOpen||positionOpen||detailsOpen||detectorDetailsOpen||scanDetailsOpen)setPanelOpen(true);},
    [createOpen,geometryOpen,positionOpen,detailsOpen,detectorDetailsOpen,scanDetailsOpen]);
  const [bootstrap, setBootstrap] = useState<RockdevBootstrapV5>();
  const createKind = Form.useWatch("kind", createForm);
  const createLongitude = Form.useWatch("longitude", createForm);
  const createLatitude = Form.useWatch("latitude", createForm);
  const createUnlocated = Form.useWatch("unlocated", createForm);
  const isUnlocatedCreation=createKind==="BOULDER"&&createUnlocated===true&&offline.online&&createParentContextId!==undefined;
  const createParentPlaceId = Form.useWatch("parentPlaceId", createForm);

  navigationRouteRef.current = navigationRoute;
  navigationDestinationRef.current = navigationDestination;

  useEffect(() => {
    if (!createOpen || createKind === undefined || createLongitude === undefined ||
        createLatitude === undefined || !Number.isFinite(createLongitude) ||
        !Number.isFinite(createLatitude)) {
      setParentCandidates(undefined);
      setParentCandidatesError(undefined);
      setParentCandidatesLoading(false);
      return;
    }
    const location: [number, number] = [createLongitude, createLatitude];
    if (createKind === "REGION") {
      setParentCandidates({
        schemaVersion: 2,
        contract: "topomare.rockdev.parent-candidates.v2",
        childKind: "REGION",
        location: { type: "Point", coordinates: location },
        candidates: [],
      });
      setParentCandidatesError(undefined);
      setParentCandidatesLoading(false);
      createForm.setFieldValue("parentPlaceId", undefined);
      return;
    }

    const applyCandidates = (response: RockdevParentCandidatesResponse) => {
      setParentCandidates(response);
      setParentCandidatesError(undefined);
      setParentCandidatesLoading(false);
      const currentParentId = createForm.getFieldValue("parentPlaceId") as string | undefined;
      if (currentParentId && !response.candidates.some((candidate) =>
        candidate.placeId === currentParentId)) {
        createForm.setFieldValue("parentPlaceId", undefined);
      }
    };

    if (!offline.online) {
      setParentCandidates(undefined);
      setParentCandidatesError(undefined);
      setParentCandidatesLoading(false);
      return;
    }

    const controller = new AbortController();
    setParentCandidatesLoading(true);
    const timer = window.setTimeout(() => {
      void loadParentCandidates({
        kind: createKind,
        longitude: createLongitude,
        latitude: createLatitude,
        ...(createParentContextId ? { selectedParentPlaceId: createParentContextId } : {}),
      }, controller.signal).then(applyCandidates).catch((caught) => {
        if (!controller.signal.aborted) {
          setParentCandidates(undefined);
          setParentCandidatesLoading(false);
          setParentCandidatesError(caught instanceof Error
            ? caught.message : "Could not load valid parent places");
        }
      });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [createForm, createKind, createLatitude, createLongitude, createOpen,
    createParentContextId, offline.online, offline.snapshot]);

  const editorMap=geometryOpen?geometryMap:positionOpen?positionMap:undefined;
  const mapEditing = createOpen || geometryOpen || positionOpen || canvasTool !== "BROWSE";
  const googleUnavailableReason = googleConfiguration.unavailableReason ??
    (!offline.online ? "Google 3D needs an online connection." : mapEditing ? "Finish the current map tool to use 3D." : undefined);
  const effectiveViewMode = googleUnavailableReason ? "DGT_2D" : viewMode;
  useEffect(() => { if (googleUnavailableReason) setViewMode("DGT_2D"); }, [googleUnavailableReason]);

  const updateViewport = useCallback((next: RockdevMapViewport) => {
    setViewport((current) => mapViewportNeedsUpdate(current, next) ? next : current);
  }, []);

  useEffect(() => {
    if (!offline.online) {
      const workspace = currentOfflineWorkspace;
      const available=offlinePlaces;
      const byId=new Map(available.map(place=>[place.placeId,place]));
      setPlaceFeed(workspace !== undefined ? {
        schemaVersion: 5,
        contract: "topomare.rockdev.places.v5",
        places: visibleOfflinePlaces(offlinePlaces,includeArchived)
          .filter(place=>{
            if(unavailableOfflineFilter)return false;
            if(inventoryKind&&place.kind!==inventoryKind&&
              !(place.kind==="BOULDER"&&"featureKind" in place&&place.featureKind===inventoryKind))return false;
            if(inventoryLifecycle&&place.lifecycle!==inventoryLifecycle)return false;
            if(query.trim()&&!place.name.normalize("NFKC").toLowerCase().includes(query.trim().normalize("NFKC").toLowerCase()))return false;
            const path:RockdevPlaceV5[]=[];let current:RockdevPlaceV5|undefined=byId.get(place.placeId);
            while(current&&path.length<33){path.push(current);current=current.parentPlaceId?byId.get(current.parentPlaceId):undefined;}
            return matchesCharacteristicPath({places:path.map(item=>item.characteristics),problems:[],approaches:[]},characteristicFilters);
          }).map(place=>
          RockdevPlaceV5Schema.parse({...place,
            characteristics:"characteristics" in place?place.characteristics as RockdevPlaceV5["characteristics"]:[],
          })),
        truncated: false,
      } : undefined);
      setPlaceFeedError(undefined);
      setLoading(false);
      return;
    }
    if (!active || view !== "MAP") { setLoading(false); return; }
    if (!viewport || viewport.east - viewport.west > 10 || viewport.north - viewport.south > 10) {
      setPlaceFeed(undefined);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      const request=loadMapNodeViewport({...viewport!,includeArchived,archive:browseArchive,q:query,
        ...(inventoryKind?{kind:inventoryKind}:{}),...(inventoryLifecycle?{stage:inventoryLifecycle}:{}),limit:5_000,
        characteristicFilters},controller.signal);
      void request
        .then((feed) => { if(!controller.signal.aborted){setPlaceFeed({schemaVersion:5,contract:'topomare.rockdev.places.v5',
          places:feed.places,truncated:feed.truncated});setPlaceFeedError(undefined);} })
        .catch((caught: Error & { status?: number }) => {
          if (controller.signal.aborted) return;
          setPlaceFeedError(caught.message);
          if ([401,403].includes(caught.status ?? 0)) setPlaceFeed(undefined);
        }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  },[active,offline.online,offline.snapshot,offlinePlaces,reloadVersion,viewport,view,includeArchived,browseArchive,
    query,inventoryKind,inventoryLifecycle,characteristicFilters,unavailableOfflineFilter]);

  useEffect(() => {
    if (!offline.online && offline.snapshot) {
      setMapCatalog(offline.snapshot.workspace.mapCatalog ?? undefined);
      setMapCatalogError(undefined);
      return;
    }
    const controller = new AbortController();
    void loadMapCatalog(controller.signal)
      .then((catalog) => {
        if (controller.signal.aborted) return;
        setMapCatalog(catalog);
        setMapCatalogError(undefined);
        setCatalogContractMismatch(false);
      })
      .catch((caught) => {
        if (controller.signal.aborted) return;
        if (caught instanceof ServerContractError) {
          setMapCatalog(undefined);
          setMapCatalogError(caught.message);
          setCatalogContractMismatch(true);
        } else if (offline.snapshot) {
          setMapCatalog(offline.snapshot.workspace.mapCatalog ?? undefined);
          setMapCatalogError("Network unavailable; using the encrypted offline map catalog.");
        } else {
          setMapCatalogError(caught instanceof Error ? caught.message : "Could not load map catalog");
        }
      });
    return () => controller.abort();
  }, [offline.online, offline.snapshot
    ? offline.snapshot.workspace.mapCatalog?.catalogVersion : undefined,reloadVersion]);

  useEffect(() => {
    if (!mapCatalog) return;
    if (!mapCatalog.trailRoutingGraph) {
      setRoutingReady(false);
      routingClient.current?.close();
      routingClient.current = undefined;
      return;
    }
    const client = new TrailRoutingClient();
    routingClient.current?.close();
    routingClient.current = client;
    setRoutingReady(false);
    void client.load(mapCatalog.trailRoutingGraph)
      .then((loaded) => {
        if (routingClient.current !== client) return;
        setRoutingReady(true);
        setNavigationStatus(
          loaded.partitioned ? "National trail routing ready · nearby data loads when you choose a route" :
            `Offline trail graph ready · ${loaded.nodes.toLocaleString()} nodes · ${loaded.edges.toLocaleString()} directed edges`,
        );
      })
      .catch((caught) => {
        if (routingClient.current !== client) return;
        setRoutingReady(false);
        setNavigationStatus(caught instanceof Error ? caught.message : "Trail graph could not be loaded");
      });
    return () => {
      if (routingClient.current === client) routingClient.current = undefined;
      client.close();
    };
  }, [mapCatalog]);

  useEffect(() => {
    if (!offline.online || (workspace!=='discovery'&&!detectorEnabled&&!legendOpen)) {
      setDetectorStatus(undefined);
      if(!offline.online)setDetectorCandidates([]);
      setDetectorStatusError(undefined);
      return;
    }
    const controller = new AbortController();
    void loadDetectorStatus(controller.signal).then((status) => {
      if (controller.signal.aborted) return;
      setDetectorStatus(status);
      setDetectorStatusError(undefined);
    }).catch(() => {
      if (!controller.signal.aborted) {
        setDetectorStatus(undefined);
        setDetectorStatusError("The discovery summary is unavailable. You can still show candidates on the map.");
      }
    });
    return () => controller.abort();
  }, [detectorReloadVersion, offline.online, reloadVersion, workspace, detectorEnabled, legendOpen]);

  useEffect(()=>{
    setSelectedDetectorCandidate(current=>current?.candidateId===selectedDetectorCandidateId?current:undefined);setDetectorDetailsError(undefined);
    if(!selectedDetectorCandidateId||!offline.online)return;
    const controller=new AbortController();
    void loadDetectorCandidate(selectedDetectorCandidateId,controller.signal).then(candidate=>{
      if(!controller.signal.aborted)setSelectedDetectorCandidate(candidate);
    }).catch(error=>{if(!controller.signal.aborted)setDetectorDetailsError(error instanceof Error?error.message:'Candidate details unavailable');});
    return()=>controller.abort();
  },[selectedDetectorCandidateId,offline.online,detectorReloadVersion]);

  useEffect(() => {
    if (!active || view !== "MAP" || !offline.online || !detectorEnabled || !viewport) {
      setDetectorLoading(false);
      return;
    }
    const candidateKinds=visibleVectorKinds.filter((kind):kind is DiscoveryMapMarker["candidateKind"]=>
      kind==="BOULDER"||kind==="LOW_CLIFF"||kind==="CLIFF_TO_APRON");
    if(candidateKinds.length===0||visibleVectorStages.length===0) {
      setDetectorCandidates([]);setDetectorLoading(false);setDetectorTruncated(false);setDetectorError(undefined);
      return;
    }
    if (viewport.east - viewport.west > 5 || viewport.north - viewport.south > 5) {
      setDetectorCandidates([]);
      setDetectorLoading(false);setDetectorTruncated(false);
      setDetectorError("Zoom into a bounded area to load discovery candidates.");
      return;
    }
    const controller = new AbortController();
    setDetectorLoading(true);setDetectorTruncated(false);setDetectorError(undefined);
    const timer = window.setTimeout(() => {
      void loadDetectorCandidates({
        west: viewport.west,
        south: viewport.south,
        east: viewport.east,
        north: viewport.north,

        minimumScore: detectorMinimumScore,
        ...(candidateKinds.length===1 ? {kind:candidateKinds[0]} : {}),
        ...(visibleVectorStages.length===1 ? {status:visibleVectorStages[0]} : {}),
        includeExcluded:detectorExcluded,
      }, controller.signal, (page)=>{
        if(!controller.signal.aborted){setDetectorCandidates(page.candidates);setDetectorTruncated(page.truncated);}
      }).then(() => {
        if(!controller.signal.aborted)setDetectorError(undefined);
      }).catch((caught) => {
        if (!controller.signal.aborted) {
          setDetectorError(caught instanceof Error ? caught.message : "Could not load more candidates. Loaded markers remain available.");
        }
      }).finally(()=>{if(!controller.signal.aborted)setDetectorLoading(false);});
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    active, view,
    visibleVectorKinds, visibleVectorStages, detectorExcluded,
    detectorEnabled,
    detectorMinimumScore,
    detectorReloadVersion,
    reloadVersion,
    offline.online,
    viewport,
  ]);

  const selectedPlace=selectedPlaceRecord?.placeId===selectedPlaceId?selectedPlaceRecord:undefined;
  const selectedFootprint=selectedPlace&&selectedPlace.kind!=="BOULDER"&&detailsOpen&&mainView==='map'
    ?selectedPlace:undefined;
  useEffect(()=>{
    setSelectedChildren(undefined);
    if(!selectedFootprint)return;
    if(!offline.online){setSelectedChildren({parentId:selectedFootprint.placeId,
      places:offlinePlaces.filter(place=>place.parentPlaceId===selectedFootprint.placeId)});return;}
    const controller=new AbortController();
    void loadPlaceTreeChildren(selectedFootprint.placeId,includeArchived,controller.signal).then(children=>{
      if(!controller.signal.aborted)setSelectedChildren({parentId:selectedFootprint.placeId,places:children});
    }).catch(()=>{if(!controller.signal.aborted)setSelectedChildren(undefined);});
    return()=>controller.abort();
  },[selectedFootprint?.placeId,selectedFootprint?.geometryRevision,mainView,detailsOpen,offline.online,
    offlinePlaces,includeArchived,reloadVersion]);
  useEffect(()=>{
    if(!selectedPlaceId){setSelectedPlaceRecord(undefined);setSelectedPlaceError(undefined);setSelectedPlaceLoading(false);return;}
    setSelectedPlaceRecord(current=>current?.placeId===selectedPlaceId?current:undefined);setSelectedPlaceError(undefined);
    if(offlineBoulderDraftIds.has(selectedPlaceId)){
      setSelectedPlaceRecord(offlineBoulderDrafts.find(place=>place.placeId===selectedPlaceId));
      setSelectedPlaceLoading(false);return;
    }
    if(!offline.online){setSelectedPlaceRecord(offlinePlaces.find(place=>place.placeId===selectedPlaceId));setSelectedPlaceLoading(false);return;}
    const controller=new AbortController();setSelectedPlaceLoading(true);
    void loadPlaceDetail(selectedPlaceId,controller.signal).then(detail=>{if(!controller.signal.aborted)setSelectedPlaceRecord(detail.place);})
      .catch(error=>{if(!controller.signal.aborted){setSelectedPlaceError(error instanceof Error?error.message:"Selected place is unavailable");
        if([401,403,404].includes((error as {status?:number}).status??0))setSelectedPlaceRecord(undefined);}})
      .finally(()=>{if(!controller.signal.aborted)setSelectedPlaceLoading(false);});
    return()=>controller.abort();
  },[selectedPlaceId,offline.online,offline.snapshot,reloadVersion,offlineBoulderDrafts,offlineBoulderDraftIds,offlinePlaces]);
  useEffect(()=>{
    if(!selectedPlaceId||!offline.online)return;
    setPlaceCollaborators([]);setPlaceActivity([]);setCollaborationUnavailable(undefined);
    return subscribePlaceCollaboration(selectedPlaceId,{
      onSnapshot:snapshot=>{setPlaceCollaborators(currentCollaborators(snapshot));
        setPlaceActivity(snapshot.activity.map(collaborationActivityLabel));
        setCollaborationUnavailable(undefined);},
      onChange:change=>{
        if(["COMMIT","STRUCTURAL","TOPO_STATUS"].includes(change.event_kind))
          setPlaceActivity(current=>[collaborationActivityLabel(change),...current].slice(0,10));
        if(change.event_kind==="COMMIT"||change.event_kind==="TOPO_STATUS"||
          change.event_kind==="STRUCTURAL")refreshPlaces();
      },
      onRefresh:refreshPlaces,
      onUnavailable:setCollaborationUnavailable,
    });
  },[selectedPlaceId,offline.online,refreshPlaces]);
  useEffect(()=>{
    const ids=[...new Set(placeCollaborators.map(item=>item.actor_user_id))];
    if(!ids.length){setCollaboratorLabels(new Map());return;}
    const controller=new AbortController();
    void loadActorLabels(ids,controller.signal).then(labels=>{
      if(!controller.signal.aborted)setCollaboratorLabels(labels);
    }).catch(()=>undefined);
    return()=>controller.abort();
  },[placeCollaborators]);
  const selectedMapItemId = selectedPlaceId;
  const selectedNodePlaceIds=useMemo(()=>selectedMapNode?.children.map(child=>child.placeId)??[],[selectedMapNode]);
  const selectMapPlace = useCallback((placeId: string) => {
    setOfflinePanelOpen(false);
    setSelectedMapNode(undefined);setOverlapChooserOpen(false);
    setPanelOpen(true);
    setLegendOpen(false);
    setGeographicSelection(undefined);
    setSelectedPlaceId(placeId);
    setSelectedDetectorCandidate(undefined);setSelectedDetectorCandidateId(undefined);
    setDetectorDetailsOpen(false);
    setDetailsOpen(true);
  }, [mainView]);
  const selectMapNode=useCallback((node:MapNodeV1)=>{
    if(node.kind==='PLACE'){selectMapPlace(node.placeId);return;}
    setOfflinePanelOpen(false);setSelectedMapNode(node);setSelectedPlaceId(undefined);setDetailsOpen(false);setPanelOpen(true);
    setLegendOpen(false);setOverlapChooserOpen(node.key.startsWith('overlap:'));
  },[selectMapPlace]);
  const showBrowsePlaceOnMap=useCallback((placeId:string)=>{
    const request=++searchLocateRequest.current;
    selectMapPlace(placeId);setMainView('map');setView('MAP');
    const known=offlinePlaces.find(place=>place.placeId===placeId)||placeFeed?.places.find(place=>place.placeId===placeId);
    const locate=(place:RockdevPlaceV4)=>{
      if(request!==searchLocateRequest.current)return;
      const point=place.kind==='BOULDER'?place.location:place.labelPoint;
      if(!point){setActionStatus('This place has no map position yet.');return;}
      setDiscoveryLocate(current=>({coordinate:point.coordinates as [number,number],revision:(current?.revision??0)+1}));
    };
    if(known){locate(known);return;}
    if(offline.online)void loadPlaceDetail(placeId).then(result=>locate(result.place)).catch(error=>{
      if(request===searchLocateRequest.current)setActionStatus(error instanceof Error?error.message:'Could not locate this place');
    });
  },[offlinePlaces,placeFeed?.places,offline.online,selectMapPlace]);
  const nearbyDraftPlace = draftMarker ? placeFeed?.places.flatMap((place) => {
    const coordinate = place.kind === "BOULDER" ? place.location?.coordinates : place.labelPoint.coordinates;
    return coordinate ? [{ place, distance: coordinateDistanceMetres(coordinate, draftMarker) }] : [];
  }).filter(({ distance }) => distance <= 250).sort((a, b) => a.distance - b.distance)[0] : undefined;
  const hasSearch=!!query.trim()||!!inventoryLifecycle||!!inventoryKind||characteristicFilters.length>0;
  const useRecordSearch=characteristicFilters.length>0||['LOW_CLIFF','CLIFF_TO_APRON','PHOTO','PROBLEM','CANDIDATE'].includes(inventoryKind??'')||
    inventoryLifecycle==='UNREVIEWED'||inventoryLifecycle==='ARCHIVED';
  const connectedDrafts=offlineBoulderDrafts.filter(place=>place.kind==="BOULDER"&&place.location&&
    (!viewport||place.location.coordinates[0]>=viewport.west&&place.location.coordinates[0]<=viewport.east&&
      place.location.coordinates[1]>=viewport.south&&place.location.coordinates[1]<=viewport.north)&&
    (!inventoryKind||inventoryKind==="BOULDER"||inventoryKind===place.featureKind)&&
    (!inventoryLifecycle||inventoryLifecycle===place.lifecycle)&&!characteristicFilters.length&&
    (!query||place.name.normalize("NFKC").toLowerCase().includes(query.normalize("NFKC").toLowerCase())));
  const filteredPlaces=offline.online?[...(placeFeed?.places??[]),...connectedDrafts]:placeFeed?.places.filter(place=>
    (!inventoryLifecycle||place.lifecycle===inventoryLifecycle)&&
    (!inventoryKind||place.kind===inventoryKind||(place.kind==='BOULDER'&&place.featureKind===inventoryKind))&&
    (!query||place.name.normalize('NFKC').toLowerCase().includes(query.normalize('NFKC').toLowerCase())))??[];
  const mapPlaces=selectedPlace?[...filteredPlaces.filter(place=>place.placeId!==selectedPlace.placeId),selectedPlace]:filteredPlaces;
  const visibleMapPlaces=filterMapPlaces(mapPlaces,visibleVectorKinds,visibleVectorStages);
  const mapHierarchyPlaces=placesVisible?[...new Map([...visibleMapPlaces,
    ...(selectedFootprint?[selectedFootprint,...(selectedChildren?.parentId===selectedFootprint.placeId?
      selectedChildren.places:[])]:[])].map(place=>[place.placeId,place])).values()]:[];
  const visibleDetectorCandidates=characteristicFilters.length?[]:
    filterMapCandidates(detectorCandidates,visibleVectorKinds,visibleVectorStages).filter(candidate=>
      (!inventoryKind||inventoryKind==='CANDIDATE'||candidate.candidateKind===inventoryKind)&&
      (!inventoryLifecycle||candidate.status===inventoryLifecycle)&&
      (!query||({BOULDER:'Potential boulder',LOW_CLIFF:'Potential short cliff',CLIFF_TO_APRON:'Potential rockfall area'}
        [candidate.candidateKind]).toLowerCase().includes(query.normalize('NFKC').toLowerCase())));
  const creatableKinds:RockdevPlaceKind[] = (["BOULDER", "SEARCH_AREA"] as RockdevPlaceKind[]).filter((kind) =>
    offline.online ? (kind === "BOULDER" ? bootstrap?.capabilities.canAddBoulder : bootstrap?.capabilities.canCreate) === true:
      kind==="BOULDER"&&offline.canCapture("rockdev.boulder.add"));
  const canCreate = creatableKinds.length > 0;

  useEffect(() => {
    if (!offline.online) { setBootstrap(undefined); setBootstrapError(undefined); onBootstrap?.(undefined); return; }
    const controller = new AbortController();
    void loadRockdevBootstrap(controller.signal).then(result => {
      if (!controller.signal.aborted) {
        setBootstrap(result); onBootstrap?.(result); setBootstrapContractMismatch(false); setBootstrapError(undefined);
      }
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setBootstrap(undefined); onBootstrap?.(undefined);
        setBootstrapContractMismatch(error instanceof ServerContractError);
        setBootstrapError(error instanceof Error ? error.message : "Could not load workspace capabilities");
      }
    });
    return () => controller.abort();
  }, [offline.online, onBootstrap,reloadVersion]);

  const visibleRasters=effectiveViewMode==='DGT_2D'?raster.layers.filter(layer=>raster.states.some(s=>s.id===layer.id&&s.visible&&s.opacity>0)&&
    layer.availability==='READY'&&(offline.online||layer.delivery==='IMMUTABLE')&&(!viewport||viewport.zoom>=layer.minimumZoom)):[];
  const osmAttribution=(osm.layers.trails&&osmTrails.length||osm.layers.pois&&osmPoisAvailable)?[{text:"© OpenStreetMap contributors",url:"https://www.openstreetmap.org/copyright"}]:[];
  const mapAttributions=Array.from(new Map([...osmAttribution,...visibleRasters.flatMap(layer=>layer.provider?
    [{text:layer.provider.attribution,url:layer.provider.url}]:layer.sources.map(source=>({text:source.attribution,url:'https://www.dgterritorio.gov.pt/'})))]
    .map(credit=>[credit.text,credit])).values());
  const stateOptions = useMemo(
    () => states.map((value) => ({ value, label: statePresentation[value].label })),
    [],
  );

  const updateDraftMarker = useCallback((coordinate: [number, number]) => {
    if (!isValidDraftMarkerCoordinate(coordinate)) {
      setError("Marker coordinates must be inside the world map.");
      return;
    }
    setError(undefined);
    setDraftMarker(coordinate);
    setLegendOpen(true);
    setCanvasTool("BROWSE");
  }, []);

  const calculateNavigationRoute = useCallback(async (
    start: [number, number],
    destination: [number, number],
  ) => {
    const client = routingClient.current;
    if (!client || !routingReady) throw new Error("The offline trail graph is not ready");
    setNavigationStatus("Calculating an offline walking path…");
    const route = await client.route({ start, destination });
    setNavigationRoute(route);
    setNavigationStart(start);
    setNavigationDestination(destination);
    setCanvasTool("NAVIGATING");
    const total = route.trailDistanceMetres + route.offTrailDistanceMetres;
    setNavigationStatus(
      `${(total / 1_000).toFixed(2)} km · about ${Math.max(1, Math.round(total / 1.1 / 60))} min` +
      (route.warnings.length > 0 ? ` · ${route.warnings.join(" ")}` : ""),
    );
  }, [routingReady]);

  const stopNavigation = useCallback((reason?: string) => {
    if (geolocationWatch.current !== undefined) {
      navigator.geolocation.clearWatch(geolocationWatch.current);
      geolocationWatch.current = undefined;
    }
    setNavigationRoute(undefined);
    setNavigationDestination(undefined);
    setNavigationPosition(undefined);
    setNavigationAccuracy(undefined);
    setCanvasTool("BROWSE");
    offRouteFixes.current = { count: 0, startedAt: 0 };
    setNavigationStatus(reason);
  }, []);

  const beginNavigation = useCallback((destination: [number, number]) => {
    setMainView('map');
    if (!routingReady) {
      setNavigationStatus("The offline trail graph is not ready.");
      return;
    }
    setNavigationDestination(destination);
    if (navigationStart) {
      void calculateNavigationRoute(navigationStart, destination).catch((caught) => {
        setNavigationStatus(caught instanceof Error ? caught.message : "Could not calculate navigation");
      });
      return;
    }
    if (!("geolocation" in navigator)) {
      setNavigationStatus("This browser does not provide geolocation; set a start marker manually.");
      return;
    }
    if (geolocationWatch.current !== undefined) navigator.geolocation.clearWatch(geolocationWatch.current);
    setNavigationStatus("Waiting for a GPS fix with 30 m accuracy…");
    geolocationWatch.current = navigator.geolocation.watchPosition((position) => {
      const coordinate: [number, number] = [position.coords.longitude, position.coords.latitude];
      setNavigationPosition(coordinate);
      setNavigationAccuracy(position.coords.accuracy);
      const activeDestination = navigationDestinationRef.current ?? destination;
      if (coordinateDistanceMetres(coordinate, activeDestination) <= 20 && position.coords.accuracy <= 25) {
        stopNavigation("Destination reached.");
        return;
      }
      const activeRoute = navigationRouteRef.current;
      if (!activeRoute && position.coords.accuracy <= 30) {
        void calculateNavigationRoute(coordinate, activeDestination).catch((caught) => {
          setNavigationStatus(caught instanceof Error ? caught.message : "Could not calculate navigation");
        });
        return;
      }
      if (activeRoute && position.coords.accuracy <= 25 &&
          distanceFromPolylineMetres(coordinate, activeRoute.coordinates) > 40) {
        const now = Date.now();
        if (offRouteFixes.current.count === 0) offRouteFixes.current.startedAt = now;
        offRouteFixes.current.count += 1;
        if (offRouteFixes.current.count >= 3 && now - offRouteFixes.current.startedAt >= 15_000) {
          offRouteFixes.current = { count: 0, startedAt: 0 };
          void calculateNavigationRoute(coordinate, activeDestination).catch((caught) => {
            setNavigationStatus(caught instanceof Error ? caught.message : "Could not recalculate navigation");
          });
        }
      } else offRouteFixes.current = { count: 0, startedAt: 0 };
    }, (geolocationError) => {
      setNavigationStatus(`GPS unavailable: ${geolocationError.message}. Set a start marker manually.`);
    }, { enableHighAccuracy: true, maximumAge: 2_000, timeout: 20_000 });
  }, [calculateNavigationRoute, navigationStart, routingReady, stopNavigation]);

  useEffect(() => {
    const visibility = () => {
      if (document.hidden && geolocationWatch.current !== undefined) {
        stopNavigation("Navigation stopped because Rockdev left the foreground.");
      }
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      if (geolocationWatch.current !== undefined) navigator.geolocation.clearWatch(geolocationWatch.current);
    };
  }, [stopNavigation]);

  const navigationOverlay = useMemo<MapNavigationOverlay | undefined>(() =>
    navigationRoute && navigationDestination ? {
      route: navigationRoute.coordinates,
      destination: navigationDestination,
      ...(navigationPosition ? { currentPosition: navigationPosition } : {}),
      ...(navigationAccuracy !== undefined ? { accuracyMetres: navigationAccuracy } : {}),
    } : undefined,
  [navigationAccuracy, navigationDestination, navigationPosition, navigationRoute]);

  const queuedReceipt=offline.queue.find(entry=>entry.batch.batchId===queuedInline?.batchId)?.receipt;
  const queuedReceiptStage=queuedReceipt&&"stage" in queuedReceipt?queuedReceipt.stage:undefined;
  const [syncedPlaceError, setSyncedPlaceError] = useState<string>();
  const [syncedPlaceRetry, setSyncedPlaceRetry] = useState(0);
  useEffect(() => {
    if (!queuedInline || !["APPLIED","COMMITTED"].includes(queuedReceiptStage??"") || !offline.online) return;
    let cancelled = false;
    setSyncedPlaceError(undefined);
    void (async()=>{
      const placeId=queuedReceipt&&"schemaVersion" in queuedReceipt&&queuedReceipt.schemaVersion===9?
        queuedReceipt.results.find(result=>result.localPlaceId===queuedInline.featureId&&result.status==="APPLIED")?.recordId:
        (await loadOfflineWorkspace()).projectedPlaces.find(item=>item.sourceFeatureId===queuedInline.featureId)?.placeId;
      if(!placeId)throw new Error("The sync has finished, but the boulder is not available yet. Try again shortly.");
      const { place } = await loadPlaceDetail(placeId);
      if (cancelled) return;
      photoUploads.bind(manualPhotosKey, place.placeId);
      setCreatedInline(place); setQueuedInline(undefined); refreshPlaces();
    })().catch(caught => { if (!cancelled) setSyncedPlaceError(caught instanceof Error ? caught.message : "Could not open the synced boulder."); });
    return () => { cancelled = true; };
  }, [queuedInline, queuedReceiptStage, offline.online, syncedPlaceRetry, photoUploads, manualPhotosKey, refreshPlaces]);

  const submitCreate = async () => {
    if (!createMutationId || creating.current || createdInline || queuedInline || photoImportBusy) return;
    creating.current = true;
    setSubmitting(true);
    setError(undefined);
    try {
      const values = await createForm.validateFields();
      if (values.kind!=='BOULDER'&&pendingPhotos(manualPhotos).length) throw new Error("Remove the selected photos before creating a different kind of place.");
      if (!creatableKinds.includes(values.kind)) throw new Error("This place kind is not available with your current access");
      const location = {
        type: "Point" as const,
        coordinates: [values.longitude, values.latitude] as [number, number],
      };
      const selectedParent = values.kind === "REGION" ? undefined
        : parentCandidates?.candidates.find((candidate) =>
          candidate.placeId === values.parentPlaceId);
      if (values.parentPlaceId && !selectedParent) {
        throw new Error("Choose a valid active parent before creating this place");
      }
      const common = {
        mutationId: createMutationId,
        name: values.name,
        location,
      };
      if(!offline.online){
        if(values.kind!=="BOULDER")throw new Error("Only geotagged Boulder drafts can be saved offline");
        if(values.parentPlaceId)throw new Error("Clear the group selection before saving this offline Boulder");
        const localPlaceId=crypto.randomUUID();
        const selected=await photoUploads.offlinePhotosV9(manualPhotosKey,{referenceKind:"LOCAL_PLACE",localPlaceId},[createMutationId]);
        const batch=await offline.queueOperations([{kind:"BOULDER_CREATE",
          operationId:createMutationId,localPlaceId,
          observedAt:new Date().toISOString(),name:values.name,
          ...(values.notes?.trim()?{notes:values.notes.trim()}:{}),
          featureKind:values.featureKind??"BOULDER",location,positionSource:photoPositionSource(photoGps,values.longitude,values.latitude)},...selected.operations],selected.objects);
        photoUploads.queued(manualPhotosKey,batch.batchId);
        setQueuedInline({batchId:batch.batchId,name:values.name,
          featureId:batch.schemaVersion===9&&batch.operations[0]?.kind==="BOULDER_CREATE"?
            batch.operations[0].localPlaceId:""});
        setDraftMarker(undefined);setCanvasTool("BROWSE");createForm.resetFields();
        setActionStatus("Geotagged Boulder saved in your offline queue. Its original coordinates will sync on reconnect.");
        return;
      }
      const result = offline.online
        ? (values.kind === "REGION" || values.kind === "SEARCH_AREA")
          ? await createPointProposal({ ...common, kind: values.kind })
          : values.kind === "BOULDER"
            ? isUnlocatedCreation ? await createBoulder({mutationId:createMutationId,name:values.name,
              parentPlaceId:selectedParent?.placeId??null,expectedParentAggregateRevision:selectedParent?.aggregateRevision??null,featureKind:values.featureKind??"BOULDER",
              ...(values.notes?.trim()?{notes:values.notes.trim()}:{}),
            }) : await createPointProposal({
              ...common,
              kind: "BOULDER",
              featureKind:values.featureKind??"BOULDER",
              parentPlaceId: selectedParent?.placeId ?? null,
              expectedParentAggregateRevision: selectedParent?.aggregateRevision ?? null,
              ...(values.notes?.trim() ? { notes: values.notes.trim() } : {}),
              positionSource: photoPositionSource(photoGps,values.longitude,values.latitude),
            })
            : await createPointProposal({
              ...common,
              kind: values.kind,
              parentPlaceId: selectedParent?.placeId ?? null,
              expectedParentAggregateRevision: selectedParent?.aggregateRevision ?? null,
            })
        : undefined;
      const createdPlace = result?.place;
      const keepPhotoWorkspace=values.kind==='BOULDER';
      if(createdPlace?.kind==='BOULDER'){
        photoUploads.bind(manualPhotosKey,createdPlace.placeId);
        setCreatedInline(createdPlace);
        if(bootstrap?.capabilities.canAddPhoto)void photoUploads.upload(manualPhotosKey);
      }
      setCreateOpen(keepPhotoWorkspace);
      if(!keepPhotoWorkspace)setCreateMutationId(undefined);
      setCreateParentContextId(undefined);
      setParentCandidates(undefined);
      setDraftMarker(undefined);
      setCanvasTool("BROWSE");
      createForm.resetFields();
      setQuery("");
      setInventoryLifecycle(undefined);
      setSelectedPlaceId(createdPlace?.placeId);
      setSelectedPlaceRecord(createdPlace);
      setDetailsOpen(createdPlace !== undefined && !keepPhotoWorkspace);
      if (createdPlace) {
        setPlaceFeed((current) => current ? {
          ...current,
          places: [createdPlace, ...current.places.filter(
            (place) => place.placeId !== createdPlace.placeId,
          )],
        } : current);
      }
      if (offline.online) {
        setReloadVersion((current) => current + 1);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create location");
    } finally {
      creating.current = false;
      setSubmitting(false);
    }
  };

  const submitTransition = async () => {
    const place = transitionPlaceRecord;
    if (!place || !transitionMutationId) return;
    let values: TransitionFields;
    try { values = await transitionForm.validateFields(); } catch { return; }
    if (values.state === place.lifecycle) {
      setError("Choose a different place stage");
      return;
    }
    setSubmitting(true);
    setError(undefined);
    try {
      if (offline.online) {
        if (!transitionCapability || transitionCapability.transport === "BLOCKED") throw new Error("This transition is unavailable");
        const result = await transitionPlace(place.placeId, {
          mutationId: transitionMutationId, expectedAggregateRevision: place.aggregateRevision,
          expectedGeometryRevision: place.geometryRevision, lifecycle: values.state,
          ...(transitionCapability.transport === "MERGIN_COMMAND"
            ? { expectedSourceProjectVersion: transitionCapability.expectedSourceProjectVersion } : {}),
        });
        setActionStatus("command" in result ? `Mergin command ${result.command.commandId}: ${result.command.status}` : "Place stage updated");
        setReloadVersion((current) => current + 1);
      } else {
        await offline.queueOperations([{kind:"PLACE_TRANSITION",operationId:transitionMutationId,
          observedAt:new Date().toISOString(),placeId:place.placeId,
          expectedAggregateRevision:place.aggregateRevision,expectedGeometryRevision:place.geometryRevision,
          lifecycle:values.state}]);
        setActionStatus("Place stage saved on this device");
      }
      setTransitionPlaceRecord(undefined);
      setTransitionMutationId(undefined);
      transitionForm.resetFields();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not transition place");
    } finally { setSubmitting(false); }
  };

  const openTransition = async (place: RockdevPlaceV4) => {
    if (place.kind !== "BOULDER" && place.kind !== "SEARCH_AREA") return;
    try {
      const detail = offline.online ? await loadPlaceDetail(place.placeId) : undefined;
      setTransitionPlaceRecord(detail?.place ?? place);
      setTransitionCapability(detail?.capabilities.lifecycle);
      setTransitionMutationId(crypto.randomUUID());
      transitionForm.resetFields();
    } catch (error) { setError(error instanceof Error ? error.message : "Could not load this place"); }
  };

  const openCreate = (kind: RockdevPlaceKind = "REGION", parent?: RockdevPlaceV4, pickedCoordinate?:[number,number]) => {
    setOfflinePanelOpen(false);
    setMainView('map');
    setGeometryOpen(false);setPositionOpen(false);setLegendOpen(false);setPanelOpen(true);
    if(pickedCoordinate)setDraftMarker(pickedCoordinate);
    if(createdInline||queuedInline){setCreatedInline(undefined);setQueuedInline(undefined);setCreateMutationId(undefined);}
    if(createMutationId&&!createdInline&&!queuedInline){if(pickedCoordinate){setPhotoGps(undefined);createForm.setFieldsValue({longitude:Number(pickedCoordinate[0].toFixed(6)),latitude:Number(pickedCoordinate[1].toFixed(6)),unlocated:false});}setCreateOpen(true);return createMutationId;}
    const allowedKind = creatableKinds.includes(kind) ? kind : creatableKinds[0];
    if (!allowedKind) return;
    const mutationId=crypto.randomUUID();setCreateMutationId(mutationId);
    photoImportGeneration.current++;proposalPhotoAttachment.current=undefined;setPhotoGps(undefined);setPendingPhotoGps(undefined);setPhotoImportNotice(undefined);setPhotoImportBusy(false);

    setCreateParentContextId(offline.online?parent?.placeId:undefined);
    setParentCandidates(undefined);
    setParentCandidatesError(undefined);
    const parentCoordinate = parent
      ? parent.kind === "BOULDER" ? parent.location?.coordinates : parent.labelPoint.coordinates
      : undefined;
    const coordinate = pickedCoordinate ?? draftMarker ?? parentCoordinate;
    createForm.resetFields();
    createForm.setFieldsValue({
      kind: allowedKind,
      featureKind:"BOULDER",
      ...(parent&&offline.online ? { parentPlaceId: parent.placeId } : {}),
      ...(coordinate ? {
        longitude: Number(coordinate[0].toFixed(6)),
        latitude: Number(coordinate[1].toFixed(6)),
      } : {}),
    });
    setView("MAP");
    setCreateOpen(true);
    return mutationId;
  };

  const applyPhotoGps=(coordinate:[number,number])=>{
    createForm.setFieldsValue({longitude:Number(coordinate[0].toFixed(6)),latitude:Number(coordinate[1].toFixed(6)),unlocated:false});
    setPhotoGps(coordinate);setPendingPhotoGps(undefined);setDraftMarker(coordinate);setViewMode('DGT_2D');
    setDiscoveryLocate(current=>({coordinate,revision:(current?.revision??0)+1}));
    setPhotoImportNotice('Photo GPS records the camera location. Check or correct the position before creating the place.');
  };
  const importPhotoProposal=async(file:File,replace=false)=>{
    if(!creatableKinds.includes('BOULDER')||!(offline.online?bootstrap?.capabilities.canAddPhoto:offline.canCapture('rockdev.photo.add')))return;
    if(!['image/jpeg','image/png','image/webp'].includes(file.type)||!file.size||file.size>(offline.online?64:32)*1024**2){
      setError(`Choose a JPEG, PNG, or WebP photo no larger than ${offline.online?64:32} MiB.`);return;
    }
    if(createMutationId&&!createdInline&&!queuedInline&&createForm.getFieldValue('kind')!=='BOULDER'){
      setError('Finish or discard your current place draft before proposing a Boulder from a photo.');setCreateOpen(true);return;
    }
    const hadCoordinates=!!createMutationId&&!createdInline&&!queuedInline&&
      Number.isFinite(createForm.getFieldValue('longitude'))&&Number.isFinite(createForm.getFieldValue('latitude'));
    const mutationId=openCreate('BOULDER');if(!mutationId)return;
    try{
      const key=manualPhotoKey(mutationId),prior=proposalPhotoAttachment.current;
      photoUploads.add(key,[file]);
      const attached=photoUploads.get(key).photos.find(photo=>photo.file?.name===file.name&&photo.file.size===file.size&&photo.file.lastModified===file.lastModified);
      if(!attached)throw Error('Could not attach the selected photo');
      if(replace&&prior?.key===key&&prior.id!==attached.id){photoUploads.remove(key,prior.id);setPhotoGps(undefined);}
      proposalPhotoAttachment.current={key,id:attached.id};
    }
    catch(error){setError(error instanceof Error?error.message:'Could not attach the photo to this draft.');return;}
    const generation=++photoImportGeneration.current;setPhotoImportBusy(true);setPendingPhotoGps(undefined);setError(undefined);
    try{
      const coordinate=await extractPhotoGps(file);if(generation!==photoImportGeneration.current)return;
      if(coordinate){if(hadCoordinates){setPendingPhotoGps(coordinate);setPhotoImportNotice('This photo has GPS coordinates. Keep the draft position or explicitly replace it below.');}
        else applyPhotoGps(coordinate);}
      else setPhotoImportNotice('This photo has no embedded GPS. Enter coordinates or pick a point on the map; the photo remains attached to this draft.');
    }catch(error){if(generation===photoImportGeneration.current)setPhotoImportNotice(`${error instanceof Error?error.message:'Photo GPS could not be read'}. Enter coordinates or pick a point on the map; the photo remains attached.`);}
    finally{if(generation===photoImportGeneration.current)setPhotoImportBusy(false);}
  };

  const openRenamePlace = async (place: RockdevPlaceV4) => {
    try {
      const detail = offline.online ? await loadPlaceDetail(place.placeId) : undefined;
      setRenamePlaceRecord(detail?.place ?? place);
    } catch (error) { setError(error instanceof Error ? error.message : "Could not load this place"); }
  };

  const canRenamePlace = (_place: RockdevPlaceV4) => offline.online||offline.canCapture("rockdev.location.transition");

  const submitPlaceDelete = async () => {
    const place = deletePlaceRecord;
    const mutationId = deleteMutationId;
    if (!place || !mutationId) return;
    setPlaceCorrectionBusy(true);
    setError(undefined);
    try {
      await deletePlace(place.placeId, {
        mutationId,
        expectedAggregateRevision: place.aggregateRevision,
      });
      setPlaceFeed((current) => current ? {
        ...current,
        places: current.places.filter((candidate) => candidate.placeId !== place.placeId),
      } : current);
      setSelectedPlaceId(undefined);
      setDetailsOpen(false);
      setDeletePlaceRecord(undefined);
      setDeleteMutationId(undefined);
      setReloadVersion((current) => current + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not delete place");
      setDeletePlaceRecord(undefined);
      setDeleteMutationId(undefined);
    } finally { setPlaceCorrectionBusy(false); }
  };

  const selectedCreateParent = parentCandidates?.candidates.find((candidate) =>
    candidate.placeId === createParentPlaceId);

  const mapLegendView=<MapLayerControl viewMode={effectiveViewMode} onViewModeChange={mode=>{
    setMapContext(undefined);
    if(mode==='GOOGLE_3D'&&googleError){setGoogleError(undefined);setGoogleAttempt(value=>value+1);}
    setViewMode(mode);
  }} {...(googleUnavailableReason?{threeDUnavailableReason:googleUnavailableReason}:{})}
    threeDLoading={googleLoading} googleLabelsEnabled={googleLabelsEnabled} onGoogleLabelsChange={setGoogleLabelsEnabled}/>;
  const mapLegendRasters=<>
    {effectiveViewMode==='DGT_2D'&&displayMapCatalog?<section aria-label="Local terrain layers">
      {displayMapCatalog.sources.some(source=>source.role==='LIDAR_DEM')?<>
        <div className="map-tool-toggle"><Typography.Text>Terrain relief</Typography.Text><Switch size="small" aria-label="Show local terrain relief" checked={localTerrainEnabled} onChange={setLocalTerrainEnabled}/></div>
        <div className="map-tool-toggle"><Typography.Text>Hillshade</Typography.Text><Switch size="small" aria-label="Show local hillshade" checked={localHillshadeEnabled} onChange={setLocalHillshadeEnabled}/></div>
      </>:null}
      {displayMapCatalog.sources.some(source=>source.role==='LIDAR_SLOPE')?<div className="map-tool-toggle"><Typography.Text>Slope map</Typography.Text><Switch size="small" aria-label="Show local slope map" checked={localSlopeEnabled} onChange={setLocalSlopeEnabled}/></div>:null}
      {displayMapCatalog.sources.some(source=>source.role==='LIDAR_CONTOURS')?<div className="map-tool-toggle"><Typography.Text>Contours</Typography.Text><Switch size="small" aria-label="Show local contours" checked={localContoursEnabled} onChange={setLocalContoursEnabled}/></div>:null}
    </section>:null}
    {rasterSource?<Alert type="info" message="Candidate source is pinned" action={<Button size="small" onClick={()=>setRasterSource(undefined)}>Use current</Button>}/>:null}
    <RasterLayerPanel compact layers={raster.layers} states={raster.states} onChange={raster.setStates}
      rockTypes={raster.rockTypes}
      {...(viewport?{viewport}:{})} onOpenMap={setLegendMap}
      threeD={effectiveViewMode==='GOOGLE_3D'} online={offline.online} error={raster.error??rasterTileError}
      inspection={raster.inspection} inspecting={raster.inspecting} inspectLayer={raster.inspectLayer}
      onInspect={id=>{setViewMode('DGT_2D');setCanvasTool('INSPECT');setTerrainTool('NONE');raster.setInspectLayer(id);}}/>
  </>;
  const mapLegendTools=<div className="legend-map-tools">
    <Space wrap size="small" className="map-tool-buttons">
      <Button size="small" icon={<Crosshair size={15}/>} type={canvasTool==='PLACE_MARKER'?'primary':'default'} onClick={()=>{
        setTerrainTool('NONE');setCanvasTool(canvasTool==='PLACE_MARKER'?'BROWSE':'PLACE_MARKER');
      }}>Place marker</Button>
      {canvasTool==='NAVIGATING'?<Button size="small" danger icon={<Square size={14}/>} onClick={()=>stopNavigation('Navigation stopped.')}>Stop navigation</Button>:null}
      <Tag color={routingReady?'green':'default'}>{routingReady?'Trail routing ready':'Routing unavailable'}</Tag>
    </Space>
    {draftMarker?<div className="draft-marker-sheet">
      <Typography.Text strong>Draft marker</Typography.Text>
      <Typography.Text type="secondary">{draftMarker[1].toFixed(6)}, {draftMarker[0].toFixed(6)}</Typography.Text>
      {nearbyDraftPlace?<Alert type="warning" showIcon message={`Existing location within ${Math.round(nearbyDraftPlace.distance)} m`} description="Open it instead of creating a duplicate."/>:null}
      <Space wrap size="small">
        <Button size="small" type="primary" icon={<Navigation size={15}/>} disabled={!routingReady} onClick={()=>beginNavigation(draftMarker)}>Navigate</Button>
        <Button size="small" onClick={()=>{setNavigationStart(draftMarker);setNavigationStatus('Manual navigation start set from the draft marker.');}}>Set start</Button>
        {nearbyDraftPlace?<Button size="small" onClick={()=>selectMapPlace(nearbyDraftPlace.place.placeId)}>Open nearby</Button>:canCreate?<Button size="small" icon={<MapPinPlus size={15}/>} onClick={()=>openCreate()}>Add place</Button>:null}
        <Button size="small" onClick={()=>setCanvasTool('PLACE_MARKER')}>Move</Button>
        <Button size="small" danger onClick={()=>{setDraftMarker(undefined);setCanvasTool('BROWSE');}}>Remove</Button>
      </Space>
    </div>:null}
    {navigationStart&&canvasTool!=='NAVIGATING'?<Typography.Text type="secondary">Start · {navigationStart[1].toFixed(6)}, {navigationStart[0].toFixed(6)}</Typography.Text>:null}
    {navigationStatus&&(draftMarker||navigationStart||canvasTool==='NAVIGATING')?<Alert type="info" showIcon message={navigationStatus}/>:null}
    {trailFacts?<Alert type="info" closable onClose={()=>setTrailFacts(undefined)} message={trailFacts.name??trailFacts.ref??'Mapped trail segment'}
      description={[trailFacts.trailClass?.toLocaleLowerCase().replaceAll('_',' '),trailFacts.surface,
        trailFacts.accessClass?`access: ${trailFacts.accessClass.toLocaleLowerCase()}`:undefined,
        'Mapped trail segment—not a route recommendation. Unknown access does not imply permission.'].filter(Boolean).join(' · ')}/>:null}
  </div>;
  const candidateLayerMessage=!offline.online?'Discovery candidates need an online connection.':detectorError??detectorStatusError;

  return (
    <>
      <nav aria-label="Views"><Tabs activeKey={mainView} onChange={key=>{setMainView(key as MainView);setLegendOpen(false);setCanvasTool("BROWSE");}}
        items={[{key:'map',label:'Map'},{key:'browse',label:'Browse'}]}/></nav>
      <Card size="small" className="rockdev-command-bar">
        <Input
          allowClear
          prefix={<Search size={17} />}
          aria-label="Search Rockdev places, towns, beaches and points of interest"
          placeholder="Search Rockdev places, towns, beaches and POIs"
          maxLength={240}
          value={query}
          onChange={(event) => {
            setOfflinePanelOpen(false);setQuery(event.target.value);
            if(event.target.value.trim())setMainView('map');
            setPanelOpen(true);setLegendOpen(false);setDetailsOpen(false);setDetectorDetailsOpen(false);
            setCreateOpen(false);setGeometryOpen(false);setPositionOpen(false);setCanvasTool('BROWSE');
          }}
        />
        <Button aria-label={panelOpen?"Hide side panel":"Show side panel"} aria-expanded={panelOpen} onClick={()=>setPanelOpen(open=>!open)}>{panelOpen?"Hide panel":"Show panel"}</Button>
        {canvasTool!=='BROWSE'?<Button type="primary" onClick={()=>{setCanvasTool('BROWSE');setTerrainTool('NONE');}}>{canvasTool.replaceAll('_',' ').toLowerCase()} · Done</Button>:null}
        <Button
          aria-label="Refresh locations"
          icon={<RefreshCw size={16} />}
          loading={loading}
          onClick={() => setReloadVersion((current) => current + 1)}
        />
        <Select allowClear aria-label="Filter record type" placeholder="All types" value={inventoryKind??null} style={{width:170}}
          onChange={setInventoryKind} options={['REGION','AREA','SECTOR','BOULDER','SEARCH_AREA','LOW_CLIFF','CLIFF_TO_APRON','PHOTO','PROBLEM','CANDIDATE']
            .map(value=>({value,label:value.toLowerCase().replaceAll('_',' ')}))}/>
        <Select allowClear aria-label="Filter stage" placeholder="All stages" value={inventoryLifecycle??null} style={{width:185}}
          onChange={setInventoryLifecycle} options={[...Object.keys(lifecyclePresentation),'UNREVIEWED','ARCHIVED']
            .map(value=>({value,label:value.toLowerCase().replaceAll('_',' ')}))}/>
        <Checkbox checked={includeArchived} onChange={event=>{setIncludeArchived(event.target.checked);setBrowseArchive(event.target.checked?'ALL':'ACTIVE');}}>Archived</Checkbox>
        <CharacteristicFilterControl value={characteristicFilters} onChange={setCharacteristicFilters}/>
        <Space wrap size="small" className="rockdev-command-actions">
          {canCreate ? (
            offlineFieldEnabled?<Dropdown trigger={['click']} menu={{items:[{key:'coordinates',label:'From coordinates'},
              {key:'photo',label:'From geotagged photo',disabled:photoImportBusy||!creatableKinds.includes('BOULDER')||
                !(offline.online?bootstrap?.capabilities.canAddPhoto:offline.canCapture('rockdev.photo.add'))}],
              onClick:({key})=>{if(key==='coordinates'){setMainView('map');openCreate();}else{replaceProposalPhoto.current=false;photoProposalInput.current?.click();}}}}>
            <Button
              size="small"
              type="primary"
              icon={<MapPinPlus size={17} />}
            >
              Propose <span className="proposal-chevron" aria-hidden="true"/>
            </Button>
            </Dropdown>:<Button size="small" type="primary" icon={<MapPinPlus size={17}/>} onClick={()=>{setMainView('map');openCreate();}}>Propose</Button>
          ) : null}
        </Space>
        <input ref={photoProposalInput} className="photo-file-input" type="file" accept="image/jpeg,image/png,image/webp"
          aria-label="Choose geotagged proposal photo" onChange={event=>{const file=event.target.files?.[0],replace=replaceProposalPhoto.current;replaceProposalPhoto.current=false;event.target.value='';if(file)void importPhotoProposal(file,replace);}}/>
      </Card>

      {actionStatus ? <Alert className="rockdev-alert" type="info" showIcon message={actionStatus} /> : null}
      {offlineFieldEnabled?<Space wrap size="small"><Tag color={offline.syncing?"blue":offline.pendingCount?"orange":offline.snapshot?"green":"default"}>
        {offline.syncing?"Sending":offline.pendingCount?"Saved on device":offline.snapshot?"Ready offline":"Online only"}
      </Tag><Button size="small" aria-expanded={offlinePanelOpen} onClick={()=>{setOfflinePanelOpen(true);setPanelOpen(true);}}>Offline &amp; Sync</Button></Space>:null}
      {!offline.online?<Alert className="rockdev-alert" type="warning" showIcon
        message="Connection required for live Rockdev actions"
        description={offlineFieldEnabled&&offline.unlocked?
          "You can save a geotagged Boulder draft now. Reconnect to refresh records and sync saved work.":
          "Reconnect to refresh records and save changes. Any protected field draft stays on this device."}
        action={<Button onClick={()=>setReloadVersion(value=>value+1)}>Retry</Button>}/>:null}
      {createMutationId&&!createOpen?<Alert className="rockdev-alert" type="info" message={createdInline?"A saved boulder photo workspace is available":queuedInline?"Boulder creation is queued for sync":"A proposed place draft is retained"} action={<Button onClick={()=>setCreateOpen(true)}>{createdInline?"Resume photos and topos":queuedInline?"View queued boulder":"Resume place draft"}</Button>}/>:null}
      {positionTarget&&!positionOpen?<Alert className="rockdev-alert" type="info" message={`Position draft for ${positionTarget.name}`}
        action={<Button onClick={showPositionDraft}>Resume position</Button>}/>:null}
      {geometryIntent&&!geometryOpen?<Alert className="rockdev-alert" type="info" message="A boundary draft is retained"
        action={<Button onClick={showGeometryDraft}>Resume boundary</Button>}/>:null}
      {bootstrap && (bootstrap.epochs.hierarchy !== 2 || bootstrap.epochs.activeClients !== 2)
        ? <Alert className="rockdev-alert" type="info" showIcon message="Workspace update in progress"
            description="Editing will become available when the update finishes." /> : null}
      {applicationUpdateAvailable || bootstrapContractMismatch || catalogContractMismatch ? (
        <Alert className="rockdev-alert" type="warning" showIcon message="Update Rockdev"
          description={applicationUpdateError ?? (offline.online
            ? `${applicationUpdateAvailable ? "An update is ready for this page." : "This page cannot read the current Rockdev data."} Save any unfinished edits, then update. Protected field drafts will be kept.`
            : "Go online to update this page. Protected field drafts will be kept.")}
          action={<Button disabled={!offline.online} loading={applicationUpdating}
            onClick={() => void applyApplicationUpdate()}>Update Rockdev</Button>} />
      ) : null}
      {error ? <Alert className="rockdev-alert" type="error" showIcon message="Rockdev request failed" description={error} /> : null}
      {bootstrapError && !bootstrapContractMismatch ? <Alert className="rockdev-alert" type="error" showIcon message="Workspace unavailable" description={bootstrapError}
        action={<Button onClick={() => setReloadVersion(current => current + 1)}>Retry</Button>} /> : null}
      {mapContext?<MapContextMenu point={mapContext} onClose={closeMapContext} onOpenSheet={setLegendSheetCode} onOpenMap={setLegendMap} {...(contextGeology?{geology:contextGeology}:{})}
        onHighlightUnit={unit=>{const request=++outlineRequest.current;setPointGeologyError(undefined);
          void (async()=>offline.online?loadGeologyOutline(unit,raster.layers.find(layer=>layer.id==='lneg-rock-types')?.revision):offlineGeologyOutline(unit))().then(value=>{
            if(request===outlineRequest.current){setGeologyOutline(value);closeMapContext();}
          }).catch(error=>{if(request===outlineRequest.current)setPointGeologyError(error instanceof Error?error.message:'Unit outline unavailable');});}}
        geologyLoading={contextGeologyLoading} {...(contextGeologyError?{geologyError:contextGeologyError}:{})}
        {...(pointGeology?{context:pointGeology}:{})} contextLoading={pointGeologyLoading}
        {...(pointGeologyError?{contextError:pointGeologyError}:{})} actions={[
          ...(geologyOutline?[{label:'Clear geological unit outline',run:()=>{outlineRequest.current++;setGeologyOutline(undefined);}}]:[]),
        ...(canCreate?[{label:createMutationId?'Use coordinates in place draft':'Propose a place here',run:()=>openCreate('BOULDER',undefined,mapContext.coordinate)}]:[]),
        {label:'Place a marker here',run:()=>updateDraftMarker(mapContext.coordinate)},
        {label:'Navigate here',disabled:!routingReady,run:()=>{setLegendOpen(true);void beginNavigation(mapContext.coordinate);}},
        {label:'Set navigation start',run:()=>{setNavigationStart(mapContext.coordinate);setLegendOpen(true);}},
        {label:'Copy coordinates',run:()=>{void navigator.clipboard.writeText(`${mapContext.coordinate[1].toFixed(6)}, ${mapContext.coordinate[0].toFixed(6)}`)
          .then(()=>setActionStatus('Coordinates copied.')).catch(()=>setActionStatus(`Coordinates: ${mapContext.coordinate[1].toFixed(6)}, ${mapContext.coordinate[0].toFixed(6)}`));}},
      ]}/>:null}
      <LnegSheetLegendDrawer code={legendSheetCode} onClose={()=>setLegendSheetCode(undefined)}/>
      <LnegMapLegendDrawer map={legendMap} onClose={()=>setLegendMap(undefined)}/>
      <div ref={mapWorkspace} className={`rockdev-map-workspace${!panelOpen?' panel-collapsed':''}${mainView==='browse'?' place-inventory-mode':''}`}>
        {mainView==='browse'?<PlaceInventory online={offline.online} offlinePlaces={offlinePlaces} draftIds={offlineDrafts.ids} query={query}
          {...(inventoryKind?{kind:inventoryKind}:{})} {...(inventoryLifecycle?{stage:inventoryLifecycle}:{})}
          archive={browseArchive} mode={browseMode} sort={browseSort} characteristicFilters={characteristicFilters}
          refreshVersion={reloadVersion} onMode={setBrowseMode} onSort={setBrowseSort}
          onArchive={value=>{setBrowseArchive(value);setIncludeArchived(value!=='ACTIVE');}}
          onOpenPlace={selectMapPlace}
          onShowMap={showBrowsePlaceOnMap}
          onOpenCandidate={candidateId=>{setSelectedPlaceId(undefined);setSelectedDetectorCandidateId(candidateId);
            setOfflinePanelOpen(false);setDetectorDetailsOpen(true);setDetailsOpen(false);setPanelOpen(true);}}
          onShowMedia={id=>{selectMapPlace(id);setPlaceTab('media');setPanelOpen(true);}}/>:null}
        {mainView==='map'?<section className="rockdev-results" aria-label="Development locations" aria-busy={loading}>
          <div>
              <div className="rockdev-map-frame">
                <WorkspaceMap
                  mapRevealRevision={mapRevealRevision}
                  viewMode={effectiveViewMode} active={active}
                  googleAttempt={googleAttempt}
                  {...(googleConfiguration.apiKey ? { apiKey: googleConfiguration.apiKey } : {})}
                  googleLabelsEnabled={googleLabelsEnabled} onGoogleLoading={setGoogleLoading}
                  onGoogleFailure={message => { setGoogleError(message); setViewMode("DGT_2D"); }}
                  hierarchyPlaces={mapHierarchyPlaces}
                  {...(selectedFootprint?{selectedFootprint}:{})}
                  footprintFocusRevision={footprintFocusRevision}
                  detectorCandidates={visibleDetectorCandidates}
                  {...(discoveryProgress.coverage?{scanCoverage:discoveryProgress.coverage}:{})}
                  showScanCoverage={scanCoverageVisible}
                  scanCoverageStale={discoveryProgress.coverageStale}
                  coverageMode={coverageMode} coverageOpacity={coverageOpacity}
                  rasterLayers={raster.layers} rasterStates={raster.states}
                  onRasterError={setRasterTileError}
                  inspectCoordinate={canvasTool==="INSPECT"} onInspectCoordinate={coordinate=>void raster.inspect(coordinate)}
                  selectingScanCells={selectingScanCells} selectedScanCellIds={selectedScanCells.map(c=>c.id)} prioritySelection={prioritySelection.displayCells}
                  scanningCells={scanningCells} {...(priorityMapIntent==='SCANNING_ORIGIN'&&scanningOrigin?{scanningOrigin}:{})} priorityRulePreview={priorityRulePreview} {...((priorityAreaDraft??priorityDrawnArea)?{priorityRuleArea:priorityAreaDraft??priorityDrawnArea!}:{})}
                  selectionMode={priorityMapIntent?'REPLACE':prioritySelection.mode} onSelectionGesture={g=>{
                    if(!priorityMapIntent){void prioritySelection.gesture(g);return;}
                    if('cancel' in g){setPriorityAreaDraft(undefined);return;}
                    if(priorityMapIntent==='AREA'&&'geometry' in g.geometry){
                      if(g.preview)setPriorityAreaDraft(g.geometry.geometry);else{setPriorityDrawnArea(g.geometry.geometry);setPriorityAreaDraft(undefined);setPriorityMapIntent(undefined);setSelectingScanCells(false);}
                    }else if(priorityMapIntent!=='AREA'&&!g.preview&&'point' in g.geometry){setPriorityReference(g.geometry.point);setPriorityMapIntent(undefined);setSelectingScanCells(false);}
                  }}
                  onScanCoverageSelect={id=>{
                    setWorkspace('discovery');setOfflinePanelOpen(false);
                    setPanelOpen(true);
                    const area=discoveryProgress.coverage?.features.find(f=>f.id===id)?.properties;
                    setSelectedScanArea(area);setScanDetailsOpen(true);setLegendOpen(false);
                  }}
                  {...(discoveryLocate ? {discoveryLocate} : {})}
                  showDetectorCandidates={detectorEnabled}
                  imageryRefresh={imageryRefresh}
                  {...(selectedDetectorCandidateId
                    ? { selectedDetectorCandidateId }
                    : {})}
                  {...(selectedMapItemId ? { selectedPlaceId: selectedMapItemId } : {})}
                  {...(selectedMapNode?{selectedNodeKey:selectedMapNode.key}:{})}
                  selectedNodePlaceIds={selectedNodePlaceIds}
                  onNodeSelect={selectMapNode}
                  {...(exploreNode?{exploreNode}:{})}
                  {...(overlapChooserOpen&&selectedMapNode?{fanNode:selectedMapNode}:{})}
                  {...(displayMapCatalog ? { mapCatalog:displayMapCatalog } : {})}
                  overlaySourceIds={[...(osm.layers.trails?osmTrails:[]),...(localSlopeEnabled?displayMapCatalog?.sources.filter(source=>source.role==='LIDAR_SLOPE').map(source=>source.sourceId)??[]:[]),
                    ...(localContoursEnabled?displayMapCatalog?.sources.filter(source=>source.role==='LIDAR_CONTOURS').map(source=>source.sourceId)??[]:[])]}
                  {...(portablePackRevision ? {portablePackRevision} : {})}
                  terrainEnabled={localTerrainEnabled}
                  namesEnabled={false} poisEnabled={osm.layers.pois}
                  buildingsEnabled={false} hillshadeEnabled={localHillshadeEnabled}
                  {...(geographicSelection ? { geographicSelection } : {})}
                  geographicLocateRevision={geographicLocateRevision}
                  terrainTool={terrainTool}
                  coordinatePicking={editorMap?.coordinatePicking??createOpen}
                  online={offline.online}
                  markerPlacementEnabled={canvasTool === "PLACE_MARKER"}
                  {...(editorMap?.marker?{draftMarker:editorMap.marker}:draftMarker ? { draftMarker } : {})}
                  {...(navigationOverlay ? { navigation: navigationOverlay } : {})}
                  onSelect={selectMapPlace}
                  onDetectorCandidateSelect={(candidateId) => {
                    setPanelOpen(true);
                    setLegendOpen(false);
                    setGeographicSelection(undefined);
                    const candidate = visibleDetectorCandidates.find((item) => item.candidateId === candidateId);
                    if (!candidate) return;
                    setSelectedPlaceId(undefined);
                    setSelectedDetectorCandidate(undefined);
                    setSelectedDetectorCandidateId(candidateId);
                    setDetailsOpen(false);
                    setOfflinePanelOpen(false);setDetectorDetailsOpen(true);
                  }}
                  {...(editorMap?.geometryDraft?{geometryDraft:editorMap.geometryDraft}:{})}
                  {...(editorMap?.geometryFrame?{geometryFrame:editorMap.geometryFrame}:{})}
                  onCoordinatePick={(longitude, latitude) => {
                    if(editorMap){editorMap.onCoordinatePick(longitude,latitude);return;}
                    setPhotoGps(undefined);
                    createForm.setFieldsValue({
                      longitude: Number(longitude.toFixed(6)),
                      latitude: Number(latitude.toFixed(6)),
                    });
                  }}
                  onDraftMarkerChange={updateDraftMarker}
                  {...(geologyOutline?{geologyOutline:geologyOutline.geometry}:{})}
                  onMapContextMenu={point=>{setContextGeology(undefined);setContextGeologyError(undefined);setMapContext(point);}}
                  onTrailSegment={setTrailFacts}
                  onTerrainMeasurement={setTerrainMeasurement}
                  onViewportChange={updateViewport}
                />
                {mapAttributions.length > 0 ? (
                  <div className="map-edge-attribution"><MapAttribution attributions={mapAttributions} /></div>
                ) : null}
                <MapLegend trails={osm.layers.trails&&osmTrails.length>0&&(viewport?.zoom??0)>=10} pois={osm.layers.pois&&osmPoisAvailable&&(viewport?.zoom??0)>=10}
                  scanCoverage={scanCoverageVisible&&coverageOpacity>0} candidates={detectorEnabled&&offline.online} places={placesVisible} rasters={visibleRasters}
                  draftMarker={!!draftMarker} navigation={!!navigationOverlay} selection={selectedScanCells.length>0} {...(discoveryProgress.coverage?{scanCellSize:discoveryProgress.coverage.cellSizeMetres}:{})}
                  controls={{open:legendOpen,onOpenChange:setLegendOpen,view:mapLegendView,onPlacesVisible:setPlacesVisible,
                    candidatesAvailable:offline.online,onCandidatesVisible:enabled=>{setDetectorEnabled(enabled);if(!enabled){setSelectedDetectorCandidate(undefined);setSelectedDetectorCandidateId(undefined);}},
                    onCandidatesRefresh:()=>setDetectorReloadVersion(value=>value+1),...(candidateLayerMessage?{candidateMessage:candidateLayerMessage}:{}),
                    vectorKinds:visibleVectorKinds,vectorStages:visibleVectorStages,onVectorKindsChange:setVisibleVectorKinds,onVectorStagesChange:setVisibleVectorStages,
                    onCoverageVisible:setScanCoverageVisible,coverageMode,onCoverageMode:setCoverageMode,coverageOpacity,onCoverageOpacity:setCoverageOpacity,
                    trailsEnabled:osm.layers.trails,trailsAvailable:osmTrails.length>0,onTrailsEnabled:trails=>osm.setLayers(current=>({...current,trails})),
                    poisEnabled:osm.layers.pois,poisAvailable:osmPoisAvailable,onPoisEnabled:pois=>osm.setLayers(current=>({...current,pois})),zoom:viewport?.zoom??0,
                    rasters:mapLegendRasters,tools:mapLegendTools,
                    groupingDistances:<GroupingDistances canEdit={bootstrap?.capabilities.canAdmin===true} online={offline.online}
                      onApplied={()=>setReloadVersion(value=>value+1)}/>}}/>
                <div className="workspace-map-notices">
                  {!offline.online&&unavailableOfflineFilter?<Alert type="info" message="Reconnect for problem, approach or archive filters"/>:null}
                  {view==="MAP"&&placeFeed?.truncated?<Alert type="warning" message="More places are in this view than can be displayed. Zoom in, or use search to find a place."/>:null}
                  {view==="MAP"&&offline.online&&viewport&&(viewport.east-viewport.west>10||viewport.north-viewport.south>10)?
                    <Alert type="info" message="Zoom into a smaller area to load places. Search is available across all locations."/>:null}
                  {mapCatalogError&&!catalogContractMismatch&&view==="MAP"?<Alert type="warning" showIcon message="Map catalog is unavailable" description={mapCatalogError}
                    action={<Button onClick={()=>setReloadVersion(current=>current+1)}>Retry</Button>}/>:null}
                  {placeFeedError&&view==="MAP"?<Alert type="warning" showIcon message="Place hierarchy feed is unavailable" description={placeFeedError}/>:null}
                  {googleError?<Alert type="info" className="google-map-error" message={googleError}/>:null}
                </div>
              </div>
              {terrainMeasurement ? (
                <Alert
                  className="terrain-measurement"
                  type="info"
                  showIcon
                  message={terrainMeasurementText(terrainMeasurement)}
                  description={terrainMeasurement.kind==='PROFILE'?<TerrainProfileView samples={terrainMeasurement.samples}/>:undefined}
                />
              ) : null}
          </div>


        </section>:null}

        <aside id="workspace-context" className="rockdev-tool-rail" aria-label="Workspace context" hidden={!panelOpen}>
          <nav className="workspace-panel-launcher" aria-label="Side panel sections">
            <Button type={workspace==='discovery'?'primary':'default'} onClick={()=>{setOfflinePanelOpen(false);setWorkspace('discovery');}}>Discovery</Button>
            {bootstrap?.capabilities.canAdmin?<Button type={workspace==='administration'?'primary':'default'} onClick={()=>{setOfflinePanelOpen(false);setWorkspace('administration');}}>Administration</Button>:null}
          </nav>
          {offlineFieldEnabled?<WorkspacePanel open={offlinePanelOpen} title="Offline & Sync" onClose={()=>setOfflinePanelOpen(false)}><RockdevOfflinePanel {...(mapCatalog?{mapCatalog}:{})} activeSourceIds={mapCatalog?.schemaVersion===4?
            workspaceOfflineSourceIds(mapCatalog,visibleRasters,osm.layers.trails):[]}
            layerIds={visibleRasters.filter(layer=>layer.id!=='lneg-rock-types'&&layer.offlineAllowed&&layer.availability==='READY').map(layer=>layer.id)}
            layers={raster.layers}
            {...(raster.catalog?{mapRevision:raster.catalog.revision}:{})}
            {...(rasterSource?{sourceSha256:rasterSource}:{})}
            {...(viewport?{viewport}:{})}
            onPortablePackMounted={pack=>setPortablePackRevision(pack.outerSha256)}/></WorkspacePanel>:null}
          {workspace==='places'?<Typography.Text type="secondary">Choose a section, or select a place or candidate.</Typography.Text>:null}
          {mainView==='map'&&hasSearch&&(!query.trim()||useRecordSearch)?<UnifiedSearchResults q={query} {...(inventoryKind?{kind:inventoryKind}:{})}
            {...(inventoryLifecycle?{stage:inventoryLifecycle}:{})} archive={browseArchive} filters={characteristicFilters}
            online={offline.online} offlinePlaces={offlinePlaces} refreshVersion={reloadVersion} onPlace={showBrowsePlaceOnMap}
            onCandidate={id=>{setSelectedPlaceId(undefined);setSelectedDetectorCandidateId(id);setOfflinePanelOpen(false);setDetectorDetailsOpen(true);setDetailsOpen(false);
              setView('MAP');
              const request=++searchLocateRequest.current;
              const locate=(coordinate:[number,number])=>{if(request===searchLocateRequest.current)
                setDiscoveryLocate(current=>({coordinate,revision:(current?.revision??0)+1}));};
              const known=detectorCandidates.find(candidate=>candidate.candidateId===id);
              if(known)locate(known.location.coordinates as [number,number]);
              else if(offline.online)void loadDetectorCandidate(id,new AbortController().signal).then(candidate=>locate(candidate.location.coordinates as [number,number]))
                .catch(error=>{if(request===searchLocateRequest.current)
                  setActionStatus(error instanceof Error?error.message:'Could not locate this candidate');});
            }}/>:null}
          {mainView==='map'&&query.trim()&&!useRecordSearch?<PlaceSearchResults q={query}
            kind={inventoryKind as RockdevPlaceKind|undefined} lifecycle={inventoryLifecycle as RockdevPlaceLifecycle|undefined}
            includeArchived={includeArchived} online={offline.online} offlinePlaces={offlinePlaces}
            refreshVersion={reloadVersion} initialScope="ALL"
            onSelectPlace={(id,entry)=>{searchLocateRequest.current++;selectMapPlace(id);setView('MAP');
              if(entry.location)setDiscoveryLocate(current=>({coordinate:entry.location!.coordinates as [number,number],revision:(current?.revision??0)+1}));}}
            onSelectGeographic={entry=>{
              searchLocateRequest.current++;
              setGeographicSelection(entry);setGeographicLocateRevision(value=>value+1);setSelectedPlaceId(undefined);
              setSelectedDetectorCandidate(undefined);setSelectedDetectorCandidateId(undefined);setDetectorDetailsOpen(false);setDetailsOpen(false);
              setView('MAP');
            }}/>:null}

          {workspace==='administration'&&bootstrap?.capabilities.canAdmin?<Collapse items={[
            {key:'acquisition',label:'Source acquisition',children:<DgtAcquisitionPanel/>},
            {key:'discovery',label:'Discovery processing & learning',children:<NationalDetectorAdminPanel/>},
          ]}/>:null}
          {workspace==='discovery'&&bootstrap?.capabilities.canAdmin&&discoveryProgress.progress?<DiscoveryScanControls progress={discoveryProgress.progress}
            online={offline.online} manualBatches={scanningStatus?.manualBatches??[]} {...(scanningStatus?.executionId?{executionId:scanningStatus.executionId}:{})} scanningPlanActive={!!scanningStatus?.executionId} manualPauseDefault={scanningStatus?.manualPauseAfterCompletion??true} selecting={selectingScanCells&&!priorityMapIntent} cells={selectedScanCells} selection={prioritySelection} onClear={prioritySelection.clear} onRefresh={discoveryProgress.refresh}
            onLocate={locateScanArea} onSelecting={value=>{setPriorityMapIntent(undefined);setSelectingScanCells(value);if(value)setScanDetailsOpen(false);}}/>:null}
          {workspace==='discovery'?<>
            {priorityMapIntent?<Alert type="info" message={priorityMapIntent==='AREA'?'Drag a rectangle for the rule area, then use the drawn area in its condition.':priorityMapIntent==='SCANNING_ORIGIN'?'Click the new scanning center, then use the picked center.':'Click the reference point, then use the picked point in its condition.'}
              action={<Button onClick={()=>{setPriorityMapIntent(undefined);setPriorityAreaDraft(undefined);setSelectingScanCells(false);}}>Cancel</Button>}/>:null}
            <ScanningPlanPanel online={offline.online} canAdmin={bootstrap?.capabilities.canAdmin===true} viewport={viewport} drawnArea={priorityDrawnArea} referencePoint={priorityReference}
              onDrawArea={()=>{setPriorityMapIntent('AREA');setSelectingScanCells(true);}} onPickPoint={()=>{setPriorityReference(undefined);setPriorityMapIntent('POINT');setSelectingScanCells(true);}}
              onPickOrigin={()=>{setPriorityReference(undefined);setPriorityMapIntent('SCANNING_ORIGIN');setSelectingScanCells(true);}} onPreviewMap={setScanningCells} onOrigin={setScanningOrigin} onStatus={setScanningStatus} onLocate={locateScanArea} onApplied={discoveryProgress.refresh}/>
          </>:null}
          {workspace==='discovery'?<DiscoveryProgressPanel online={offline.online} canAdmin={bootstrap?.capabilities.canAdmin===true}
            progress={discoveryProgress.progress} coverage={discoveryProgress.coverage} error={discoveryProgress.error} stale={discoveryProgress.progressStale} coverageStale={discoveryProgress.coverageStale}
            coverageMode={coverageMode}
            coverageUpdating={discoveryProgress.coverageUpdating} coverageVisible={scanCoverageVisible}
            selected={discoveryProgress.coverage?.features.find(f=>f.id===selectedScanArea?.id)?.properties??selectedScanArea}
            onSelect={setSelectedScanArea} detailsOpen={!offlinePanelOpen&&scanDetailsOpen&&!geometryOpen&&!positionOpen&&!createOpen} onDetailsOpen={open=>{if(open)setOfflinePanelOpen(false);setScanDetailsOpen(open);}}
            onLocate={locateScanArea} onRefresh={discoveryProgress.refresh} visibleCandidates={visibleDetectorCandidates.length}
            filtered={visibleVectorKinds.length!==mapVectorKinds.length||visibleVectorStages.length!==mapVectorStages.length||detectorMinimumScore>0||detectorExcluded}/>:null}
          {workspace === "discovery" ? <NationalCoveragePanel online={offline.online} canAdmin={bootstrap?.capabilities.canAdmin===true} onImageryRetry={refreshImagery}
            imageryVisible={visibleRasters.some(l=>l.id==='ortofotos')}
            {...(detectorStatus?{discoveryStatus:detectorStatus}:{})} {...(viewport?{viewport}:{})}/> : null}
          {geographicSelection ? <section className="rockdev-tool-section" aria-label="Selected geographic place">
            <Space direction="vertical" size="small" className="site-detail-stack">
              <Typography.Text strong>{geographicSelection.name}</Typography.Text>
              <Tag>Map place · OpenStreetMap</Tag>
              <Typography.Text type="secondary">{geographicResultContext(geographicSelection)}</Typography.Text>
              <Typography.Text>{geographicSelection.location.coordinates[1].toFixed(6)}, {geographicSelection.location.coordinates[0].toFixed(6)}</Typography.Text>
              <Space wrap><Button size="small" icon={<Crosshair size={14}/>} onClick={() => setGeographicLocateRevision(value => value + 1)}>Locate</Button>
                <Button size="small" onClick={() => beginNavigation(geographicSelection.location.coordinates)} disabled={!routingReady}>Navigate</Button>
                <Button size="small" onClick={() => setGeographicSelection(undefined)}>Close</Button></Space>
            </Space>
          </section> : null}

          {selectedPlace ? (
            <section className="rockdev-tool-section selected-site-summary" aria-label="Selected place summary">
              <div className="selected-site-summary-heading">
                <Typography.Text strong>{selectedPlace.name}</Typography.Text>
                {offlineDrafts.ids.has(selectedPlace.placeId)||offlineBoulderDraftIds.has(selectedPlace.placeId)?
                  <Tag color="orange">Device draft</Tag>:null}
                <Tag>{selectedPlace.kind[0]} · {lifecyclePresentation[selectedPlace.lifecycle].label}</Tag>
              </div>
              <Typography.Text type="secondary">
                {selectedPlace.kind === "BOULDER"
                  ? selectedPlace.location
                    ? `${selectedPlace.location.coordinates[1].toFixed(6)}, ${selectedPlace.location.coordinates[0].toFixed(6)}`
                    : "Unlocated Boulder"
                  : `${selectedPlace.labelPoint.coordinates[1].toFixed(6)}, ${selectedPlace.labelPoint.coordinates[0].toFixed(6)}`}
              </Typography.Text>
              <Space wrap size="small">
                <Button size="small" type="primary" onClick={() => setDetailsOpen(true)}>Open details</Button>
                <Button size="small" icon={<Pencil size={14} />}
                  disabled={!canRenamePlace(selectedPlace)}
                  onClick={() => openRenamePlace(selectedPlace)}>Rename</Button>
              </Space>
            </section>
          ) : null}

          {selectedDetectorCandidate ? (
            <section className="rockdev-tool-section selected-site-summary" aria-label="Selected Discovery candidate summary">
              <div className="selected-site-summary-heading">
                <Typography.Text strong>{candidateGroupPresentation[candidatePresentation[selectedDetectorCandidate.candidateKind].group].label}</Typography.Text>
                <Tag color="blue">Rank {selectedDetectorCandidate.score.toFixed(2)}</Tag>
              </div>
              <Typography.Text type="secondary">
                {candidatePresentation[selectedDetectorCandidate.candidateKind].label} · {candidateStatusPresentation[selectedDetectorCandidate.status].label}
              </Typography.Text>
              <Typography.Text type="secondary">
                {selectedDetectorCandidate.location.coordinates[1].toFixed(6)}, {selectedDetectorCandidate.location.coordinates[0].toFixed(6)}
              </Typography.Text>
              <Space wrap size="small">
                <Button size="small" type="primary" onClick={() => setDetectorDetailsOpen(true)}>Open candidate review</Button>
                <Button size="small" icon={<Navigation size={14} />} disabled={!routingReady}
                  onClick={() => beginNavigation(selectedDetectorCandidate.location.coordinates)}>Navigate</Button>
              </Space>
            </section>
          ) : null}

          <WorkspacePanel open={createOpen&&!offlinePanelOpen} title={createdInline?createdInline.name:queuedInline?queuedInline.name:"Propose a place"} onClose={()=>setCreateOpen(false)}>
            {createdInline?<>
              <Alert type="success" message="Boulder saved" description="Add photos and topos now or return later." action={<Button onClick={()=>{
                setCreateOpen(false);setPlaceTab('media');selectMapPlace(createdInline.placeId);
              }}>Open place</Button>}/>
              <RockdevMediaPanel placeId={createdInline.placeId} compact
                {...(drawpileClientOrigin?{drawpileClientOrigin}:{})} {...(drawpileConfigurationError?{drawpileConfigurationError}:{})}/>
            </>:queuedInline?<>
              <Alert type="success" message="Geotagged Boulder queued for sync" description="Your coordinates and notes are saved in the encrypted queue. Open Offline & Sync to review its receipt."/>
              {queuedReceiptStage === "FAILED" || queuedReceiptStage === "QUARANTINED" ? <Alert type="warning" message="This sync needs attention. Open Offline & Sync to inspect its receipt."/> : null}
              {syncedPlaceError ? <Alert type="warning" message={syncedPlaceError} action={<Button onClick={() => setSyncedPlaceRetry(value => value + 1)}>Try again</Button>}/> : null}
              <SavedPhotoDrafts batchId={queuedInline.batchId}/>
              <Button onClick={()=>setCreateOpen(false)}>Close</Button>
            </>:<>
            <section className="rockdev-tool-section create-location-card" aria-labelledby="create-location-title">
              <Typography.Title id="create-location-title" level={5}>
                Add {createKind?.toLocaleLowerCase() ?? "place"}
              </Typography.Title>
              <Typography.Paragraph type="secondary">
                {isUnlocatedCreation?"This Boulder will remain unlocated until you record its position. It can receive protected photos in the meantime."
                  :"Click the map or enter coordinates. Containers receive a provisional 5 m footprint; Boulder coordinates update their ancestor footprints automatically."}
              </Typography.Paragraph>
              {photoImportBusy?<Typography.Paragraph role="status">Reading photo GPS…</Typography.Paragraph>:null}
              {createKind==='BOULDER'?<Button size="small" disabled={submitting||photoImportBusy||
                !(offline.online?bootstrap?.capabilities.canAddPhoto:offline.canCapture('rockdev.photo.add'))}
                onClick={()=>{replaceProposalPhoto.current=true;photoProposalInput.current?.click();}}>
                {manualPhotos.photos.some(photo=>photo.id===proposalPhotoAttachment.current?.id)?'Replace geotagged photo':'Choose geotagged photo'}
              </Button>:null}
              {photoImportNotice?<Alert type="info" message={photoImportNotice}/>:null}
              {pendingPhotoGps?<Space wrap><Button size="small" onClick={()=>{setPendingPhotoGps(undefined);setPhotoImportNotice('Draft coordinates kept. The photo is attached.');}}>Keep current coordinates</Button>
                <Button size="small" onClick={()=>applyPhotoGps(pendingPhotoGps)}>Use photo coordinates</Button></Space>:null}
              <Form<CreateFields> form={createForm} layout="vertical" disabled={submitting||photoImportBusy} onFinish={() => void submitCreate()}
                onValuesChange={changed=>{if('longitude' in changed||'latitude' in changed)setPhotoGps(undefined);}}>
                {createKind==="BOULDER"&&offline.online&&createParentContextId?<Form.Item name="unlocated" valuePropName="checked">
                  <Checkbox>Leave this Boulder unlocated</Checkbox></Form.Item>:null}
                <div className="create-location-grid">
                  <Form.Item name="kind" label="Place kind" rules={[{ required: true }]}>
                    <Select options={creatableKinds.map((kind) => ({
                      value: kind,
                      label: kind[0] + kind.slice(1).toLocaleLowerCase(),
                    }))} />
                  </Form.Item>
                  {createKind==="BOULDER"?<Form.Item name="featureKind" label="Physical feature" initialValue="BOULDER">
                    <Select options={[{value:"BOULDER",label:"Boulder"},{value:"LOW_CLIFF",label:"Short cliff"}]}/>
                  </Form.Item>:null}
                  <Form.Item name="name" label="Location name" rules={[{ required: true, max: 240, whitespace: true }]}>
                    <Input autoFocus placeholder="Working location name" />
                  </Form.Item>
                  <Form.Item name="longitude" label="Longitude" hidden={isUnlocatedCreation} rules={[{ required: !isUnlocatedCreation, type: "number", min: -180, max: 180 }]}>
                    <InputNumber className="coordinate-input" precision={6} />
                  </Form.Item>
                  <Form.Item name="latitude" label="Latitude" hidden={isUnlocatedCreation} rules={[{ required: !isUnlocatedCreation, type: "number", min: -90, max: 90 }]}>
                    <InputNumber className="coordinate-input" precision={6} />
                  </Form.Item>
                </div>
                {createKind !== "REGION"&&offline.online ? (
                  <Form.Item name="parentPlaceId" label="Group (optional)">
                    <Select
                      allowClear
                      showSearch
                      loading={parentCandidatesLoading}
                      optionFilterProp="label"
                      placeholder="Standalone place"
                      options={parentCandidates?.candidates.map((candidate) => ({
                        value: candidate.placeId,
                        label: isUnlocatedCreation?candidate.breadcrumbs.map(part=>part.name).join(" › "):`${candidate.breadcrumbs.map((part) => part.name).join(" › ")} · ${
                          candidate.containmentStatus === "COVERS"
                            ? "covers point" : `${Math.round(candidate.distanceMetres)} m outside`
                        }`,
                      })) ?? []}
                    />
                  </Form.Item>
                ) : null}
                {createKind === "BOULDER" ? (
                  <Form.Item name="notes" label="Working notes" rules={[{ max: 10_000 }]}>
                    <Input.TextArea rows={3} />
                  </Form.Item>
                ) : null}
                {!isUnlocatedCreation&&selectedCreateParent?.containmentStatus === "OUTSIDE" ? (
                  <Alert
                    type="warning"
                    showIcon
                    message="Point is outside the selected parent footprint"
                    description="Creation remains allowed. Confirm that the active parent and coordinates are intentional."
                  />
                ) : null}
                {parentCandidatesError ? (
                  <Alert type="warning" showIcon message="Group suggestions unavailable"
                    description={parentCandidatesError} />
                ) : null}
                {createKind==='BOULDER'&&createMutationId?<PhotoPicker draftKey={manualPhotosKey}
                  canAdd={offline.online?bootstrap?.capabilities.canAddPhoto===true:offline.canCapture("rockdev.photo.add")}
                  disabled={submitting} online={offline.online}/>:null}
                {createKind!=='BOULDER'&&pendingPhotos(manualPhotos).length?<Alert type="warning" message="Remove selected boulder photos before saving another place kind."
                  action={<Button onClick={()=>photoUploads.discard(manualPhotosKey)}>Remove photos</Button>}/>:null}
                <Space wrap size="small">
                  <Button size="small" type="primary" htmlType="submit" loading={submitting}
                    disabled={photoImportBusy || !creatableKinds.includes(createKind) || Boolean(createParentPlaceId && selectedCreateParent === undefined) || (createKind!=='BOULDER'&&pendingPhotos(manualPhotos).length>0)}>
                    Create
                  </Button>
                  <Button size="small" onClick={() => {
                    photoImportGeneration.current++;proposalPhotoAttachment.current=undefined;setPhotoImportBusy(false);setPhotoGps(undefined);setPendingPhotoGps(undefined);setPhotoImportNotice(undefined);
                    photoUploads.discard(manualPhotosKey);
                    setCreateOpen(false);
                    setCreateMutationId(undefined);
                    setDraftMarker(undefined);
                    setCreateParentContextId(undefined);
                    setParentCandidates(undefined);
                    setParentCandidatesError(undefined);
                    createForm.resetFields();
                  }}>Discard draft</Button>
                </Space>
              </Form>
            </section>
            </>}
          </WorkspacePanel>

          {workspace==='discovery'&&offline.online?<>                    <Space direction="vertical" className="site-detail-stack" size="small">
                      <DetectorReviewPanel
                        embedded
                        online={offline.online}
                        {...(detectorStatus ? { status: detectorStatus } : {})}
                      />
                      <Typography.Text strong>Candidate map filters</Typography.Text>
                      <Checkbox checked={detectorExcluded} onChange={e=>setDetectorExcluded(e.target.checked)}>Show candidates needing review / exclusions</Checkbox>
                      <label className="detector-field-label">
                        <Typography.Text>Minimum ranking score</Typography.Text>
                        <InputNumber
                          aria-label="Minimum discovery ranking score"
                          min={0}
                          max={1}
                          step={0.05}
                          precision={2}
                          value={detectorMinimumScore}
                          onChange={(value) => setDetectorMinimumScore(value ?? 0)}
                        />
                      </label>
                      <Typography.Text type="secondary">
                        {detectorEnabled
                          ? `${detectorCandidates.length.toLocaleString()} candidates loaded.${detectorLoading?" Loading more…":""}`
                          : detectorStatus?.candidateCount
                            ? "Enable discovery candidates in Map tools to show them on the map."
                            : "No discovery candidates are available to display."}
                      </Typography.Text>
                      {detectorTruncated?<Alert type="info" message="Showing up to 5,000 candidates. Zoom in to see the rest."/>:null}
                      {detectorError ? <Alert type="warning" showIcon message={detectorError} /> : null}
                    </Space></>:null}
        </aside>
      </div>

      <WorkspacePanel
        title="Nearby places"
        open={!offlinePanelOpen&&selectedMapNode?.kind==='COUNT_GROUP'&&mainView==='map'}
        onClose={()=>{setSelectedMapNode(undefined);setOverlapChooserOpen(false);}}
      >
        {selectedMapNode?.kind==='COUNT_GROUP'?<Space direction="vertical" className="site-detail-stack">
          <Typography.Text>{selectedMapNode.immediateMemberCount} visible map nodes · {selectedMapNode.underlyingPlaceCount} underlying places</Typography.Text>
          <Button type="primary" onClick={()=>{
            if(selectedMapNode.nextExpansionZoom===null){setOverlapChooserOpen(true);return;}
            setExploreNode({node:selectedMapNode,revision:Date.now()});
          }}>Explore children</Button>
          {selectedMapNode.children.map(child=><Button key={child.key} type="link" onClick={()=>selectMapPlace(child.placeId)}>
            {child.name} · {child.kind}</Button>)}
        </Space>:null}
      </WorkspacePanel>
      <Modal title="Choose an overlapping place" open={overlapChooserOpen} footer={null} onCancel={()=>setOverlapChooserOpen(false)}>
        <Space direction="vertical" className="site-detail-stack">
          <Typography.Text>Choose one of these nearby places to inspect.</Typography.Text>
          {selectedMapNode?.children.map(child=><Button key={child.key} onClick={()=>selectMapPlace(child.placeId)}>{child.name} · {child.kind}</Button>)}
        </Space>
      </Modal>
      <WorkspacePanel
        title={selectedPlace?.name ?? "Location details"}
        open={!offlinePanelOpen&&detailsOpen && selectedPlaceId !== undefined&&!createOpen&&!geometryOpen&&!positionOpen}
        onClose={() => {setDetailsOpen(false);setSelectedPlaceId(undefined);}}
      >
        {selectedPlaceLoading&&!selectedPlace?<Skeleton active/>:null}
        {selectedPlaceError?<Alert type="warning" message="Could not refresh the selected place" description={selectedPlaceError}/>:null}
        {selectedPlace&&offlineBoulderDraftIds.has(selectedPlace.placeId)?
          <Alert type="info" showIcon message="Saved on this device"
            description="This geotagged Boulder is waiting in the offline queue. Open Offline & Sync to see its receipt and retry when connected."/>:null}
        {selectedPlace&&!offlineBoulderDraftIds.has(selectedPlace.placeId) ? (
          <Space direction="vertical" size="middle" className="site-detail-stack">
            {selectedPlace.kind!=='BOULDER'&&selectedChildren?.parentId===selectedPlace.placeId&&selectedChildren.places.length?<>
              <Button onClick={()=>{
                const children=selectedChildren.places;
                const level=viewport?.zoom??11;
                const finalNodes=buildMapNodesV1(children,22);
                const overlap=finalNodes[0]?mapPlaceOverlapV1(finalNodes,finalNodes[0].key,22,children):null;
                if(overlap&&overlap.immediateMemberCount===finalNodes.length){
                  setSelectedMapNode(overlap);setSelectedPlaceId(undefined);setDetailsOpen(false);
                  setOverlapChooserOpen(true);return;
                }
                const parentNode=buildMapNodesV1(mapHierarchyPlaces,level,viewport)
                  .find(node=>node.kind==='PLACE'&&node.placeId===selectedPlace.placeId);
                const points=children.flatMap(child=>{const point=child.kind==='BOULDER'?child.location:child.labelPoint;
                  return point?[point.coordinates as [number,number]]:[];});
                if(!points.length)return;
                const west=Math.min(...points.map(point=>point[0])),east=Math.max(...points.map(point=>point[0]));
                const south=Math.min(...points.map(point=>point[1])),north=Math.max(...points.map(point=>point[1]));
                const nextZoom=parentNode?.nextExpansionZoom??Math.min(22,level+1);
                const node:MapNodeV1={kind:'PLACE',key:`place:${selectedPlace.placeId}`,placeId:selectedPlace.placeId,
                  point:[(west+east)/2,(south+north)/2],bounds:[[west,south],[east,north]],
                  immediateMemberCount:1,underlyingPlaceCount:children.length+1,children:[],nextExpansionZoom:nextZoom};
                setExploreNode({node,revision:Date.now()});
              }}>Explore children</Button>
              <Typography.Text type="secondary">{selectedChildren.places.length} immediate child places</Typography.Text>
              {selectedChildren.places.map(child=><Button key={child.placeId} type="link" onClick={()=>selectMapPlace(child.placeId)}>
                {child.name} · {child.kind}</Button>)}
            </>:null}
            <Tabs activeKey={placeTab} onChange={key=>setPlaceTab(key as typeof placeTab)} items={[
              {key:'overview',label:'Overview'},{key:'access',label:'Access & approach'},{key:'media',label:'Photos & Topos'},
              {key:'sync',label:'Sync'},{key:'catalog',label:'Catalog'}]}/>
            {placeTab==='overview'?<>
            <PlaceDiscoverySource placeId={selectedPlace.placeId} online={offline.online} onOpen={id=>{setSelectedDetectorCandidateId(id);setOfflinePanelOpen(false);setDetectorDetailsOpen(true);setDetailsOpen(false);setLegendOpen(false);setPanelOpen(true);}}/>
            <Space wrap>
              <Tag color={lifecyclePresentation[selectedPlace.lifecycle].color}>
                {lifecyclePresentation[selectedPlace.lifecycle].label}
              </Tag>
              <Tag>{selectedPlace.kind==="BOULDER"?(selectedPlace.featureKind==="LOW_CLIFF"?"Short cliff":"Boulder"):selectedPlace.kind}</Tag>
              {selectedPlace.kind!=="BOULDER"&&selectedPlace.groupCounts?<Typography.Text type="secondary">{selectedPlace.groupCounts.advanced} of {selectedPlace.groupCounts.eligible} eligible objects advanced</Typography.Text>:null}
              <Tag>{selectedPlace.source === "DIRECT" ? "Web entry" :
                selectedPlace.source === "MERGIN" ? "Mergin synchronized" : "Detector created"}</Tag>
            </Space>
            <Typography.Text type="secondary">
              Aggregate revision {selectedPlace.aggregateRevision} · geometry revision {selectedPlace.geometryRevision}
            </Typography.Text>
            {collaborationUnavailable?<Alert type="warning" showIcon message={collaborationUnavailable}/>:null}
            {placeCollaborators.length?<Space wrap aria-label="Editors currently working here">
              {placeCollaborators.map(item=>{
                const label=collaboratorLabels.get(item.actor_user_id)??item.actor_user_id;
                return <Tag key={`${item.actor_user_id}:${item.field_key}`} title={label}>
                  <Avatar size="small">{label.slice(0,2).toUpperCase()}</Avatar> {label} · {item.field_key.replaceAll("_"," ").toLowerCase()}
                </Tag>;
              })}
            </Space>:null}
            {placeActivity.length?<Typography.Text type="secondary" aria-label="Recent collaboration activity">
              {placeActivity.join(" · ")}</Typography.Text>:null}
            <CharacteristicTags values={selectedPlace.characteristics}/>
            {selectedPlace.kind === "BOULDER" && selectedPlace.notes ? (
              <Typography.Paragraph>{selectedPlace.notes}</Typography.Paragraph>
            ) : null}
            {selectedPlace.kind === "BOULDER" && !selectedPlace.location ? (
              <Alert type="info" showIcon message="This Boulder has not been positioned yet. It can still receive protected photos." />
            ) : null}
            {selectedPlace.kind === "BOULDER" ? <Button icon={<Crosshair size={16}/>}
              disabled={offline.online?(!positionTarget&&(!bootstrap?.capabilities.canAddBoulder||Boolean(selectedPlace.location&&!bootstrap?.capabilities.canCurate))):
                !offline.canCapture("rockdev.boulder.add")||Boolean(selectedPlace.location&&!offline.canCapture("rockdev.curate"))}
              onClick={()=>{if(!positionTarget)setPositionTarget(selectedPlace);showPositionDraft();}}>
              {positionTarget?"Resume position draft":selectedPlace.location?"Adjust Boulder position":"Position Boulder"}</Button>:null}

            <Space wrap>
              {(selectedPlace.kind === "BOULDER" || selectedPlace.kind === "SEARCH_AREA") ? <Button icon={<Replace size={15} />} onClick={() => openTransition(selectedPlace)}
                disabled={offline.online?!bootstrap?.capabilities.canTransition:!offline.canCapture("rockdev.location.transition")}>
                Change stage
              </Button> : <Typography.Text type="secondary">Lifecycle inherited from its Sector</Typography.Text>}
              <Button icon={<Pencil size={15} />}
                disabled={!canRenamePlace(selectedPlace)}
                onClick={() => openRenamePlace(selectedPlace)}>
                Rename
              </Button>
              <Button danger icon={<Trash2 size={15} />}
                disabled={!offline.online || selectedPlace.management.deletion.status !== "ALLOWED"}
                onClick={() => {
                  setDeletePlaceRecord(selectedPlace);
                  setDeleteMutationId(crypto.randomUUID());
                }}>
                Delete mistaken place
              </Button>
            </Space>
            {selectedPlace.management.deletion.status === "BLOCKED" ? (
              <Alert type="warning" showIcon message="Deletion is blocked"
                description={selectedPlace.management.deletion.blockers
                  .map((blocker) => blocker === "HAS_DISCOVERY_EVIDENCE" ? "Scan evidence is retained. Use Busted to record that this object is absent." : blocker.toLowerCase().replaceAll("_", " ")).join(" · ")} />
            ) : null}
            <Typography.Text type="secondary">
              Deletion is permanent and available only for empty direct places. Mergin-owned,
              assigned, promoted, and media-bearing records remain immutable evidence.
            </Typography.Text>


            </>:null}
            {placeTab==='access'?<RockdevAccessPanel key={`access:${selectedPlace.placeId}`} place={selectedPlace}
              online={offline.online} canEdit={bootstrap?.capabilities.canEditAccess===true} onChanged={refreshPlaces}/>:null}
            {placeTab==='sync'?<>
            <RockdevFieldProjectionPanel key={selectedPlace.placeId} placeId={selectedPlace.placeId} online={offline.online} refreshVersion={reloadVersion}/>
            {detailsOpen && selectedPlace.source === "MERGIN" ? <RockdevPlaceCommandsPanel key={selectedPlace.placeId}
              placeId={selectedPlace.placeId} online={offline.online} refreshVersion={reloadVersion} onSettled={refreshPlaces} /> : null}
            </>:null}
            {placeTab==='catalog'&&(!offline.online||!bootstrap?.capabilities.canCurate)?<Alert type="info" message={!offline.online?'Connect to review and submit to Catalog':'Catalog review requires a curator'}/>:null}
            {placeTab==='media'&&selectedPlace.kind!=='SECTOR'&&selectedPlace.kind!=='BOULDER'?<Alert type="info" message="Open a Sector or Boulder to add photos and topos"/>:null}
            {placeTab==="catalog" && offline.online && bootstrap?.capabilities.canCurate ? <RockdevPromotionPanel key={selectedPlace.placeId} place={selectedPlace}
              {...(catalogReviewUrlTemplate ? { catalogReviewUrlTemplate } : {})}
              {...(catalogReviewConfigurationError ? { catalogReviewConfigurationError } : {})} /> : null}
            {placeTab==="media" && (selectedPlace.kind === "SECTOR" || selectedPlace.kind === "BOULDER") ? (
              <RockdevMediaPanel
                key={selectedPlace.placeId}
                refreshVersion={reloadVersion}
                placeId={selectedPlace.placeId}
                includeArchived={includeArchived}
                {...(drawpileClientOrigin ? { drawpileClientOrigin } : {})}
                {...(drawpileConfigurationError ? { drawpileConfigurationError } : {})}
              />
            ) : null}
          </Space>
        ) : null}
      </WorkspacePanel>

      {positionTarget?<BoulderPositionEditor key={positionTarget.placeId} place={positionTarget} open={positionOpen&&!offlinePanelOpen} mapMarker={draftMarker} onMapChange={setPositionMap}
        onClose={()=>setPositionOpen(false)} onDone={notice=>{
          setPositionOpen(false);setPositionTarget(undefined);
          if(notice){setActionStatus(notice);refreshPlaces();}
        }}/>:null}
      {geometryIntent?<ContainerGeometryEditor intent={geometryIntent} open={geometryOpen&&!offlinePanelOpen} online={offline.online}
        onMapChange={setGeometryMap}
        onClose={()=>setGeometryOpen(false)} onDone={result=>{
          setGeometryOpen(false);setGeometryIntent(undefined);
          if(result){setActionStatus(result.notice);refreshPlaces();
            if(result.place){setSelectedPlaceId(result.place.placeId);setSelectedPlaceRecord(RockdevPlaceV5Schema.parse({
              ...result.place,characteristics:"characteristics" in result.place?result.place.characteristics:[],
            }));setDetailsOpen(true);setView("MAP");}}
        }}/>:null}

      <WorkspacePanel
        title={selectedDetectorCandidate ? candidateGroupPresentation[candidatePresentation[selectedDetectorCandidate.candidateKind].group].label : "Discovery candidate"}
        open={!offlinePanelOpen&&detectorDetailsOpen && selectedDetectorCandidateId !== undefined&&!createOpen&&!geometryOpen&&!positionOpen&&!scanDetailsOpen}
        onClose={() => {setDetectorDetailsOpen(false);setSelectedDetectorCandidateId(undefined);}}
      >
        {detectorDetailsError?<Alert type="warning" message={detectorDetailsError}/>:null}
        {!selectedDetectorCandidate&&!detectorDetailsError?<Skeleton active/>:null}
        {selectedDetectorCandidate ? (
          <DetectorReviewPanel
            online={offline.online}
            candidate={selectedDetectorCandidate}
            {...(detectorStatus ? { status: detectorStatus } : {})}
            onInspect={(_coordinate,sourceSha256) => {
              setMainView('map');setView("MAP");
              if(sourceSha256){setViewMode('DGT_2D');setDetectorDetailsOpen(false);setLegendOpen(true);setRasterSource(sourceSha256);
                raster.setStates(current=>[{id:'discovery-imagery',visible:true,opacity:1},...current.filter(s=>s.id!=='discovery-imagery')]);}

              setDiscoveryLocate(current=>({coordinate:selectedDetectorCandidate.location.coordinates,revision:(current?.revision??0)+1}));
            }}
            onNavigate={(coordinate) => beginNavigation(coordinate)}
            canReview={bootstrap?.capabilities.canCreate===true&&(selectedDetectorCandidate.candidateKind==='CLIFF_TO_APRON'||bootstrap?.capabilities.canAddBoulder===true)}
            canTransition={bootstrap?.capabilities.canTransition===true}
            canAddPhoto={bootstrap?.capabilities.canAddPhoto===true}
            {...(drawpileClientOrigin?{drawpileClientOrigin}:{})} {...(drawpileConfigurationError?{drawpileConfigurationError}:{})}
            onOpenPlace={id=>{setPlaceTab('media');selectMapPlace(id);}}
            onPlaceSaved={place=>{
              const objectId=selectedDetectorCandidate.objectId;
              setSelectedDetectorCandidate(current=>current?.objectId===objectId?{...current,reviewedPlaceId:place.placeId,status:place.lifecycle}:current);
              setDetectorCandidates(current=>current.filter(c=>c.objectId!==objectId));
              setDetectorReloadVersion(n=>n+1);setReloadVersion(n=>n+1);setPlacesVisible(true);
            }}
          />
        ) : null}
      </WorkspacePanel>

      <Modal
        title={renamePlaceRecord ? `Rename ${renamePlaceRecord.kind.toLowerCase()}` : "Rename place"}
        open={renamePlaceRecord !== undefined}
        okText="Close"
        onOk={() => setRenamePlaceRecord(undefined)}
        onCancel={() => setRenamePlaceRecord(undefined)}
        destroyOnHidden
      >
        <Space direction="vertical" className="site-detail-stack">
          <Typography.Text type="secondary">
            {renamePlaceRecord?.kind === "BOULDER"
              ? "Use the name climbers use for this individual Boulder."
              : "Use a geographic container name; do not use an individual Boulder name."}
          </Typography.Text>
          {renamePlaceRecord?<CollaborativePlaceName key={renamePlaceRecord.placeId}
            placeId={renamePlaceRecord.placeId} initialName={renamePlaceRecord.name}
            onSaved={()=>{setActionStatus("Place name saved; projection pending");setReloadVersion(value=>value+1);}}/>:null}
        </Space>
      </Modal>

      <Modal
        title="Delete mistaken place?"
        open={deletePlaceRecord !== undefined}
        okText="Delete permanently"
        okButtonProps={{ danger: true }}
        confirmLoading={placeCorrectionBusy}
        onOk={() => void submitPlaceDelete()}
        onCancel={() => { setDeletePlaceRecord(undefined); setDeleteMutationId(undefined); }}
        destroyOnHidden
      >
        <Alert type="warning" showIcon message="Confirm permanent deletion"
          description={`This marks ${deletePlaceRecord?.name ?? "the place"} as a permanent user-confirmed mistake. Audit, action, snapshot, and outbox evidence is retained.`} />
      </Modal>

      <Modal
        title={transitionPlaceRecord ? `Change stage · ${transitionPlaceRecord.name}` : "Change place stage"}
        open={transitionPlaceRecord !== undefined}
        okText="Apply transition"
        okButtonProps={{ disabled: offline.online && (!transitionCapability || transitionCapability.transport === "BLOCKED") }}
        confirmLoading={submitting}
        onOk={() => void submitTransition()}
        onCancel={() => {
          setTransitionPlaceRecord(undefined);
          setTransitionMutationId(undefined);
          transitionForm.resetFields();
        }}
        destroyOnHidden
      >
        {transitionCapability?.transport === "BLOCKED" ? <Alert type="warning" showIcon message={transitionCapability.reason} /> : null}
        <Form<TransitionFields> form={transitionForm} layout="vertical">
          <Form.Item name="state" label="New stage" rules={[{ required: true }]}>
            <Select options={stateOptions.filter((option) => option.value !== transitionPlaceRecord?.lifecycle && (transitionPlaceRecord?.kind!=="SEARCH_AREA"||["POTENTIAL_UNVISITED","BUSTED"].includes(option.value)))} />
          </Form.Item>

        </Form>
      </Modal>
    </>
  );
}
