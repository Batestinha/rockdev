import {VerificationSchema} from '@topomare/rockexplorer/climbing/unverified';
import {CanonicalRecordPanel} from './CanonicalRecordPanel.js';
import {ClimbingInformationEditor} from './ClimbingInformationEditor.js';
import {SourceAssessmentStatus,sourceAssessmentPending,type PendingSourceAssessment,approachDisplayName,useExplorerLanguage,ClimbingInformation,normalizePlaceSection,DiscoveryProvenance,fieldVerification} from '@topomare/rockexplorer';
import {allowedPlaceStages} from '@topomare/rockexplorer/climbing/place-domain';
import {discoverySummaryRetry,discoverySummaryTimer} from './discovery-summary-refresh.js';
import {discoveryCandidateArtworks,discoverySummaryFilterKey} from './discovery-summary-filters.js';
import {loadDiscoveryMapSummary} from './discovery-map-api.js';
import {FacilityEditor} from './FacilityEditor.js';
import {FacilityDetails} from '@topomare/rockexplorer';
import {RopedRoutesPanel} from './RopedEditor.js';
import {RopedPlaceEditor,type RopedPlaceIntent} from './RopedPlaceEditor.js';
import {RopedMapPickContext,type RopedMapPick} from './roped-map-pick.js';
import {ropedCreationRecord} from '@topomare/rockexplorer/climbing/roped-command';
import type {CliffRouteKind} from '@topomare/rockexplorer/climbing/roped-model';
import {ropedEditorBatch} from './roped-editor-batch.js';
import {saveRopedBatch} from './roped-api.js';
import {ropedPlaceSpatial} from './roped-place-spatial.js';
import {IngestionDetails,AccessCard,UnmappedAccessCards,SearchResults,SourceMaps,sourceMapViews,markedMapName,UnverifiedTag} from '@topomare/rockexplorer';
import {unmappedAccessForPlaces} from '@topomare/rockexplorer/climbing/access-notes';
import type {GeographicEntry} from '@topomare/rockexplorer';
import type {RockdevParentCandidatesResponse} from './current-places.js';
import type {RockdevPlaceKind as CreatablePlaceKind,RockdevPlaceLifecycle as NativeLifecycle} from '@topomare/rockdev-contracts';
import {placeSelection,mapSheetInset} from '@topomare/rockexplorer/map/selection-camera';
const LazyTrailPanel=deferredWorkflow(async()=>({default:(await import('./TrailPanel.js')).TrailPanel}),workflowChunkUrl('TrailPanel'),'TrailPanel');
const RockdevAccessPanel=deferredWorkflow(async()=>({default:(await import('./RockdevAccessPanel.js')).RockdevAccessPanel}),workflowChunkUrl('RockdevAccessPanel'),'RockdevAccessPanel');
const SectorPicker=deferredWorkflow(async()=>({default:(await import('./ApproachOwnersEditor.js')).SectorPicker}),workflowChunkUrl('ApproachOwnersEditor'),'SectorPicker');
import {useExplorerReady} from '@topomare/rockexplorer/map/use-explorer-ready';
import {ListSurface,isCoordinateEntry,PASSAGE_KIND_LABELS,type RecordSection,type RecordSectionContent} from '@topomare/rockexplorer';
import {useContainerAccess} from '@topomare/rockexplorer/map/use-container-access';
import {ExplorerWorkspace,ExplorerProvider,MapControls,ExplorerPanelHost} from '@topomare/rockexplorer';
import {CatalogSourceDetails} from './CatalogSourceDetails.js';
import {RecordSourceCredits} from './RecordSourceCredits.js';
import {DiscoveryOpportunities} from './DiscoveryOpportunities.js';
import {useDiscoverySources,useSavedOpportunitySources} from './use-discovery-sources.js';
import {candidateSourceKeys,placeSourceKeys,matchesOpportunitySource,orderedOpportunities} from './discovery-opportunities.js';
import './discovery-sources.css';
import {AccessibleTag} from './AccessibleTag.js';
import {SectionNavigation} from './SectionNavigation.js';
import {ImportProcessingSettings} from './ImportProcessingSettings.js';
import {ImportsPanel,useImportAccess} from './ImportsPanel.js';
import {importPanelKey,type ImportsLocation} from './imports-location.js';
import {WorkspaceNavigation,type TaskDestination} from './WorkspaceNavigation.js';
import {MyWorkPanel,useRegisteredDrafts,type LiveDraft} from './MyWorkPanel.js';
import {ExploreQuickViews,WorkFeedList,type QuickView} from './ExploreQuickViews.js';
import {MapToolbar,type MapToolKey} from './MapToolbar.js';
import {MapKey} from './MapKey.js';
import {AppliedFilterChips,ResultsFilters,type ResultsFilterActions,type ResultsFilterState} from './ResultsFilters.js';
import {requestWorkspaceOpen,subscribeWorkspaceOpen,type WorkspaceOpenRequest} from './workspace-open.js';
import {offlineEntryNeedsAttention} from './offline-attention.js';
import {WorkflowHeading} from './WorkflowSurface.js';
import {TaskSections} from './TaskSections.js';
import {deferredWorkflow,workflowChunkUrl} from './deferred-workflow.js';
import {RockdevMediaPanel} from './DeferredMediaPanel.js';
import {PathAuthoringContext} from './path-authoring-context.js';
import {candidateMatchesRecordKind} from './map-vector-filter.js';
import {CoordinateDetailsPanel} from './CoordinateDetailsPanel.js';
import {DistanceMeasurePanel} from './DistanceMeasurePanel.js';
import {distanceFeatures,type MapCoordinate} from './map-distance.js';
import './coordinate-context.css';
import type {MapPickInput} from './workspace-map-types.js';
import {NavigationPanel} from './NavigationPanel.js';
import {useRouteTool,NavigationView} from '@topomare/rockexplorer';
import {useNavigation} from './use-navigation.js';
import {useMapPreferences} from './use-map-preferences.js';
import {offlinePlaceDrafts} from "./offline-field-journal.js";
import {readOfflineGeology,inspectOfflineCartas,offlineGeologyOutline} from './offline-geology.js';
import { loadOfflineWorkspace } from "./offline-api.js";
import {PhotoUploadsProvider,PhotoPicker,usePhotoUploads} from './PhotoUploads.js';
import {PhotoSourcePicker} from './PhotoSourcePicker.js';
import {AddPlaceMenu,type AddIntent} from './AddPlaceMenu.js';
import {manualPhotoKey,pendingPhotos} from './photo-upload-queue.js';
import {extractPhotoGps} from './photo-gps-client.js';
import {photoPositionSource} from './photo-gps.js';
import {useOsmLayers} from './OsmLayerControls.js';
import {PlaceDiscoverySource} from './PlaceDiscoverySource.js';
import {MapContextMenu,GeologyContextDetails,type MapContextPoint} from './MapContextMenu.js';
import {LnegSheetLegendDrawer} from './LnegSheetLegendDrawer.js';
import {LnegMapLegendDrawer} from './LnegMapLegendDrawer.js';
import {DiscoveryNavigation,useDiscoveryNavigation} from './DiscoveryNavigation.js';
import type {GeologyContextResponse,LnegContextResponse,LnegMapSummary,MapLayerInspection} from '@topomare/rockdev-contracts';
import {loadGeologyContext,loadGeologyOutline} from './geology-context-api.js';
import {usePrioritySelection} from './use-priority-selection.js';
import type {WorkspaceMapEditing} from "./workspace-map-editing.js";
import {WorkspaceApproachMapContext,type WorkspaceAccessOverlay,type WorkspaceAccessPathChoice} from './workspace-approach-map.js';
import {loadSharedPlaceAccess} from './shared-access-api.js';
import {approachJournalDraftsV3} from './offline-approach-drafts-v3.js';
import {PanelBackContext,PlaceDetailContent,WorkspacePanel} from './WorkspacePanel.js';
import {MobilePanelResizeHandle} from './MobilePanelResizeHandle.js';
import {nextSheetDetent,type SheetDetent} from './mobile-sheet.js';
import {useMapLayers} from './useMapLayers.js';
import {discardWorkspaceDraft,readWorkspaceDraft,saveWorkspaceDraft,type DraftTaskKind} from './workspace-draft-registry.js';
import {workspaceAccessLines,workspacePassageMarkers} from './workspace-access-lines.js';
import {useMapLocation} from './use-map-location.js';
import {useThematicLayers} from './use-thematic-layers.js';

import {OverlayLayersPanel} from './OverlayLayersPanel.js';
import {overlayPreviewFeatures} from './thematic-features.js';
import type {OverlayObjectPreview} from '@topomare/rockdev-contracts';
import {ScanCellSelectionTools} from './ScanCellSelectionTools.js';
import {useMapHierarchy} from './useMapHierarchy.js';
import {filterHierarchyPlaces,hierarchyContext} from './map-hierarchy-context.js';
import {insertCreatedPlace,removeDeletedPlace} from './place-feed-updates.js';
import {RasterLayerPanel} from './RasterLayerPanel.js';
import {browserLocalStorage} from './browser-storage.js';



import type {DiscoveryCoverageMode} from '@topomare/rockdev-contracts';
import type {DiscoveryMapMarker} from "@topomare/rockdev-contracts";
import {characteristicFiltersRequireRemoteSubjects,matchesCharacteristicPath,SEARCH_AREA_RADIUS_DEFAULT_METRES,SEARCH_AREA_RADIUS_MAX_METRES,SEARCH_AREA_RADIUS_MIN_METRES,SearchAreaRadiusMetresSchema,ROCKDEV_ACCESS_V3_CONTRACT} from '@topomare/rockdev-contracts';
import {RockdevPlaceV5Schema} from './current-places.js';
import {type MapNodeV1} from './current-places.js';
import type {DiscoveryCandidate,DiscoveryScannerHistory,DiscoveryScanCoverageProperties as DiscoveryCoverageProperties,DiscoveryStatus,RockdevCurrentMapCatalog,RockdevBootstrapV5,RockdevPlaceActionCapability,CharacteristicFilterQueryV2,RockdevAccessPlaceResponseV3} from '@topomare/rockdev-contracts';
import type {RockdevPlaceLifecycle,RockdevPlaceFeedResponse,RockdevPlaceKind,RockdevPlaceV5,RockdevPlaceV4} from './current-places.js';
import {useDiscoveryProgress} from './useDiscoveryProgress.js';

import {
  Alert,
  Pagination,
  Avatar,
  Checkbox,
  Button,
  Card,
  Collapse,
  Dropdown,
  Drawer,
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
  Menu,
  ExternalLink,
  Crosshair,
  Move,
  Info,
  GitFork,
  Map as MapIcon,
  MapPinPlus,
  MoreVertical,
  Play,
  Pencil,
  RefreshCw,
  Replace,
  Search,
  Settings2,
  SlidersHorizontal,
  Filter,
  Trash2,
  X,
} from "lucide-react";
import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {RecordViewV2} from '@topomare/rockexplorer/climbing/record-view';
import type {ClimbingExplorerItem} from '@topomare/rockexplorer/climbing/explorer';
import {loadClimbingAttribution} from './climbing-record-api.js';
import {OWNER_FRAMED_KINDS,ancestorFrame,ownerFrameGeometry,ownerPlacesItself,selectedParkingMarker,type AncestorFrame} from './record-frame.js';
import {createPortal} from "react-dom";
import { subscribeToRockdevApplicationUpdates, updateRockdevApplication } from "./application-update.js";
import { ServerContractError } from "./server-contract.js";
import { WorkspaceAttribution } from "./WorkspaceAttribution.js";
import {OfficialRoutesLegend} from './OfficialRoutesLegend.js';
import {AuthorityRouteDetails} from './AuthorityRouteDetails.js';
import {useAuthoredTrails} from './use-authored-trails.js';
import {TrailLegend} from './TrailLegend.js';
import type {OsmIntent} from './OsmWorkspace.js';
const OsmWorkspace=deferredWorkflow(async()=>({default:(await import('./OsmWorkspace.js')).OsmWorkspace}),workflowChunkUrl('OsmWorkspace'),'OsmWorkspace');
import {parseOsmObjectReference} from './osm-object-reference.js';

import {useAuthorityRoutes} from './use-authority-routes.js';
import { MapLayerControl, type TerrainTool } from "./MapLayerControl.js";
import {
  loadMapCatalog,
  mapAreaCoversPoint,
} from "./map-catalog-api.js";
import {
  type TerrainMeasurement,
  type TrailSegmentFacts,
} from "./PlaceMap.js";
import {PublicationPanel,StagePublicationNotice,usePublicationStatus} from "./PublicationPanel.js";
import {placePendingReview} from './pending-review.js';


import {PlaceCharacteristicsCard} from './PlaceCharacteristicsCard.js';
import {CollaborativePlaceName} from "./CollaborativePlaceName.js";
import { RockdevFieldProjectionPanel } from "./RockdevFieldProjectionPanel.js";
import { RockdevPlaceCommandsPanel } from "./RockdevPlaceCommandsPanel.js";
import { BoulderPositionEditor, type PositionDraft } from "./BoulderPositionEditor.js";
import {SketchClusterEditor,isSketchBoulder,type SketchBoulder,type SketchClusterIntent} from './SketchClusterEditor.js';
import { ContainerGeometryEditor, type ContainerGeometryIntent, type GeometryDraft } from "./ContainerGeometryEditor.js";
import { PlaceSearchResults, geographicResultContext } from "./PlaceSearchResults.js";
import { visibleOfflinePlaces } from "./hierarchy-model.js";
import {PlaceInventory} from "./PlaceInventory.js";
import {CharacteristicFilterControl} from "./CharacteristicFilterControl.js";
import {UnifiedSearchResults} from "./UnifiedSearchResults.js";
import {fixedRasterOrder,workspaceDisplayCatalog,workspaceOfflineSourceIds,workspaceMapAttributions} from './workspace-map-layers.js';
import {readWorkspaceLocation,writeWorkspaceLocation,workspaceNavigationChanged,workspaceReturnView,type AdministrationView,type BrowseArchive,type BrowseMode,type BrowseSort,type BrowseKind,type BrowseStage,type MainView} from './workspace-location.js';
import { useRockdevOffline } from "./RockdevOfflineContext.js";
import {offlineBoulderDraftPlaces} from "./offline-boulder-drafts.js";
import type { RockdevMapViewport } from "./RockdevOfflinePanel.js";
import {TerrainProfileView} from './TerrainProfileView.js';
import {resolvePlaceCreationName} from './place-creation-name.js';
import {ScannerRevisionHistory} from './ScannerRevisionHistory.js';
import { AREA_FOOTPRINT_MAX_SPAN_DEGREES, loadScannerHistory, loadDetectorCandidate, loadDetectorMapSnapshot, loadDetectorStatus } from "./detector-review-api.js";
import {
  createPointProposal,
  createBoulder,
  deletePlace,
  loadParentCandidates,
  loadMapNodeViewport,
  renamePlace,
  transitionPlace,
  loadRockdevBootstrap,
  loadPlaceDetail,
} from "./place-api.js";
import { WorkspaceMap } from "./WorkspaceMap.js";
import type {DiscoveryCandidateChoice} from './DiscoveryCandidateChoices.js';
import type {MapPanelSelection} from './map-selection-history.js';
import {HOME_PANEL,panelBackLabel,panelStackFromLocation,panelSurface,pushPanel,type PanelSnapshot} from './workspace-panel-stack.js';
import {collaborationActivityLabel,currentCollaborators,subscribePlaceCollaboration} from "./place-collaboration-stream.js";
import {loadActorLabels} from "./actor-labels-api.js";
import {rockdevMapViewports,type MapViewMode} from "./map-view-policy.js";
import {useMap3DConfiguration} from './map-3d-api.js';
import {canStart3D,choosePreferred3DProvider,providerMode,googleUnsupportedReason,type Map3DProviderPreference} from './map-renderer-policy.js';
import {readMapProviderPreference,writeMapProviderPreference} from './map-provider-preference.js';
import {MapProviderPanel} from './MapProviderPanel.js';
import type {Map3DProvider} from '@topomare/rockdev-contracts';
import { MapLegend } from "./MapLegend.js";
import {MapBehaviorKey} from './MapBehaviorKey.js';
import {useContainerColors} from './use-container-colors.js';
import {MapHitChooser} from './MapHitChooser.js';
import {collectMapHits,preferMarkerHits,placeMapHit,candidateMapHit,scanMapHit,accessMapHits,mapHitBounds,reconcileMapHitCollection,refreshMapHit,type MapHit,type MapHitCollection} from './map-hits.js';
import {readMapAppearance,applySavedPackBasemap,MAP_APPEARANCE_KEY,type MapPresentation} from './map-presentation.js';
import {MapBasemapControl} from './MapBasemapControl.js';
import {mapControlSessionStorage,readMapControlPreferences,writeMapControlPreferences} from './map-control-preferences.js';
import {useLanguage} from './language.js';
import {useAdministrativePlaces} from '@topomare/rockexplorer/map/administrative-places';
import {filterMapCandidates,mapVectorKinds,mapVectorStages,defaultMapVectorStages,type MapVectorKind,type MapVectorStage} from "./map-vector-filter.js";
import {withSelectedCandidateFootprint} from "./detector-map-policy.js";
import { candidateGroupPresentation, candidatePresentation, candidateStatusPresentation, lifecyclePresentation } from "./presentation-registry.js";
import { SearchAreaProspectSummary } from "./SearchAreaProspectSummary.js";
import { SearchAreaRadiusField } from "./SearchAreaRadiusField.js";
import { searchAreaDraftFootprint } from "./search-area-radius.js";
import { placeProspect } from "./place-artwork.js";
import {
  isValidDraftMarkerCoordinate,
  candidateQueryBounds,
  candidateViewportRefused,
  mapViewportNeedsUpdate,
  type CandidateQueryBounds,
} from "./site-map-policy.js";
import {themedConfirm} from './antd-feedback.js';
import {COMPACT_WORKSPACE_QUERY} from './compact-layout.js';
import {PlaceBreadcrumb,placeAncestry} from './PlaceHierarchyNavigation.js';
import {PlaceChildren} from './PlaceChildren.js';

function TrailPanel(props:import('react').ComponentProps<typeof LazyTrailPanel>){
  const visited=useRef(false);if(props.model.open)visited.current=true;
  return visited.current?<LazyTrailPanel {...props}/>:null;
}

const states: NativeLifecycle[] = [
  "BUSTED",
  "DEVELOPMENT_STARTED",
  "DEVELOPMENT_ADVANCED",
];

const statePresentation = lifecyclePresentation;

type WorkspaceView = "MAP" | "HIERARCHY";
type TaskWorkspace="places"|"discovery"|"administration";
const scanCoverageStorageKey='rockdev-scan-coverage-visible-v1';
// Rollout gate: keep the new device area and field controls hidden until the
// signed permit, v9 sync, and disconnected live journeys are complete.
const offlineFieldEnabled=import.meta.env.VITE_ROCKDEV_OFFLINE_FIELD_ENABLED==='true';
const EMPTY_OFFLINE_PLACES:RockdevPlaceV5[]=[];
const compactWorkspaceQuery=COMPACT_WORKSPACE_QUERY;

function isCompactWorkspace(){return typeof window!=="undefined"&&window.matchMedia(compactWorkspaceQuery).matches;}

function savedScanCoverageVisibility():boolean|undefined {
  try{const value=localStorage.getItem(scanCoverageStorageKey);return value==='true'?true:value==='false'?false:undefined;}
  catch{return undefined;}
}
type TaskPanel='imports'|'offline'|'work'|'osm'|'preferences';
const taskPanelFor=(panel:string|null):TaskPanel|undefined=>panel==='imports'||panel==='offline'||panel==='work'||panel==='osm'||panel==='preferences'?panel:undefined;
/** Panel stacks by history entry; entries from an earlier page load fall back to an empty stack. */
const panelHistory=new Map<string,PanelSnapshot[]>();
function initialLocation(){const location=readWorkspaceLocation(new URL(window.location.href));return {
  ...location,workspace:location.panel==='imports'||location.panel==='offline'||location.panel==='paths'||location.panel==='work'||location.panel==='osm'||location.panel==='preferences'?'places':(location.panel??'places') as TaskWorkspace};}
const DiscoverySourcesPanel=deferredWorkflow(async()=>({default:(await import('./DiscoverySourcesPanel.js')).DiscoverySourcesPanel}),workflowChunkUrl('DiscoverySourcesPanel'),'DiscoverySourcesPanel');
const PreferencesPanel=deferredWorkflow(async()=>({default:(await import('./PreferencesPanel.js')).PreferencesPanel}),workflowChunkUrl('PreferencesPanel'),'PreferencesPanel');
const ScannerDetectorsPanel=deferredWorkflow(async()=>({default:(await import('./ScannerDetectorsPanel.js')).ScannerDetectorsPanel}),workflowChunkUrl('ScannerDetectorsPanel'),'ScannerDetectorsPanel');
const SavedPhotoDrafts=deferredWorkflow(async()=>({default:(await import('./SavedPhotoDrafts.js')).SavedPhotoDrafts}),workflowChunkUrl('SavedPhotoDrafts'),'SavedPhotoDrafts');
const ManualScanningSelectionsPanel=deferredWorkflow(async()=>({default:(await import('./ManualScanningSelectionsPanel.js')).ManualScanningSelectionsPanel}),workflowChunkUrl('ManualScanningSelectionsPanel'),'ManualScanningSelectionsPanel');
const DetectorReviewPanel=deferredWorkflow(async()=>({default:(await import('./DetectorReviewPanel.js')).DetectorReviewPanel}),workflowChunkUrl('DetectorReviewPanel'),'DetectorReviewPanel');
const RockdevOfflinePanel=deferredWorkflow(async()=>({default:(await import('./RockdevOfflinePanel.js')).RockdevOfflinePanel}),workflowChunkUrl('RockdevOfflinePanel'),'RockdevOfflinePanel');
const RockdevOfflineQueue=deferredWorkflow(async()=>({default:(await import('./RockdevOfflineQueue.js')).RockdevOfflineQueue}),workflowChunkUrl('RockdevOfflineQueue'),'RockdevOfflineQueue');
const ContainerColors=deferredWorkflow(async()=>({default:(await import('./ContainerColors.js')).ContainerColors}),workflowChunkUrl('ContainerColors'),'ContainerColors');
const GroupingDistances=deferredWorkflow(async()=>({default:(await import('./GroupingDistances.js')).GroupingDistances}),workflowChunkUrl('GroupingDistances'),'GroupingDistances');
const DiscoveryProgressPanel=deferredWorkflow(async()=>({default:(await import('./DiscoveryProgressPanel.js')).DiscoveryProgressPanel}),workflowChunkUrl('DiscoveryProgressPanel'),'DiscoveryProgressPanel');
const ScanningDatasetsAdminPanel=deferredWorkflow(async()=>({default:(await import('./ScanningDatasetsAdminPanel.js')).ScanningDatasetsAdminPanel}),workflowChunkUrl('ScanningDatasetsAdminPanel'),'ScanningDatasetsAdminPanel');
const DgtAcquisitionPanel=deferredWorkflow(async()=>({default:(await import('./DgtAcquisitionPanel.js')).DgtAcquisitionPanel}),workflowChunkUrl('DgtAcquisitionPanel'),'DgtAcquisitionPanel');
const ProviderAccountsPanel=deferredWorkflow(async()=>({default:(await import('./ProviderAccountsPanel.js')).ProviderAccountsPanel}),workflowChunkUrl('ProviderAccountsPanel'),'ProviderAccountsPanel');
const NationalDetectorAdminPanel=deferredWorkflow(async()=>({default:(await import('./NationalDetectorAdminPanel.js')).NationalDetectorAdminPanel}),workflowChunkUrl('NationalDetectorAdminPanel'),'NationalDetectorAdminPanel');

type CanvasMapTool = "BROWSE" | "PLACE_MARKER" | "ELEVATION" | "PROFILE" | "INSPECT" | "SCAN_CELLS";

interface CreateFields {
  featureKind?:"BOULDER";
  /** A climbing place is a boulder or a cliff (one Add climbing place, user 2026-11-12). */
  kind: CreatablePlaceKind|'CLIFF';
  routeKinds?: CliffRouteKind[];
  name?: string;
  parentPlaceId?: string;
  notes?: string;
  unlocated?: boolean;
  longitude: number;
  latitude: number;
  radiusMetres?: number;
  /** What a scouting area searches for (user, 2026-11-12). */
  searchTarget?: "BOULDERS" | "CLIFFS";
}

interface TransitionFields {
  state: NativeLifecycle;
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
const VIEWPORT_SETTLE_MS=200;
export function RockdevWorkspace(props: RockdevWorkspaceProps) {
  return <PhotoUploadsProvider><RockdevWorkspaceBody {...props}/></PhotoUploadsProvider>;
}
function RockdevWorkspaceBody({active=true,drawpileClientOrigin,drawpileConfigurationError,catalogReviewUrlTemplate,catalogReviewConfigurationError,onBootstrap}:RockdevWorkspaceProps) {
  const {t,dateLocale,tm,language}=useLanguage(),explorerT=useExplorerLanguage().t;
  const [workspace,setWorkspace]=useState<TaskWorkspace>(()=>initialLocation().workspace);
  const discoveryNavigation=useDiscoveryNavigation();
  const [opportunitySources,setOpportunitySources]=useState<string[]>(()=>new URL(window.location.href).searchParams.get('discoverySources')?.split(',').filter(Boolean)??[]);
  const changeOpportunitySources=(keys:string[])=>{setOpportunitySources(keys);const url=new URL(window.location.href);
    if(keys.length)url.searchParams.set('discoverySources',keys.join(','));else url.searchParams.delete('discoverySources');window.history.replaceState(window.history.state,'',url);};
  useEffect(()=>{const pop=()=>setOpportunitySources(new URL(window.location.href).searchParams.get('discoverySources')?.split(',').filter(Boolean)??[]);
    window.addEventListener('popstate',pop);return()=>window.removeEventListener('popstate',pop);},[]);
  const lidarOnly=opportunitySources.length===1&&opportunitySources[0]==='LIDAR_SCANNER';

  // One task surface at a time sits above exploration: Offline, My work or Preferences.
  const [taskPanel,setTaskPanel]=useState<TaskPanel|undefined>(()=>taskPanelFor(initialLocation().panel));
  const [importsLocation,setImportsLocation]=useState<ImportsLocation>(()=>initialLocation().imports??{});
  const offlinePanelOpen=taskPanel!==undefined;
  const [mainView,setMainView]=useState<MainView>(()=>initialLocation().view);
  const [browseVisited,setBrowseVisited]=useState(()=>initialLocation().view==='browse');
  useEffect(()=>{if(mainView==='browse')setBrowseVisited(true);},[mainView]);
  const explorationOrigin=useRef<{view:MainView;trigger:HTMLElement|null}>({view:workspaceReturnView(window.history.state,initialLocation().view),trigger:null});
  const [placeTab,setPlaceTab]=useState(()=>initialLocation().tab);
  // The section the record shows (Rockexplorer 2.7.0: a requested one it has, else its first), for the map's access context.
  const [shownSection,setShownSection]=useState<RecordSection>();
  const [placeAction,setPlaceAction]=useState<'sync'|'rockdb'>();
  useEffect(()=>{if(placeTab==='sync'||placeTab==='rockdb'){setPlaceAction(placeTab);setPlaceTab(undefined);}},[placeTab]);
  const [accessCameraRequest,setAccessCameraRequest]=useState<{placeId:string;key:string}>();
  const [legendOpen,setLegendOpen]=useState(()=>readMapControlPreferences(mapControlSessionStorage(),window.matchMedia(COMPACT_WORKSPACE_QUERY).matches).open);
  const [mapKeyOpen,setMapKeyOpen]=useState(false);
  // Layers and Legend are separate floating panels; only one is open at a time.
  const changeLegendOpen=useCallback((open:boolean)=>{setLegendOpen(open);writeMapControlPreferences(mapControlSessionStorage(),{open});if(open)setMapKeyOpen(false);},[]);
  const changeMapKeyOpen=useCallback((open:boolean)=>{setMapKeyOpen(open);if(open){setLegendOpen(false);writeMapControlPreferences(mapControlSessionStorage(),{open:false});}},[]);
  const [creditContainer,setCreditContainer]=useState<HTMLDivElement|null>(null);
  const [query, setQuery] = useState(()=>initialLocation().query??'');
  const [inventoryKind,setInventoryKind]=useState<BrowseKind|undefined>(()=>initialLocation().kind);
  const [inventoryLifecycle,setInventoryLifecycle]=useState<BrowseStage|undefined>(()=>initialLocation().stage);
  const [includeArchived,setIncludeArchived]=useState(()=>['ARCHIVED','ALL'].includes(initialLocation().browseArchive??''));
  const [browseMode,setBrowseMode]=useState<BrowseMode>(()=>initialLocation().browseMode??'tree');
  const [browseSort,setBrowseSort]=useState<BrowseSort>(()=>initialLocation().browseSort??'path');
  const [browseArchive,setBrowseArchive]=useState<BrowseArchive>(()=>initialLocation().browseArchive??'ACTIVE');
  const [browseBoulder,setBrowseBoulder]=useState<string|undefined>(()=>initialLocation().boulder);
  const [quickFeed,setQuickFeed]=useState<'needs-photos'|'incomplete-topos'>();
  const [characteristicFilters,setCharacteristicFilters]=useState<CharacteristicFilterQueryV2>(()=>initialLocation().characteristics??[]);
  const unavailableOfflineFilter=characteristicFiltersRequireRemoteSubjects(characteristicFilters)||browseArchive!=='ACTIVE';
  const [selectedPlaceRecord,setSelectedPlaceRecord]=useState<RockdevPlaceV5>();
  // A record opens framed where the owner places it (2.8.2, the rule RockDB uses): a climb on its rock (climbs carry no
  // geometry of their own; the rock's owner record does, a cliff as well as a boulder), anything else on its own extent or
  // geometry: parkings, approaches and cliffs are not Rockdev places, so the place API has no point for them.
  const climbIds=useRef(new Set<string>()),[recordFrame,setRecordFrame]=useState<{id:string;location?:GeoJSON.Geometry|undefined;node?:Extract<AncestorFrame,{node:unknown}>['node']|undefined}>();
  // A selected parking is marked on the map as RockDB marks it (e7, 11-21), even when no live sector's access lists it (its
  // sectors archived): only the selected one, never added to the general parking layer.
  const [sourceAssessments,setSourceAssessments]=useState<{id:string;items:PendingSourceAssessment[]}>();
  const [cliffPlacement,setCliffPlacement]=useState<{routeId:string;cliffName:string;mark:NonNullable<ReturnType<typeof fieldVerification>>;nameMark?:ReturnType<typeof fieldVerification>}>();
  const frameObservation=useRef(0);
  const [selectedParking,setSelectedParking]=useState<WorkspaceAccessOverlay['parkings'][number]>();
  const onCanonicalView=useCallback((view:RecordViewV2,item?:ClimbingExplorerItem)=>{
    const record=view.record,observation=++frameObservation.current,frame=(location:GeoJSON.Geometry|undefined)=>{
      if(location&&observation===frameObservation.current)setRecordFrame(current=>current?.id===record.id?current:{id:record.id,location});};
    // A record nothing places (core 2.9.0 "Por localizar"; e7 for the user, 2026-11-21) opens on its nearest located ancestor,
    // never at world zoom and with no pin: a rock by its geometry, a container by its own opening rule (ancestorFrame).
    const nearest=async(ids:readonly string[])=>{for(const id of ids){const found=ancestorFrame(await loadClimbingAttribution(id).catch(()=>undefined));
      if(observation!==frameObservation.current)return;
      if(!found)continue;if('geometry' in found)frame(found.geometry);
      else setRecordFrame(current=>current?.id===record.id?current:{id:record.id,node:found.node});return;}};
    const assessments=sourceAssessmentPending(record,view.ancestors);
    setSourceAssessments({id:record.id,items:assessments});
    const markedPlacement=fieldVerification(record,'climb','rockId');
    const cliff=markedPlacement&&record.parentId===record.climb?.rockId?view.ancestors.find(a=>a.id===record.parentId&&a.kind==='CLIFF'):undefined;
    const cliffNameVerification=cliff&&'verification' in cliff?VerificationSchema.safeParse(cliff.verification).data:undefined;
    setCliffPlacement(cliff&&markedPlacement?{routeId:record.id,cliffName:cliff.name,mark:markedPlacement,
      nameMark:fieldVerification({verification:cliffNameVerification},'name')}:undefined);
    const upward=[...view.ancestors].reverse().filter(ancestor=>!['ROUTE','PITCH'].includes(ancestor.kind)&&
      !(markedPlacement&&ancestor.id===record.climb?.rockId)).map(ancestor=>ancestor.id);
    if(record.kind==='PARKING')setSelectedParking(selectedParkingMarker(view,item));
    if(!['PROBLEM','ROUTE','PITCH'].includes(record.kind)){if(OWNER_FRAMED_KINDS.has(record.kind))frame(ownerFrameGeometry(item));
      // A rock or container the owner places keeps the hierarchy's framing (Mastodonte, Placa Central); only one nothing places walks up.
      else if(item&&!ownerPlacesItself(item))void nearest(upward);
      return;}
    climbIds.current.add(record.id);
    if(markedPlacement||assessments.some(p=>p.element==='location'))setRecordFrame(current=>current?.id===record.id?undefined:current);
    // A climb frames its rock (2.8.2); with no placed rock (a sector's own climb), the nearest located container.
    void nearest(upward);
  },[]);
  const [selectedAncestorChain,setSelectedAncestorChain]=useState<{placeId:string;name:string;kind:RockdevPlaceKind;lifecycle:RockdevPlaceLifecycle}[]>([]);
  const [placeCollaborators,setPlaceCollaborators]=useState<{actor_user_id:string;field_key:string}[]>([]);
  const [collaboratorLabels,setCollaboratorLabels]=useState<Map<string,string>>(new Map());
  const [placeActivity,setPlaceActivity]=useState<string[]>([]);
  const [collaborationUnavailable,setCollaborationUnavailable]=useState<string>();
  const [selectedPlaceLoading,setSelectedPlaceLoading]=useState(false);
  const [selectedPlaceError,setSelectedPlaceError]=useState<string>();
  const [positionTarget,setPositionTarget]=useState<Extract<RockdevPlaceV5,{kind:"BOULDER"}>>();
  const [positionOpen,setPositionOpen]=useState(false);
  const [positionMap,setPositionMap]=useState<WorkspaceMapEditing>();
  // Map-first cliffs and routes: the placement panel, and one-point picks asked by the route editor (route start, belays).
  const [ropedPlace,setRopedPlace]=useState<RopedPlaceIntent>(),[ropedPlaceMap,setRopedPlaceMap]=useState<WorkspaceMapEditing>();
  const [ropedPick,setRopedPick]=useState<{label:string;resolve:(coordinate?:[number,number])=>void}>(),[ropedEditId,setRopedEditId]=useState<string>();
  const ropedMapPick=useCallback<RopedMapPick>(label=>new Promise(resolve=>setRopedPick({label,resolve})),[]);
  const ropedPickMap=useMemo<WorkspaceMapEditing|undefined>(()=>ropedPick?{coordinatePicking:true,
    onCoordinatePick:(longitude,latitude)=>{ropedPick.resolve([longitude,latitude]);setRopedPick(undefined);}}:undefined,[ropedPick]);
  const [sketchCluster,setSketchCluster]=useState<SketchClusterIntent>();
  // The sketch correction lives only while the position surface is open; leaving it by any route discards the preview.
  useEffect(()=>{if(!positionOpen)setSketchCluster(undefined);},[positionOpen]);
  const [geometryMap,setGeometryMap]=useState<WorkspaceMapEditing>();
  const [accessMap,setAccessMap]=useState<WorkspaceMapEditing>();
  const [trailMap,setTrailMap]=useState<WorkspaceMapEditing>();
  const [geometryIntent,setGeometryIntent]=useState<ContainerGeometryIntent>();
  const [geometryOpen,setGeometryOpen]=useState(false);
  function showGeometryDraft(){panelNavigation.current.openPanel('geometry',{keepSelection:true,next:{geometryOpen:true}});setTaskPanel(undefined);setMainView('map');setPositionOpen(false);setCreateOpen(false);setGeometryOpen(true);}
  function showPositionDraft(){panelNavigation.current.openPanel('position',{keepSelection:true,next:{positionOpen:true}});setTaskPanel(undefined);setMainView('map');setGeometryOpen(false);setCreateOpen(false);setPositionOpen(true);}
  const [view, setView] = useState<WorkspaceView>("MAP");
  const [detailsOpen, setDetailsOpen] = useState(!!initialLocation().place);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [bootstrap, setBootstrap] = useState<RockdevBootstrapV5>();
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
  const loadedLanguage=useRef(language);
  useEffect(()=>{if(loadedLanguage.current!==language){loadedLanguage.current=language;refreshPlaces();}},[language,refreshPlaces]);
  const [facilityEditor,setFacilityEditor]=useState<{id?:string;coordinate?:[number,number]}>();
  const [createOpen, setCreateOpen] = useState(false);
  const [createMutationId, setCreateMutationId] = useState<string>();
  const [proposalMethod,setProposalMethod]=useState<'coordinates'|'map'|'photo'|'location'>('map');
  const [positionLocating,setPositionLocating]=useState(false);
  const photoImportGeneration=useRef(0),proposalPhotoAttachment=useRef<{key:string;id:string}|undefined>(undefined);
  const [photoGps,setPhotoGps]=useState<[number,number]>(),[pendingPhotoGps,setPendingPhotoGps]=useState<[number,number]>();
  const [photoImportNotice,setPhotoImportNotice]=useState<string>(),[photoImportBusy,setPhotoImportBusy]=useState(false);
  const manualPhotosKey=manualPhotoKey(createMutationId??'new');
  const {queue:photoUploads,draft:manualPhotos}=usePhotoUploads(manualPhotosKey);
  const [createdInline,setCreatedInline]=useState<Pick<RockdevPlaceV4,'placeId'|'name'|'kind'>>();
  // A cliff placed from My location keeps the fix's accuracy, as the map editor did; a moved point is manual.
  const locationFix=useRef<{coordinate:[number,number];accuracy:number;observedAt:string}|undefined>(undefined);
  const cliffSave=useRef<{key:string;mutationId:string}|undefined>(undefined);
  const [queuedInline,setQueuedInline]=useState<{batchId:string;name:string;featureId:string}>();
  const [createParentContextId, setCreateParentContextId] = useState<string>();
  const [parentCandidates, setParentCandidates] = useState<RockdevParentCandidatesResponse>();
  const [parentCandidatesLoading, setParentCandidatesLoading] = useState(false);
  const [parentCandidatesError, setParentCandidatesError] = useState<string>();
  const [transitionPlaceRecord, setTransitionPlaceRecord] = useState<RockdevPlaceV4>();
  const [transitionMutationId, setTransitionMutationId] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [pendingOnly,setPendingOnly]=useState(false);
  const creating = useRef(false);
  const [createForm] = Form.useForm<CreateFields>();
  const [transitionForm] = Form.useForm<TransitionFields>();
  const transitionTarget=Form.useWatch('state',transitionForm);
  const [viewport, setViewport] = useState<RockdevMapViewport>();
  const [placeFeed, setPlaceFeed] = useState<RockdevPlaceFeedResponse>();
  const [placeFeedError, setPlaceFeedError] = useState<string>();
  const [selectedPlaceId, setSelectedPlaceId] = useState<string|undefined>(()=>initialLocation().place);
  const selectedPlaceIdRef=useRef(selectedPlaceId);selectedPlaceIdRef.current=selectedPlaceId;
  // What the side panel shows beneath its current surface: opening pushes, Back pops, Close clears.
  const [panelStack,setPanelStack]=useState<PanelSnapshot[]>(()=>panelStackFromLocation(initialLocation()));
  const panelStackRef=useRef(panelStack);
  const panelSnapshotRef=useRef<PanelSnapshot>(HOME_PANEL);
  const [offlineQueueOpen,setOfflineQueueOpen]=useState(false);
  const [selectionRevision,setSelectionRevision]=useState(0);
  const [pendingPlaceExploreId,setPendingPlaceExploreId]=useState<string|undefined>(()=>initialLocation().place);
  const [exploreNode,setExploreNode]=useState<import('@topomare/rockexplorer').MapViewProps['exploreNode']>();
  const [mapHits,setMapHits]=useState<MapHitCollection>();
  const [mapHitDetail,setMapHitDetail]=useState<MapHit>();
  const [highlightedHit,setHighlightedHit]=useState<MapHit>();
  const mapHitPlaces=useRef<readonly RockdevPlaceV4[]>([]);
  const [footprintFocusRevision,setFootprintFocusRevision]=useState(0);
  const [renamePlaceRecord, setRenamePlaceRecord] = useState<RockdevPlaceV4>();
  const [transitionCapability, setTransitionCapability] = useState<RockdevPlaceActionCapability>();
  const [actionStatus, setActionStatus] = useState<string>();
  const [deletePlaceRecord, setDeletePlaceRecord] = useState<RockdevPlaceV4>();
  const [deleteMutationId, setDeleteMutationId] = useState<string>();
  const [placeCorrectionBusy, setPlaceCorrectionBusy] = useState(false);
  const [mapCatalog, setMapCatalog] = useState<RockdevCurrentMapCatalog>();
  const [mapCatalogError, setMapCatalogError] = useState<string>();
  const [compactLayout,setCompactLayout]=useState(isCompactWorkspace);
  const [panelOpen,setPanelOpen]=useState(()=>Boolean(initialLocation().panel||initialLocation().place||initialLocation().candidate));
  const [sheetDetent,setSheetDetent]=useState<SheetDetent>(()=>initialLocation().place||initialLocation().candidate?'intermediate':initialLocation().panel?'near-full':'closed');
  const [mobileSearchOpen,setMobileSearchOpen]=useState(false);
  const [mobileNavigationTarget,setMobileNavigationTarget]=useState<HTMLElement|null>(null);
  const [mobileMenuTarget,setMobileMenuTarget]=useState<HTMLElement|null>(null);
  const [filtersOpen,setFiltersOpen]=useState(false);
  const mapWorkspace=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const query=window.matchMedia(compactWorkspaceQuery);
    const change=()=>setCompactLayout(query.matches);
    change();query.addEventListener('change',change);return()=>query.removeEventListener('change',change);
  },[]);
  useEffect(()=>{
    setMobileNavigationTarget(document.getElementById('app-shell-mobile-navigation'));
    setMobileMenuTarget(document.getElementById('app-shell-leading'));
  },[]);
  const [mapContext,setMapContext]=useState<MapContextPoint>();
  const [detailsCoordinate,setDetailsCoordinate]=useState<MapCoordinate>(),[detailsRetry,setDetailsRetry]=useState(0);
  const [distancePoints,setDistancePoints]=useState<MapCoordinate[]>([]),[measuring,setMeasuring]=useState(false);
  const [inspectingPoint,setInspectingPoint]=useState(false);
  useEffect(()=>{if(!inspectingPoint)return;const cancel=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();setInspectingPoint(false);}};
    window.addEventListener('keydown',cancel,true);return()=>window.removeEventListener('keydown',cancel,true);},[inspectingPoint]);
  useEffect(()=>{if(!measuring)return;const finish=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();setMeasuring(false);}};
    window.addEventListener('keydown',finish,true);return()=>window.removeEventListener('keydown',finish,true);},[measuring]);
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
  const [mapAppearance,setMapAppearance]=useState(()=>readMapAppearance(browserLocalStorage()));
  useEffect(()=>{try{localStorage.setItem(MAP_APPEARANCE_KEY,JSON.stringify(mapAppearance));}catch{/* Optional preferences. */}},[mapAppearance]);
  // Keep transparent OSM overlays independent from imagery.
  const displayMapCatalog=useMemo(()=>mapCatalog?workspaceDisplayCatalog(mapCatalog):undefined,[mapCatalog]);
  const osmTrails=useMemo(()=>mapCatalog?.sources.filter(s=>s.role==='TRAIL_OVERLAY'||'outdoorContract' in s).map(s=>s.sourceId)??[],[mapCatalog]);
  // POIs come from the Protomaps background or from the outdoor style's own pictograms.
  const osmPoisAvailable=mapCatalog?.sources.some(s=>s.kind==='VECTOR_PMTILES'&&(s.vectorSchema==='PROTOMAPS'||'outdoorContract' in s))??false;
  const [viewMode, setViewMode] = useState<MapViewMode>("DGT_2D");

  const [cesiumLoading, setCesiumLoading] = useState(false);
  const [cesiumError, setCesiumError] = useState<string>();
  // The error also marks that 3D should retry on the next toggle, so only its notice times out.
  const [cesiumNoticeExpired,setCesiumNoticeExpired]=useState(false);
  useEffect(()=>{setCesiumNoticeExpired(false);if(!cesiumError)return;
    const timer=setTimeout(()=>setCesiumNoticeExpired(true),10_000);return()=>clearTimeout(timer);},[cesiumError]);
  const [cesiumAttempt, setCesiumAttempt] = useState(0);
  const [mapAdmissions,setMapAdmissions]=useState<Partial<Record<Map3DProvider,boolean>>>({});
  const last3DProvider=useRef<Map3DProvider>('cesium-ion');
  const map3DConfiguration=useMap3DConfiguration();
  const cesiumConfiguration=map3DConfiguration.value?.providers.find(p=>p.provider==='cesium-ion');
  const googleConfiguration=map3DConfiguration.value?.providers.find(p=>p.provider==='google-maps');
  const recordMapAdmission=useCallback((provider:Map3DProvider,admitted:boolean)=>{
    setMapAdmissions(current=>current[provider]===admitted?current:{...current,[provider]:admitted});
  },[]);
  const [geographicSelection, setGeographicSelection] = useState<GeographicEntry>();
  const [geographicLocateRevision, setGeographicLocateRevision] = useState(0);
  const [terrainTool, setTerrainTool] = useState<TerrainTool>("NONE");
  const [terrainMeasurement, setTerrainMeasurement] = useState<TerrainMeasurement>();
  const [canvasTool, setCanvasTool] = useState<CanvasMapTool>("BROWSE");


  const [draftMarker, setDraftMarker] = useState<[number, number]>();
  const [searchRadiusPreview,setSearchRadiusPreview]=useState<number>();
  const [trailFacts, setTrailFacts] = useState<TrailSegmentFacts>();
  const [portablePackRevision, setPortablePackRevision] = useState<string>();
  const [detectorStatus, setDetectorStatus] = useState<DiscoveryStatus>();
  const [detectorCandidates, setDetectorCandidates] = useState<DiscoveryMapMarker[]>([]);
  // Layer visibility is a user choice, independent of the optional global summary.
  const [scannerHistory,setScannerHistory]=useState<DiscoveryScannerHistory>();
  const scannerHistoryRevision=useRef<string|null|undefined>(undefined);
  const [scannerHistoryError,setScannerHistoryError]=useState<string>();
  const [scannerRevisions,setScannerRevisions]=useState<string[]>();
  const changeScannerRevisions=(ids:string[]|undefined)=>{setScannerRevisions(ids);setDetectorCandidates([]);};
  const [detectorMinimumScore, setDetectorMinimumScore] = useState(0);
  const [visibleVectorKinds,setVisibleVectorKinds]=useState<MapVectorKind[]>(()=>[...mapVectorKinds]);
  const [visibleVectorStages,setVisibleVectorStages]=useState<MapVectorStage[]>(()=>[...defaultMapVectorStages]);
  const [showBustedSearchAreas,setShowBustedSearchAreas]=useState(false);
  const [showBustedOpportunities,setShowBustedOpportunities]=useState(false);
  const includeBusted=showBustedSearchAreas;
  const mapIncludeBusted=includeBusted||showBustedSearchAreas;
  const changeVisibleVectorStages=useCallback((stages:MapVectorStage[])=>{
    setVisibleVectorStages(stages);

  },[]);
  const changeInventoryLifecycle=(stage:typeof inventoryLifecycle)=>{
    setInventoryLifecycle(stage);

  };
  const [detectorExcluded, setDetectorExcluded] = useState(false);
  const [discoveryLocate, setDiscoveryLocate] = useState<{coordinate:[number,number];revision:number}>();
  const searchLocateRequest=useRef(0);
  const [mapRevealRevision,setMapRevealRevision]=useState(0);
  const [selectedDetectorCandidateId,setSelectedDetectorCandidateId]=useState<string|undefined>(()=>initialLocation().candidate);
  const [detectorDetailsError,setDetectorDetailsError]=useState<string>();
  const [detectorLoading,setDetectorLoading]=useState(false);
  const [detectorTruncated,setDetectorTruncated]=useState(false);
  const [discoverySummaryState,setDiscoverySummaryState]=useState<{filters:string;summary:import('@topomare/rockdev-contracts').DiscoveryMapSummary}>();
  const detectorSnapshot=useRef({candidates:detectorCandidates,truncated:detectorTruncated});
  detectorSnapshot.current={candidates:detectorCandidates,truncated:detectorTruncated};
  const [imageryRefresh,setImageryRefresh]=useState(0);
  const refreshImagery=useCallback(()=>setImageryRefresh(n=>n+1),[]);
  const [selectedDetectorCandidate, setSelectedDetectorCandidate] = useState<DiscoveryCandidate>();
  const [detectorDetailsOpen, setDetectorDetailsOpen] = useState(!!initialLocation().candidate);
  const [detectorError, setDetectorError] = useState<string>();
  const [detectorStatusError, setDetectorStatusError] = useState<string>();
  const [detectorReloadVersion, setDetectorReloadVersion] = useState(0);
  const offline = useRockdevOffline();
  const [authoringOpen,setAuthoringOpen]=useState(false);
  const [shownPanel,setShownPanel]=useState<{host:string;title:string;isHost:boolean}>();
  useEffect(()=>setAuthoringOpen(false),[selectedPlaceId]);
  const transitionPublication=usePublicationStatus(transitionPlaceRecord?.placeId,offline.online);
  const containerAppearance=useContainerColors(offline.online);
  const storedOfflineWorkspace=offline.snapshot?.workspace;
  const currentOfflineWorkspace=storedOfflineWorkspace?.schemaVersion===8||storedOfflineWorkspace?.schemaVersion===9||
    (storedOfflineWorkspace?.schemaVersion===11||(storedOfflineWorkspace?.schemaVersion===12||storedOfflineWorkspace?.schemaVersion===13||
      (storedOfflineWorkspace?.schemaVersion===14||(storedOfflineWorkspace?.schemaVersion===15||storedOfflineWorkspace?.schemaVersion===16))))
    ? storedOfflineWorkspace:undefined;
  const location=useMapLocation(active&&mainView==='map',offline.actorId);
  const navigation=useNavigation(offline.online,offline.actorId,location.source);
  const navigationAvailable=(mapCatalog?.schemaVersion===5||mapCatalog?.schemaVersion===6)&&mapCatalog.navigationEnabled;
  const route=useRouteTool(navigation,{available:navigationAvailable,active:active&&mainView==='map'});
  // Phones have room for one floating map panel: Route, Layers and Legend replace each other.
  // Each effect reacts only to its own panel opening, so opening one never closes both.
  useEffect(()=>{if(route.open&&compactLayout){setLegendOpen(false);setMapKeyOpen(false);}},[route.open]);
  useEffect(()=>{if((legendOpen||mapKeyOpen)&&compactLayout)route.setOpen(false);},[legendOpen,mapKeyOpen]);
  // Measure, Inspect and the route planner share the top-left map corner; only active guidance stays beside a tool.
  useEffect(()=>{if(measuring||inspectingPoint)route.giveWay();},[measuring,inspectingPoint]);
  useEffect(()=>{if(route.open){setMeasuring(false);setInspectingPoint(false);}},[route.open]);
  const poiPreferences=useMapPreferences(offline.actorId,offline.online);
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
  // Workspace defaults apply only until the user chooses. Selection
  // tools and incoming progress must never overwrite that choice.
  const scanCoverageVisible=scanCoveragePreference??(workspace==='discovery');
  useEffect(()=>{if(scanCoveragePreference===undefined)return;
    try{localStorage.setItem(scanCoverageStorageKey,String(scanCoveragePreference));}catch{/* Keep the in-memory choice if storage is unavailable. */}
  },[scanCoveragePreference]);
  const [coverageMode,setCoverageMode]=useState<DiscoveryCoverageMode>('LIDAR');
  const [coverageOpacity,setCoverageOpacity]=useState(1);
  const discoveryStatusActive=active&&workspace==='discovery'&&['overview','activity'].includes(discoveryNavigation.view);
  const discoveryProgress=useDiscoveryProgress(offline.online,discoveryStatusActive,viewport,scanCoverageVisible||discoveryStatusActive,active&&(mainView==='map'||discoveryStatusActive));
  const discoverySources=useDiscoverySources(offline.online,active&&(workspace==='discovery'||mapKeyOpen));
  const sourceSnapshotSignature=discoverySources.value?.sources.map(s=>s.key+':'+s.revision+':'+(s.activeSnapshot?.id??'')).join('|');
  const previousSourceSnapshot=useRef<string|undefined>(undefined);
  useEffect(()=>{if(sourceSnapshotSignature&&previousSourceSnapshot.current&&sourceSnapshotSignature!==previousSourceSnapshot.current){setDetectorReloadVersion(v=>v+1);setReloadVersion(v=>v+1);}
    previousSourceSnapshot.current=sourceSnapshotSignature;},[sourceSnapshotSignature]);
  const [rasterSource,setRasterSource]=useState<string>();
  const [rasterTileError,setRasterTileError]=useState<string>();
  const raster=useMapLayers(offline.online,viewport,rasterSource,mapCatalog);
  const [pickingObjects,setPickingObjects]=useState(false),[objectCoordinate,setObjectCoordinate]=useState<{point:[number,number];revision:number;input?:MapPickInput}>();
  const thematic=useThematicLayers(offline.online,active&&mainView==='map',viewport,bootstrap?.capabilities.canAdmin===true,pickingObjects,{threeD:viewMode!=='DGT_2D',rockTypes:raster.rockTypes});
  const authoredTrails=useAuthoredTrails(active&&mainView==='map',viewport,initialLocation().panel==='paths');
  const [pathWorkspaceView,setPathWorkspaceView]=useState<'trails'|'approaches'>(()=>initialLocation().pathView??'trails');
  const [osmIntent,setOsmIntent]=useState<OsmIntent>();
  const setSharedPathMap=useCallback((value:WorkspaceMapEditing|undefined)=>setAccessMap(authoredTrails.open&&pathWorkspaceView==='approaches'?value:undefined),[authoredTrails.open,pathWorkspaceView]);
  useEffect(()=>{if(!authoredTrails.open||pathWorkspaceView!=='approaches')setAccessMap(undefined);},[authoredTrails.open,pathWorkspaceView]);
  const canEditTrails=offline.online?bootstrap?.capabilities.canCurate===true:authoredTrails.canCapture;
  useEffect(()=>{if(window.location.pathname==='/osm-callback')setTaskPanel('osm');},[]);
  const officialRoutes=useAuthorityRoutes(mapCatalog,offline.online,active&&mainView==='map',viewport,portablePackRevision);
  const geologyRevision=thematic.layers.find(layer=>layer.key==='geology.rock-types')?.geologyRevision??undefined;
  const [objectPreview,setObjectPreview]=useState<OverlayObjectPreview>();
  const thematicFeatures=useMemo(()=>[...thematic.features,...officialRoutes.features,...authoredTrails.features,...overlayPreviewFeatures(objectPreview),...distanceFeatures(distancePoints),
    ...(detailsCoordinate?[{key:'coordinate-details',name:'Selected coordinates',geometry:{type:'Point' as const,coordinates:detailsCoordinate},color:'#2563eb',opacity:1,highlight:false}]:[])],
    [thematic.features,officialRoutes.features,authoredTrails.features,objectPreview,distancePoints,detailsCoordinate]);
  useEffect(()=>{if(workspace!=='discovery'||canvasTool!=='BROWSE')setPickingObjects(false);},[workspace,canvasTool]);
  useEffect(()=>{if(!detailsCoordinate)return;
    setContextGeology(undefined);setContextGeologyError(undefined);setContextGeologyLoading(false);
    if(offline.online)return;
    const controller=new AbortController();setContextGeologyLoading(true);
    void Promise.resolve().then(()=>inspectOfflineCartas([detailsCoordinate]))
      .then(result=>{if(!controller.signal.aborted)setContextGeology(result);})
      .catch(error=>{if(!controller.signal.aborted)setContextGeologyError(error instanceof Error?error.message:'Geological context unavailable');})
      .finally(()=>{if(!controller.signal.aborted)setContextGeologyLoading(false);});return()=>controller.abort();
  },[detailsCoordinate,offline.online]);
  useEffect(()=>{if(!detailsCoordinate)return;
    setPointGeology(current=>current?.coordinate.join(',')===detailsCoordinate.join(',')?current:undefined);setPointGeologyError(undefined);setPointGeologyLoading(false);
    const controller=new AbortController();setPointGeologyLoading(true);
    void (async()=>offline.online?loadGeologyContext([detailsCoordinate],controller.signal,undefined,geologyRevision):readOfflineGeology([detailsCoordinate]))()
      .then(result=>{if(!controller.signal.aborted)setPointGeology(current=>offline.online||result.samples[0]?.units.length||current?.coordinate.join(',')!==detailsCoordinate.join(',')?result.samples[0]:current);})
      .catch(error=>{if(!controller.signal.aborted)setPointGeologyError(error instanceof Error?error.message:'Mapped unit unavailable');})
      .finally(()=>{if(!controller.signal.aborted)setPointGeologyLoading(false);});return()=>controller.abort();
  },[detailsCoordinate,offline.online,geologyRevision,detailsRetry]);
  useEffect(()=>{outlineRequest.current++;setGeologyOutline(undefined);},[detailsCoordinate]);
  useEffect(()=>{if(canvasTool!=='BROWSE'||pickingObjects){setMeasuring(false);setInspectingPoint(false);}},[canvasTool,pickingObjects]);
  const selectingScanCells=canvasTool==='SCAN_CELLS';
  const setSelectingScanCells=(enabled:boolean)=>{if(enabled)setMainView('map');setCanvasTool(enabled?'SCAN_CELLS':'BROWSE');setTerrainTool('NONE');};
  useEffect(()=>{setTerrainTool(canvasTool==='ELEVATION'||canvasTool==='PROFILE'?canvasTool:'NONE');
    if(canvasTool!=='INSPECT')raster.setInspectLayer(undefined);},[canvasTool]);
  useEffect(()=>{if(createOpen||positionOpen||geometryOpen){setCanvasTool('BROWSE');setTerrainTool('NONE');if(compactLayout)setLegendOpen(false);}},[createOpen,positionOpen,geometryOpen,compactLayout]);
  const [adminSections,setAdminSections]=useState<string[]>(()=>[initialLocation().adminView??'providers']);
  const [activityVisited,setActivityVisited]=useState(false);
  useEffect(()=>{if(workspace==='discovery'&&discoveryNavigation.view==='activity')setActivityVisited(true);},[workspace,discoveryNavigation.view]);
  const [scansVisited,setScansVisited]=useState(workspace==='discovery'&&discoveryNavigation.view==='scans');
  useEffect(()=>{if(workspace==='discovery'&&discoveryNavigation.view==='scans')setScansVisited(true);},[workspace,discoveryNavigation.view]);
  const mapReady=useExplorerReady(mainView!=='map'||workspace!=='places'||!!selectedDetectorCandidateId);
  const [adminVisited,setAdminVisited]=useState(workspace==='administration');
  useEffect(()=>{if(workspace==='administration')setAdminVisited(true);},[workspace]);
  useEffect(()=>{const pop=()=>{const next=initialLocation();setImportsLocation(next.imports??{});setTaskPanel(taskPanelFor(next.panel));setWorkspace(next.workspace);setMainView(next.view);setPlaceTab(next.tab);
    authoredTrails.setOpen(next.panel==='paths');setPathWorkspaceView(next.pathView??'trails');setAdminSections([next.adminView??'providers']);
    setPendingPlaceExploreId(undefined);setExploreNode(undefined);setDetailsCoordinate(undefined);setGeographicSelection(undefined);setOfflineQueueOpen(false);
    const stack=panelHistory.get(String(window.history.state?.rockdevPanelStack??''))??[];panelStackRef.current=stack;setPanelStack(stack);
    setCreateOpen(false);setGeometryOpen(false);setPositionOpen(false);setScanDetailsOpen(false);setCanvasTool('BROWSE');
    setQuery(next.query??'');setInventoryKind(next.kind);setInventoryLifecycle(next.stage);setCharacteristicFilters(current=>JSON.stringify(current)===JSON.stringify(next.characteristics??[])?current:next.characteristics??[]);
    explorationOrigin.current={view:workspaceReturnView(window.history.state,next.view),trigger:null};
    setBrowseMode(next.browseMode??'tree');setBrowseSort(next.browseSort??'path');setBrowseArchive(next.browseArchive??'ACTIVE');
    setBrowseBoulder(next.boulder);setIncludeArchived(['ARCHIVED','ALL'].includes(next.browseArchive??''));
    setMapHits(undefined);setMapHitDetail(undefined);setHighlightedHit(undefined);
    setSelectedPlaceId(next.place);setDetailsOpen(!!next.place);setSelectedDetectorCandidateId(next.candidate);setDetectorDetailsOpen(!!next.candidate);
    if(isCompactWorkspace()){
      setLegendOpen(false);
      const nextDetent=next.place||next.candidate?'intermediate':next.panel||next.query?.trim()&&next.view==='map'?'near-full':'closed';setSheetDetent(nextDetent);setPanelOpen(nextDetent!=='closed');
    }else setPanelOpen(Boolean(next.place||next.candidate||next.panel||next.query?.trim()&&next.view==='map'));};
    window.addEventListener('popstate',pop);return()=>window.removeEventListener('popstate',pop);},[]);
  useEffect(()=>{const url=new URL(window.location.href),before=url.search;
    const next=writeWorkspaceLocation(url,{view:mainView,imports:importsLocation,panel:taskPanel??(authoredTrails.open?'paths':workspace==='places'?null:workspace),tab:placeTab,pathView:pathWorkspaceView,adminView:(adminSections[0]??'providers') as AdministrationView,
      place:selectedPlaceId,candidate:selectedDetectorCandidateId,browseMode,browseSort,browseArchive,
      query,kind:inventoryKind,stage:inventoryLifecycle,characteristics:characteristicFilters,
      ...(browseBoulder?{boulder:browseBoulder}:{})});
    // Each history entry remembers the panel stack it was left with, so browser Back restores Back history too.
    const pushed=next.search!==before&&workspaceNavigationChanged(url,next);
    const id=pushed||!window.history.state?.rockdevPanelStack?crypto.randomUUID():String(window.history.state.rockdevPanelStack);
    panelHistory.set(id,panelStack);
    if(next.search!==before||window.history.state?.rockdevPanelStack!==id){
      const state={...window.history.state,rockdevExploration:{version:1,returnView:explorationOrigin.current.view},rockdevPanelStack:id};
      if(pushed)window.history.pushState(state,'',next);
      else window.history.replaceState(state,'',next);
    }
  },[panelStack,mainView,workspace,taskPanel,importsLocation,authoredTrails.open,pathWorkspaceView,adminSections,placeTab,selectedPlaceId,selectedDetectorCandidateId,browseMode,browseSort,browseArchive,browseBoulder,query,inventoryKind,inventoryLifecycle,characteristicFilters]);
  const prioritySelection=usePrioritySelection(offline.online,undefined,workspace==='discovery'&&discoveryNavigation.view==='scans');
  const selectedScanCells=prioritySelection.cells;
  const selectedScanCellIds=useMemo(()=>selectedScanCells.map(c=>c.id),[selectedScanCells]);
  const [selectedScanArea,setSelectedScanArea]=useState<DiscoveryCoverageProperties>();
  const [scanDetailsOpen,setScanDetailsOpen]=useState(false);
  const scanMapSession=useRef<{cells:typeof prioritySelection.cells;sheet:SheetDetent}|undefined>(undefined);
  const scanMapActive=selectingScanCells||pickingObjects;
  const scanMapWasActive=useRef(false);
  useEffect(()=>{
    if(scanMapActive&&!scanMapWasActive.current){
      scanMapSession.current={cells:[...prioritySelection.cells],sheet:scanMapSession.current?.sheet??sheetDetent};
      if(compactLayout){setPanelOpen(true);setSheetDetent('peek');document.getElementById('workspace-context')?.scrollTo({top:0});}
    }else if(!scanMapActive&&scanMapWasActive.current&&scanMapSession.current&&compactLayout){setPanelOpen(true);setSheetDetent('near-full');}
    scanMapWasActive.current=scanMapActive;
  },[scanMapActive,compactLayout,prioritySelection.cells,sheetDetent]);
  // Leaving a Discovery view ends map selection tools, except when a scan-cell selection itself moved there.
  const scanCellNavigation=useRef(false);
  useEffect(()=>{setSelectingScanCells(false);setPickingObjects(false);
    if(scanCellNavigation.current)scanCellNavigation.current=false;else setScanDetailsOpen(false);},[discoveryNavigation.view,workspace]);

  const hasSheetSelection=Boolean(authoredTrails.open||selectedPlaceId||selectedDetectorCandidateId||mapHits||mapHitDetail||scanDetailsOpen);
  const openPanelFull=useCallback(()=>{setPanelOpen(true);setSheetDetent('near-full');},[]);
  const openSelectionCard=useCallback(()=>{setPanelOpen(true);setSheetDetent(compactLayout?'intermediate':'near-full');},[compactLayout]);
  // One surface is shown at a time. Opening something pushes what it covers; Back restores that; Close closes the
  // panel and forgets the history. A mode (Discovery, Administration) stays active beneath what was opened over it.
  const setStack=(next:PanelSnapshot[])=>{panelStackRef.current=next;setPanelStack(next);};
  const clearPanelSurfaces=(keepSelection=false)=>{
    setDetailsCoordinate(undefined);setTaskPanel(undefined);setOfflineQueueOpen(false);
    authoredTrails.setOpen(false);authoredTrails.setEditing(false);
    setMapHits(undefined);setMapHitDetail(undefined);setHighlightedHit(undefined);
    setScanDetailsOpen(false);setCreateOpen(false);setGeometryOpen(false);setPositionOpen(false);setGeographicSelection(undefined);
    setDetailsOpen(false);setDetectorDetailsOpen(false);setPendingPlaceExploreId(undefined);setExploreNode(undefined);
    // Editors and Paths act on the selected place, so they keep it selected.
    if(!keepSelection){setSelectedPlaceId(undefined);setSelectedDetectorCandidateId(undefined);setSelectedDetectorCandidate(undefined);}
  };
  const openPanel=(nextKey:string,{keepSelection=false,next={}}:{keepSelection?:boolean;next?:Partial<PanelSnapshot>}={})=>{
    const current=panelSnapshotRef.current;
    if(!panelStackRef.current.length&&!panelSurface(current))
      explorationOrigin.current={view:mainView,trigger:document.activeElement instanceof HTMLElement?document.activeElement:null};
    setStack(pushPanel(panelStackRef.current,current,nextKey));
    clearPanelSurfaces(keepSelection);
    // Openers that chain in one event (Discovery, then a candidate) see what the first one opened.
    panelSnapshotRef.current={...HOME_PANEL,workspace:current.workspace,discoveryView:current.discoveryView,adminSections:current.adminSections,
      ...(keepSelection?{placeId:current.placeId,placeName:current.placeName,candidateId:current.candidateId,candidate:current.candidate}:{}),...next};
  };
  const restorePanel=(snapshot:PanelSnapshot)=>{
    const current=panelSnapshotRef.current;
    clearPanelSurfaces();setWorkspace(snapshot.workspace);
    if(snapshot.discoveryView&&snapshot.discoveryView!==discoveryNavigation.view)discoveryNavigation.navigate(snapshot.discoveryView as Parameters<typeof discoveryNavigation.navigate>[0]);
    if(snapshot.adminSections)setAdminSections([...snapshot.adminSections]);
    setTaskPanel(snapshot.taskPanel);if(snapshot.imports)setImportsLocation(snapshot.imports);setOfflineQueueOpen(snapshot.queueOpen);setDetailsCoordinate(snapshot.coordinate as MapCoordinate|undefined);
    setSelectedPlaceId(snapshot.placeId);setDetailsOpen(snapshot.detailsOpen);if(snapshot.placeTab)setPlaceTab(snapshot.placeTab as typeof placeTab);
    setSelectedDetectorCandidateId(snapshot.candidateId);setSelectedDetectorCandidate(snapshot.candidate as DiscoveryCandidate|undefined);
    setDetectorDetailsOpen(snapshot.detectorDetailsOpen);setMapHits(snapshot.mapHits);setMapHitDetail(snapshot.mapHitDetail);
    // Leaving a Discovery view closes scan details unless the restored entry is those details.
    if(snapshot.scanDetailsOpen&&(snapshot.workspace!==current.workspace||snapshot.discoveryView!==discoveryNavigation.view))scanCellNavigation.current=true;
    setScanDetailsOpen(snapshot.scanDetailsOpen);setSelectedScanArea(snapshot.scanArea as DiscoveryCoverageProperties|undefined);
    authoredTrails.setOpen(snapshot.trailsOpen);if(snapshot.pathView)setPathWorkspaceView(snapshot.pathView as 'trails'|'approaches');
    setCreateOpen(snapshot.createOpen);setGeometryOpen(snapshot.geometryOpen);setPositionOpen(snapshot.positionOpen);
    setGeographicSelection(snapshot.geographic as GeographicEntry|undefined);
    const card=['place','candidate','hits','feature','coordinate','geographic','scan','paths'].includes(panelSurface(snapshot)??'');
    setPanelOpen(true);
    setSheetDetent(compactLayout?snapshot.detent&&snapshot.detent!=='closed'?snapshot.detent as SheetDetent:card?'intermediate':'near-full':'near-full');
    panelSnapshotRef.current=snapshot;
  };
  const closePanel=()=>{
    setStack([]);clearPanelSurfaces();setWorkspace('places');setCanvasTool('BROWSE');
    setPanelOpen(false);setSheetDetent('closed');panelSnapshotRef.current={...HOME_PANEL};
  };
  const backPanel=()=>{
    const previous=panelStackRef.current.at(-1);
    if(previous){setStack(panelStackRef.current.slice(0,-1));restorePanel(previous);return;}
    // Nothing beneath: Back returns to where exploration started and restores focus there.
    const origin=explorationOrigin.current,selection=panelSnapshotRef.current;
    const trigger=origin.trigger??(selection.detailsOpen&&selection.placeId?document.querySelector<HTMLElement>(`.place-inventory [data-node-id="place:${selection.placeId}"] button:not(:disabled)`):null);
    setMainView(origin.view);closePanel();
    requestAnimationFrame(()=>{if(trigger?.isConnected)trigger.focus({preventScroll:true});});
  };
  // Callbacks created in earlier renders reach the current panel functions through this ref.
  const panelNavigation=useRef({openPanel,restorePanel,closePanel,backPanel});
  panelNavigation.current={openPanel,restorePanel,closePanel,backPanel};
  const closeMapSelection=useCallback(()=>panelNavigation.current.closePanel(),[]);
  const changeMobileSheet=useCallback((next:SheetDetent)=>{
    if(next==='closed'){
      if(createOpen&&!createdInline&&!queuedInline&&(createForm.isFieldsTouched()||pendingPhotos(manualPhotos).length>0)){
        themedConfirm({title:t("Close this place draft?"),content:t("Your unfinished draft will be kept so you can resume it later."),
          okText:t("Close draft"),cancelText:t("Keep editing"),onOk:()=>panelNavigation.current.closePanel()});
        return;
      }
      // Swiping the sheet away is Close: it never leaves a mode or an empty panel behind.
      panelNavigation.current.closePanel();
      return;
    }
    setPanelOpen(true);setSheetDetent(next);
  },[createForm,createOpen,createdInline,manualPhotos,queuedInline,t]);
  useEffect(()=>{
    if(!compactLayout){
      setPanelOpen(Boolean(authoredTrails.open||createOpen||geometryOpen||positionOpen||offlinePanelOpen||scanDetailsOpen||workspace!=='places'||hasSheetSelection));
      return;
    }
    if(authoredTrails.open||createOpen||geometryOpen||positionOpen||offlinePanelOpen||scanDetailsOpen||workspace!=='places')openPanelFull();
    else if(hasSheetSelection)openSelectionCard();
    else{setPanelOpen(false);setSheetDetent('closed');}
  },[compactLayout]);
  useEffect(()=>{
    const escape=(event:globalThis.KeyboardEvent)=>{
      if(event.key!=='Escape'||event.defaultPrevented||!compactLayout||!panelOpen||
        [...document.querySelectorAll('.ant-modal-wrap,.ant-image-preview-wrap')].some(element=>element.getClientRects().length>0))return;
      event.preventDefault();
      changeMobileSheet(nextSheetDetent(sheetDetent,'down',hasSheetSelection));
    };
    window.addEventListener('keydown',escape);return()=>window.removeEventListener('keydown',escape);
  },[changeMobileSheet,compactLayout,hasSheetSelection,panelOpen,sheetDetent]);
  const resultsRevision=useRef<string|undefined>(undefined);
  useEffect(()=>{
    const next=discoveryProgress.progress?.resultsRevision;
    if(next&&resultsRevision.current&&resultsRevision.current!==next)setDetectorReloadVersion(n=>n+1);
    if(next)resultsRevision.current=next;
  },[discoveryProgress.progress?.resultsRevision]);
  const locateScanArea=(coordinate:[number,number])=>{setMainView('map');setDiscoveryLocate(current=>({coordinate,revision:(current?.revision??0)+1}));};
  useEffect(()=>{if(createOpen||geometryOpen||positionOpen||scanDetailsOpen)openPanelFull();},
    [createOpen,geometryOpen,positionOpen,scanDetailsOpen,openPanelFull]);
  const [providerPreference,setProviderPreference]=useState<{actorId:string|undefined;value:Map3DProviderPreference}>(()=>({
    actorId:offline.actorId,value:readMapProviderPreference(mapControlSessionStorage(),offline.actorId)}));
  const effectiveProviderPreference=bootstrap?.capabilities.canAdmin===true?
    (providerPreference.actorId===offline.actorId?providerPreference.value:readMapProviderPreference(mapControlSessionStorage(),offline.actorId)):'automatic';
  const changeProviderPreference=(value:Map3DProviderPreference)=>{
    if(!bootstrap?.capabilities.canAdmin)return;
    setProviderPreference({actorId:offline.actorId,value});writeMapProviderPreference(mapControlSessionStorage(),offline.actorId,value);
  };
  const createKind = Form.useWatch("kind", createForm);
  const createLongitude = Form.useWatch("longitude", createForm);
  const createLatitude = Form.useWatch("latitude", createForm);
  const createRadius = Form.useWatch("radiusMetres", createForm);
  const createUnlocated = Form.useWatch("unlocated", createForm);
  const isUnlocatedCreation=createKind==="BOULDER"&&createUnlocated===true&&offline.online&&createParentContextId!==undefined;
  const createParentPlaceId = Form.useWatch("parentPlaceId", createForm);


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
      const kept = Boolean(currentParentId && response.candidates.some((candidate) => candidate.placeId === currentParentId));
      if (currentParentId && !kept) {
        createForm.setFieldValue("parentPlaceId", undefined);
      }
      // A cliff needs its sector: the suggested one is taken, as the map cliff editor did; a boulder's group stays optional.
      if (createKind === "CLIFF" && !kept && response.recommendation?.parentPlaceId) {
        createForm.setFieldValue("parentPlaceId", response.recommendation.parentPlaceId);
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

  const editorMap=ropedPick?ropedPickMap:ropedPlace&&!offlinePanelOpen?ropedPlaceMap:authoredTrails.open&&!offlinePanelOpen?(pathWorkspaceView==='approaches'?accessMap:trailMap):geometryOpen?geometryMap:positionOpen?positionMap:detailsOpen&&!offlinePanelOpen?accessMap:undefined;
  const map3DBudgets=useMemo(()=>map3DConfiguration.value?.providers.map(provider=>provider.budget),[map3DConfiguration.value]);

  const cesiumUnavailableReason=!offline.online?'3D needs an online connection.':
    choosePreferred3DProvider(map3DConfiguration.value,mapAdmissions,effectiveProviderPreference,last3DProvider.current)?undefined:
      map3DConfiguration.error??(map3DConfiguration.value?(effectiveProviderPreference==='automatic'?
        'No verified 3D budget is available. Check Administration → Providers and diagnostics.':
        'The selected provider is unavailable or has no verified budget. Choose Automatic or another provider in Administration → Providers and diagnostics.'):'Checking 3D budgets…');
  const effectiveViewMode = !offline.online||navigation.state.phase!=='IDLE' ? 'DGT_2D' : viewMode;
  // Editing uses either renderer; all draft state remains in the workspace.
  useEffect(()=>{if(accessMap){setMainView('map');setCanvasTool('BROWSE');setTerrainTool('NONE');
    setPanelOpen(true);if(compactLayout)setSheetDetent('intermediate');}},[Boolean(accessMap)]);

  // Everything keyed to the viewport is background work. Publishing it only once the camera settles
  // means a burst of wheel steps or short pans updates the screen once, not once per step.
  const pendingViewport=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  useEffect(()=>()=>clearTimeout(pendingViewport.current),[]);
  const updateViewport = useCallback((next: RockdevMapViewport) => {
    clearTimeout(pendingViewport.current);
    pendingViewport.current=setTimeout(()=>startTransition(()=>setViewport((current) => mapViewportNeedsUpdate(current, next) ? next : current)),VIEWPORT_SETTLE_MS);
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
            const bustedSearchArea=showBustedSearchAreas&&place.kind==="SEARCH_AREA"&&place.lifecycle==="BUSTED";
            if(!includeBusted&&!bustedSearchArea&&place.lifecycle==="BUSTED")return false;
            const path:RockdevPlaceV5[]=[];let current:RockdevPlaceV5|undefined=byId.get(place.placeId);
            while(current&&path.length<33){path.push(current);current=current.parentPlaceId?byId.get(current.parentPlaceId):undefined;}
            if(!includeBusted&&path.some(ancestor=>ancestor.placeId!==place.placeId&&ancestor.lifecycle==="BUSTED"))return false;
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
    const placeViewports=viewport?rockdevMapViewports(viewport):[];
    if (!placeViewports.length) {
      setPlaceFeed(undefined);
      setPlaceFeedError(undefined);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      startTransition(()=>setLoading(true));
      const request=Promise.all(placeViewports.map(placeViewport=>loadMapNodeViewport({...placeViewport,includeArchived:false,includeBusted:mapIncludeBusted,archive:'ACTIVE',
        ...(inventoryKind?{kind:inventoryKind}:{}),...(inventoryLifecycle?{stage:inventoryLifecycle}:{}),limit:5_000,
        characteristicFilters},controller.signal))).then(feeds=>{
          const places=[...new Map(feeds.flatMap((feed):RockdevPlaceV5[]=>feed.places).map(place=>[place.placeId,place])).values()];
          return {places:places.slice(0,5000),truncated:places.length>5000||feeds.some(feed=>feed.truncated)};
        });
      void request
        .then((feed) => { if(!controller.signal.aborted)startTransition(()=>{setPlaceFeed({schemaVersion:5,contract:'topomare.rockdev.places.v5',
          places:feed.places,truncated:feed.truncated});setPlaceFeedError(undefined);}); })
        .catch((caught: Error & { status?: number }) => {
          if (controller.signal.aborted) return;
          // Access revocations still clear protected presentation immediately.
          if ([401,403].includes(caught.status ?? 0)){setPlaceFeed(undefined);setPlaceFeedError(caught.message);}
          else startTransition(()=>setPlaceFeedError(caught.message));
        }).finally(() => { if (!controller.signal.aborted) startTransition(()=>setLoading(false)); });
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  },[active,offline.online,offline.snapshot,offlinePlaces,reloadVersion,viewport,view,includeArchived,browseArchive,
    inventoryKind,inventoryLifecycle,includeBusted,mapIncludeBusted,showBustedSearchAreas,characteristicFilters,unavailableOfflineFilter]);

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
          setMapCatalogError("Network unavailable; using encrypted offline map data.");
        } else {
          setMapCatalogError(caught instanceof Error ? caught.message : "Could not load map data");
        }
      });
    return () => controller.abort();
  }, [offline.online, offline.snapshot
    ? offline.snapshot.workspace.mapCatalog?.catalogVersion : undefined,reloadVersion]);

  useEffect(()=>{
    if(!offline.online||!active||workspace!=='discovery'||discoveryNavigation.view!=='candidates')return;
    const controller=new AbortController();
    void loadScannerHistory(controller.signal).then(history=>{
      if(controller.signal.aborted)return;
      if(scannerHistoryRevision.current!==history.currentRevision){setScannerRevisions(undefined);setDetectorCandidates([]);}
      scannerHistoryRevision.current=history.currentRevision;setScannerHistory(history);
      setScannerHistoryError(undefined);
    }).catch(error=>{if(!controller.signal.aborted)setScannerHistoryError(error instanceof Error?error.message:'Scanner history unavailable');});
    return()=>controller.abort();
  },[offline.online,active,workspace,discoveryNavigation.view,detectorReloadVersion,reloadVersion]);

  useEffect(() => {
    if (!offline.online || !active) {
      setDetectorStatus(undefined);
      if(!offline.online)setDetectorCandidates([]);
      setDetectorStatusError(undefined);
      return;
    }
    if(!mapReady)return;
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
  }, [detectorReloadVersion, offline.online, reloadVersion, active, mapReady]);

  useEffect(()=>{
    setSelectedDetectorCandidate(current=>current?.candidateId===selectedDetectorCandidateId?current:undefined);setDetectorDetailsError(undefined);
    if(!selectedDetectorCandidateId||!offline.online)return;
    const controller=new AbortController();
    void loadDetectorCandidate(selectedDetectorCandidateId,controller.signal).then(candidate=>{
      if(!controller.signal.aborted)setSelectedDetectorCandidate(candidate);
    }).catch(error=>{if(!controller.signal.aborted)setDetectorDetailsError(error instanceof Error?error.message:'Candidate details unavailable');});
    return()=>controller.abort();
  },[selectedDetectorCandidateId,offline.online,detectorReloadVersion]);

  const discoverySummaryFilters=discoverySummaryFilterKey({kinds:visibleVectorKinds,stages:visibleVectorStages,sources:opportunitySources,
    recordKind:inventoryKind,lifecycle:inventoryLifecycle,characteristicCount:characteristicFilters.length,
    lidarOnly,minimumScore:detectorMinimumScore,includeExcluded:detectorExcluded,scannerRevisions,bustedOpportunities:showBustedOpportunities});
  const detectorQuery=useRef<CandidateQueryBounds>(undefined);
  // A refused viewport is never read, so it leaves no bounds for a later viewport to reuse.
  const detectorViewportRefused=Boolean(viewport&&candidateViewportRefused(viewport));
  const detectorBounds=useMemo(()=>detectorQuery.current=viewport&&!detectorViewportRefused?candidateQueryBounds(viewport,detectorQuery.current,detectorSnapshot.current.truncated,AREA_FOOTPRINT_MAX_SPAN_DEGREES):undefined,[viewport,detectorViewportRefused]);
  useEffect(() => {
    if (!active || view !== "MAP" || !offline.online || !viewport || !mapReady) {
      setDetectorLoading(false);
      return;
    }
    // Candidate types are filtered client-side; the map read is not narrowed by kind.
    const candidateKinds=discoveryCandidateArtworks(visibleVectorKinds);
    const candidateStages=visibleVectorStages;
    if(candidateKinds.length===0||candidateStages.length===0) {
      setDetectorCandidates([]);setDiscoverySummaryState(undefined);setDetectorLoading(false);setDetectorTruncated(false);setDetectorError(undefined);
      return;
    }
    // Historical scanner inspection keeps its revision-pinned reader. The ordinary map uses full-set summaries.
    if(!(lidarOnly&&scannerRevisions)){
      if(characteristicFilters.length||!candidateStages.includes('UNREVIEWED')||inventoryLifecycle&&inventoryLifecycle!=='UNREVIEWED'){
        setDetectorCandidates([]);setDiscoverySummaryState(undefined);setDetectorLoading(false);setDetectorTruncated(false);setDetectorError(undefined);return;
      }
      const controller=new AbortController();let running=false,progress:ReturnType<typeof discoverySummaryRetry>|undefined;
      const timer=discoverySummaryTimer(()=>{void load();});
      startTransition(()=>{setDetectorLoading(true);setDetectorError(undefined);});
      const load=async()=>{
        if(running||controller.signal.aborted||document.hidden)return;running=true;
        try{
          const summary=await loadDiscoveryMapSummary(viewport,{artworks:candidateKinds,sources:opportunitySources,recordKind:inventoryKind,
            minimumScore:lidarOnly?detectorMinimumScore:0,includeExcluded:lidarOnly&&detectorExcluded,includeBusted:showBustedOpportunities},controller.signal);
          if(controller.signal.aborted)return;
          startTransition(()=>{setDiscoverySummaryState({filters:discoverySummaryFilters,summary});setDetectorCandidates(summary.candidates??[]);setDetectorTruncated(false);setDetectorError(undefined);});
          // Counts are complete identities from the start; the evidence refinement marks provisional counts explicitly.
          if(summary.exact)timer.complete();else{progress=discoverySummaryRetry(progress,summary.revision);timer.schedule(progress.delay);}
        }catch(error){if(!controller.signal.aborted){startTransition(()=>setDetectorError(error instanceof Error?error.message:'Could not load opportunities.'));progress=discoverySummaryRetry(progress,'error');timer.schedule(progress.delay);}}
        finally{running=false;if(!controller.signal.aborted)startTransition(()=>setDetectorLoading(false));}
      };
      timer.schedule(180);
      return()=>{timer.destroy();controller.abort();};
    }
    setDiscoverySummaryState(undefined);
    if (detectorViewportRefused||!detectorBounds) {
      setDetectorCandidates([]);
      setDetectorLoading(false);setDetectorTruncated(false);
      setDetectorError("Zoom into a bounded area to load discovery candidates.");
      return;
    }
    const controller = new AbortController();
    startTransition(()=>{setDetectorLoading(true);setDetectorError(undefined);});
    const timer = window.setTimeout(() => {
      void loadDetectorMapSnapshot({
        west: detectorBounds.west,
        south: detectorBounds.south,
        east: detectorBounds.east,
        north: detectorBounds.north,
        footprints: detectorBounds.footprints,
        minimumScore: lidarOnly?detectorMinimumScore:0,
        ...(candidateStages.length===1 ? {status:candidateStages[0]} : {}),
        includeExcluded:lidarOnly&&detectorExcluded,
        ...(lidarOnly&&scannerRevisions?{scannerRevisions,...(scannerHistory?.currentRevision?{currentRevision:scannerHistory.currentRevision}:{})}:{}),
      }, detectorSnapshot.current, controller.signal, (page)=>{
        if(!controller.signal.aborted)startTransition(()=>{setDetectorCandidates(page.candidates);setDetectorTruncated(page.truncated);});
      }).then(() => {
        if(!controller.signal.aborted)startTransition(()=>setDetectorError(undefined));
      }).catch((caught) => {
        if (!controller.signal.aborted) {
          // Failed bounds hold no markers to reuse: the next viewport must read again, even inside them.
          detectorQuery.current=undefined;
          if(caught instanceof Error&&caught.message==='Scanner revision changed. Reload current candidates.'){
            setScannerRevisions(undefined);setScannerHistory(undefined);setDetectorCandidates([]);setDetectorReloadVersion(v=>v+1);return;
          }
          startTransition(()=>setDetectorError(caught instanceof Error ? caught.message : "Could not load more candidates. Loaded markers remain available."));
        }
      }).finally(()=>{if(!controller.signal.aborted)startTransition(()=>setDetectorLoading(false));});
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    active, view, mapReady, viewport, discoverySummaryFilters,
    detectorExcluded,
    detectorMinimumScore, lidarOnly, scannerRevisions,scannerHistory?.currentRevision,
    detectorReloadVersion,
    reloadVersion,
    offline.online,
    detectorBounds,
    detectorViewportRefused,
  ]);

  const selectedPlace=selectedPlaceRecord?.placeId===selectedPlaceId?selectedPlaceRecord:undefined;
  const openSectorPaths=useRef<(sector:{placeId:string;name:string},cardId?:string)=>void>(()=>undefined);

  // A place picked from far out opens at its neighbourhood zoom (core 2.8.2): the camera needs its point before the viewport loads it.
  // Rockdev's own place point comes first; the owner's geometry once the place lookup has finished without one (the camera
  // takes the first geometry a selection gets).
  const selectedLocation=selectedPlace&&selectedPlace.lifecycle!=='ARCHIVED'&&'location' in selectedPlace&&selectedPlace.location?selectedPlace.location:
    recordFrame&&recordFrame.id===selectedPlaceId&&!selectedPlaceLoading?recordFrame.location:undefined;
  // Only for a record with no location of its own: a passed node takes the camera before the hierarchy's own framing.
  const frameSelection=!selectedLocation&&recordFrame&&recordFrame.id===selectedPlaceId&&!selectedPlaceLoading?recordFrame.node:undefined;
  const selectedFootprint=selectedPlace&&selectedPlace.lifecycle!=='ARCHIVED'&&(!('record' in selectedPlace)||selectedPlace.record.searchArea?.consumption?.outcome!=='SUCCEEDED')&&selectedPlace.kind!=="BOULDER"&&detailsOpen&&mainView==='map'
    ?selectedPlace:undefined;
  const hierarchyContextOpen=detailsOpen||detectorDetailsOpen||scanDetailsOpen||!!mapHits||!!mapHitDetail;
  const hierarchy=useMapHierarchy({selectedId:hierarchyContextOpen&&mainView==='map'?selectedPlaceId:undefined,selected:selectedPlace,
    ancestorIds:selectedAncestorChain.map(place=>place.placeId),knownPlaces:placeFeed?.places??[],offlinePlaces,
    online:offline.online,viewport,includeArchived,revision:reloadVersion});
  useEffect(()=>{
    if(!selectedPlaceId){setSelectedPlaceRecord(undefined);setSelectedAncestorChain([]);setSelectedPlaceError(undefined);setSelectedPlaceLoading(false);return;}
    setSelectedPlaceRecord(current=>current?.placeId===selectedPlaceId?current:undefined);setSelectedPlaceError(undefined);
    if(offlineBoulderDraftIds.has(selectedPlaceId)){
      setSelectedAncestorChain([]);
      setSelectedPlaceRecord(offlineBoulderDrafts.find(place=>place.placeId===selectedPlaceId));
      setSelectedPlaceLoading(false);return;
    }
    if(!offline.online){setSelectedAncestorChain([]);setSelectedPlaceRecord(offlinePlaces.find(place=>place.placeId===selectedPlaceId));setSelectedPlaceLoading(false);return;}
    // A climb is not a Rockdev place: once its record view has said so, its place API is not asked again (a 404 each time).
    if(climbIds.current.has(selectedPlaceId)){setSelectedAncestorChain([]);setSelectedPlaceRecord(undefined);setSelectedPlaceLoading(false);return;}
    const controller=new AbortController();setSelectedPlaceLoading(true);
    void loadPlaceDetail(selectedPlaceId,controller.signal).then(detail=>{if(!controller.signal.aborted){
      setSelectedPlaceRecord(detail.place);setSelectedAncestorChain(detail.ancestorChain);
      if(detail.place.placeId!==selectedPlaceId)setSelectedPlaceId(detail.place.placeId);
    }})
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
  const showMapSelection=useCallback((selection:MapPanelSelection)=>{
    authoredTrails.setOpen(false);authoredTrails.setEditing(false);
    setTaskPanel(undefined);setPendingPlaceExploreId(undefined);
    setExploreNode(undefined);setScanDetailsOpen(selection.kind==='SCAN_CELL');
    if(selection.kind==='SCAN_CELL'){
      // Scan-cell details live in Discovery → Activity.
      if(workspace!=='discovery'||discoveryNavigation.view!=='activity'){scanCellNavigation.current=true;if(discoveryNavigation.view!=='activity')discoveryNavigation.navigate('activity');}
      setWorkspace('discovery');setSelectedScanArea(discoveryProgress.coverage?.features.find(feature=>String(feature.id)===selection.cellId)?.properties);
    }
    openSelectionCard();setMobileSearchOpen(false);if(compactLayout)setLegendOpen(false);setGeographicSelection(undefined);
    setMapHits(selection.kind==='HITS'?selection.collection:undefined);setMapHitDetail(selection.kind==='FEATURE'?selection.hit:undefined);setHighlightedHit(undefined);
    // A newly selected record opens on its own first section (2.7.0); a caller choosing one sets it right after.
    if(selection.kind==='PLACE'&&selection.placeId!==selectedPlaceIdRef.current)setPlaceTab(undefined);
    setSelectedPlaceId(selection.kind==='PLACE'?selection.placeId:selection.kind==='HITS'?selection.collection.contextPlaceId:selection.contextPlaceId);setDetailsOpen(selection.kind==='PLACE');
    if(selection.kind==='PLACE')setSelectedPlaceError(undefined);
    setSelectedDetectorCandidate(undefined);setSelectedDetectorCandidateId(selection.kind==='CANDIDATE'?selection.candidateId:undefined);
    setDetectorDetailsOpen(selection.kind==='CANDIDATE');
  },[openSelectionCard,compactLayout,discoveryProgress.coverage,workspace,discoveryNavigation.view,discoveryNavigation.navigate]);
  const navigateMapSelection=useCallback((selection:MapPanelSelection)=>{
    panelNavigation.current.openPanel(selection.kind==='HITS'?'hits:'+selection.collection.hits.map(hit=>hit.key).join(','):selection.kind==='FEATURE'?'feature:'+selection.hit.key
      :selection.kind==='PLACE'?'place:'+selection.placeId:selection.kind==='SCAN_CELL'?'scan:'+selection.cellId:'candidate:'+selection.candidateId);
    showMapSelection(selection);
  },[showMapSelection]);
  const backMapSelection=useCallback(()=>panelNavigation.current.backPanel(),[]);
  const panelBeneath=panelStack.at(-1),panelBack=panelBeneath?panelBackLabel(panelBeneath):undefined;
  const panelBackText=panelBack?t(panelBack.key,panelBack.name?{name:panelBack.name}:undefined):undefined;
  // The shared Back rule (Rockexplorer 2.7.0, as in RockDB): only somewhere to go back to gets a Back button — the panel
  // beneath, or the list this was opened from. Opened from the map with nothing beneath, Close returns to the map.
  const selectionBack=panelBackText?{backLabel:panelBackText,onBack:backMapSelection}:
    explorationOrigin.current.view==='browse'?{backLabel:t('Back to list'),onBack:backMapSelection}:{};
  const selectMapPlace=useCallback((placeId:string)=>{
    setAccessCameraRequest(undefined);
    setSelectionRevision(n=>n+1);
    navigateMapSelection({kind:'PLACE',placeId});
    const known=mapHitPlaces.current.find(place=>place.placeId===placeId)??offlinePlaces.find(place=>place.placeId===placeId)
      ??placeFeed?.places.find(place=>place.placeId===placeId);
    // The painted marker already has its opening geometry. Do not wait for the details/access requests.
    if(known){const selection=placeSelection(known);
      if(selection)setExploreNode({...selection,revision:Date.now(),fitBounds:true});
      else setActionStatus(t('Not positioned'));
    }else setPendingPlaceExploreId(placeId);
  },[navigateMapSelection,offlinePlaces,placeFeed?.places,t]);
  const selectDetectorCandidate=useCallback((candidateId:string)=>{setSelectionRevision(n=>n+1);navigateMapSelection({kind:'CANDIDATE',candidateId,
    ...(selectedPlaceId?{contextPlaceId:selectedPlaceId}:{})});},[navigateMapSelection,selectedPlaceId]);
  const showTrails=useCallback(()=>{
    panelNavigation.current.openPanel('paths',{keepSelection:true,next:{trailsOpen:true}});
    setWorkspace('places');setMainView('map');setTaskPanel(undefined);setDetailsOpen(false);setDetectorDetailsOpen(false);setScanDetailsOpen(false);
    setMapHits(undefined);setMapHitDetail(undefined);setCreateOpen(false);setGeometryOpen(false);setPositionOpen(false);
    setCanvasTool('BROWSE');setTerrainTool('NONE');authoredTrails.setOpen(true);openPanelFull();
    window.dispatchEvent(new Event('topomare:close-account-menu'));if(compactLayout)setLegendOpen(false);
  },[openPanelFull,compactLayout]);
  openSectorPaths.current=(sector,cardId)=>{
    setSelectedPlaceId(sector.placeId);setPathWorkspaceView('approaches');showTrails();
    if(cardId)window.setTimeout(()=>{const card=document.getElementById(cardId);for(let open=card?.closest('details');open;open=open.parentElement?.closest('details')??null)open.open=true;card?.scrollIntoView({behavior:'smooth',block:'nearest'});
      card?.querySelector<HTMLElement>('button,[tabindex]')?.focus({preventScroll:true});},0);
  };
  const selectMapHit=useCallback((hit:MapHit)=>{
    setHighlightedHit(undefined);
    if(hit.kind==='AUTHORED_TRAIL'){setPathWorkspaceView('trails');showTrails();authoredTrails.inspect(hit.id);return;}
    if((hit.kind==='PARKING'||hit.kind==='APPROACH')&&hit.activate){setMapHits(undefined);setMapHitDetail(undefined);hit.activate();return;}
    if(hit.kind==='PLACE'){selectMapPlace(hit.id);return;}
    if(hit.kind==='CANDIDATE'){selectDetectorCandidate(hit.id);return;}
    if(hit.kind==='SCAN_CELL'){navigateMapSelection({kind:'SCAN_CELL',cellId:hit.id,...(selectedPlaceId?{contextPlaceId:selectedPlaceId}:{})});return;}
    navigateMapSelection({kind:'FEATURE',hit,...(selectedPlaceId?{contextPlaceId:selectedPlaceId}:{})});
  },[selectMapPlace,selectDetectorCandidate,navigateMapSelection,selectedPlaceId,showTrails,authoredTrails.inspect]);
  const selectMapHits=useCallback((collection:MapHitCollection)=>{
    const next=preferMarkerHits(collectMapHits(collection.hits,{...collection,...(selectedPlaceId?{contextPlaceId:selectedPlaceId}:{})}));
    if(next.hits.length===1&&!next.truncated){selectMapHit(next.hits[0]!);return;}
    if(next.hits.length)navigateMapSelection({kind:'HITS',collection:next});
  },[selectedPlaceId,selectMapHit,navigateMapSelection]);
  const selectCandidateGroup=useCallback((choice:DiscoveryCandidateChoice)=>{
    const ids=new Set(choice.ids),candidates=detectorCandidates.filter(candidate=>ids.has(candidate.candidateId));
    const placeIds=new Set(choice.placeIds),places=mapHitPlaces.current.filter(place=>placeIds.has(place.placeId));
    const hits=[...candidates.map(candidate=>candidateMapHit(candidate)),...places.flatMap(place=>{const hit=placeMapHit(place);return hit?[hit]:[];})];
    if(hits.length)selectMapHits(collectMapHits(hits,{
      coordinate:choice.coordinate,...(choice.zoom!==undefined?{zoom:choice.zoom}:{})}));
  },[selectMapHits,detectorCandidates]);
  const selectMapNode=useCallback((node:MapNodeV1)=>{
    if(node.kind==='PLACE'){selectMapPlace(node.placeId);return;}
    if(node.children.length>1&&node.children.every(child=>child.kind==='CLIMBING_FACILITY')&&node.nextExpansionZoom!==null){
      setExploreNode({node,revision:Date.now()});return;
    }
    const places=new Map(mapHitPlaces.current.map(place=>[place.placeId,place]));
    selectMapHits(collectMapHits(node.children.flatMap(child=>{const place=places.get(child.placeId),hit=place&&placeMapHit(place);return hit?[hit]:[];}),{
      coordinate:node.point,...(node.nextExpansionZoom!==null?{zoom:node.nextExpansionZoom}:{})}));
  },[selectMapHits,selectMapPlace]);
  const showBrowsePlaceOnMap=useCallback((placeId:string)=>{
    ++searchLocateRequest.current;
    if(mainView==='browse')explorationOrigin.current={view:'browse',trigger:document.activeElement instanceof HTMLElement?document.activeElement:null};
    selectMapPlace(placeId);setMainView('map');setView('MAP');
  },[selectMapPlace,mainView]);
  const nearbyDraftPlace = draftMarker ? placeFeed?.places.flatMap((place) => {
    const coordinate = place.kind === "BOULDER" ? place.location?.coordinates : place.labelPoint?.coordinates;
    return coordinate ? [{ place, distance: coordinateDistanceMetres(coordinate, draftMarker) }] : [];
  }).filter(({ distance }) => distance <= 250).sort((a, b) => a.distance - b.distance)[0] : undefined;
  const geographicSearchResults=<PlaceSearchResults geographicOnly q={query} kind={undefined} lifecycle={undefined}
    includeArchived={false} online={offline.online} offlinePlaces={offlinePlaces} refreshVersion={reloadVersion}
    {...(viewport?{proximity:{longitude:(viewport.west+viewport.east)/2,latitude:(viewport.south+viewport.north)/2}}:{})}
    onSelectPlace={()=>{}} onSelectGeographic={entry=>{
      searchLocateRequest.current++;openPanel('geographic:'+entry.name,{next:{geographic:entry}});
      setGeographicSelection(entry);setGeographicLocateRevision(value=>value+1);setMainView('map');setView('MAP');
    }}/>;
  const hasSearch=!!query.trim()||!!inventoryLifecycle||!!inventoryKind||characteristicFilters.length>0;
  panelSnapshotRef.current={workspace,taskPanel,imports:importsLocation,discoveryView:discoveryNavigation.view,adminSections,coordinate:detailsCoordinate,
    placeId:selectedPlaceId,placeName:selectedPlace?.name,detailsOpen,placeTab,candidateId:selectedDetectorCandidateId,candidate:selectedDetectorCandidate,
    detectorDetailsOpen,mapHits,mapHitDetail,scanDetailsOpen,scanArea:selectedScanArea,trailsOpen:authoredTrails.open,pathView:pathWorkspaceView,
    createOpen,geometryOpen,positionOpen,queueOpen:offlineQueueOpen,geographic:geographicSelection,searching:mainView==='map'&&hasSearch,detent:sheetDetent};
  const connectedDrafts=useMemo(()=>offlineBoulderDrafts.filter(place=>place.kind==="BOULDER"&&place.location&&
    (!viewport||place.location.coordinates[0]>=viewport.west&&place.location.coordinates[0]<=viewport.east&&
      place.location.coordinates[1]>=viewport.south&&place.location.coordinates[1]<=viewport.north)&&
    (!inventoryKind||inventoryKind==="BOULDER")&&
    (!inventoryLifecycle||inventoryLifecycle===place.lifecycle)&&!characteristicFilters.length),
    [offlineBoulderDrafts,viewport,inventoryKind,inventoryLifecycle,characteristicFilters]);
  const filteredPlaces=useMemo(()=>offline.online?[...(placeFeed?.places??[]),...connectedDrafts]:placeFeed?.places.filter(place=>
    (!inventoryLifecycle||place.lifecycle===inventoryLifecycle)&&
    (!inventoryKind||place.kind===inventoryKind))??[],
    [offline.online,placeFeed?.places,connectedDrafts,inventoryLifecycle,inventoryKind]);
  const contextPlaces=useMemo(()=>[...new Map([...filteredPlaces,...hierarchy.places,...(selectedPlace?[selectedPlace]:[])]
    .map(place=>[place.placeId,place])).values()],[filteredPlaces,hierarchy.places,selectedPlace]);
  const hierarchyExpansion=useMemo(()=>hierarchyContext(contextPlaces,hierarchyContextOpen?selectedPlaceId:undefined,new Set()).expansion,
    [contextPlaces,hierarchyContextOpen,selectedPlaceId]);
  const savedOpportunitySources=useSavedOpportunitySources(contextPlaces,offline.online,reloadVersion);
  const filteredMapPlaces=useMemo(()=>filterHierarchyPlaces(contextPlaces,{kinds:visibleVectorKinds,stages:visibleVectorStages,
    ...(inventoryKind?{kind:inventoryKind}:{}),...(inventoryLifecycle?{stage:inventoryLifecycle}:{}),
    characteristics:characteristicFilters,remoteMatchedIds:new Set(filteredPlaces.map(place=>place.placeId)),
    bustedSearchAreas:showBustedSearchAreas,pendingOnly,
    ...(hierarchyExpansion?{expansion:hierarchyExpansion}:{})}).filter(place=>place.kind!=='SEARCH_AREA'||matchesOpportunitySource(placeSourceKeys(place,savedOpportunitySources.sources),opportunitySources)),
    [contextPlaces,visibleVectorKinds,visibleVectorStages,inventoryKind,inventoryLifecycle,characteristicFilters,filteredPlaces,hierarchyExpansion,showBustedSearchAreas,pendingOnly,opportunitySources,savedOpportunitySources.sources]);
  // Far zooms collapse into regions, then countries (Rockexplorer marker-collapse step 5): every renderer reads these places.
  const mapHierarchyPlaces=useAdministrativePlaces(filteredMapPlaces,language) as RockdevPlaceV4[];
  mapHitPlaces.current=mapHierarchyPlaces;
  const mapContainerContext=useMemo(()=>{
    const visible=new Set(mapHierarchyPlaces.map(place=>place.placeId));
    // Asking the server for busted search areas also returns other busted roots.
    // Draw those only when the stage filter or the open place includes them.
    const source=contextPlaces.filter(place=>(place.lifecycle!=="BUSTED"||visible.has(place.placeId)||place.placeId===selectedPlaceId)&&
      (place.kind!=='SEARCH_AREA'||visible.has(place.placeId)||place.placeId===selectedPlaceId));
    return hierarchyContext(source,hierarchyContextOpen?selectedPlaceId:undefined,visible,viewport?.zoom??0,viewport);
  },[contextPlaces,hierarchyContextOpen,selectedPlaceId,mapHierarchyPlaces,viewport]);
  const containerFootprints=shownSection==='access'&&selectedPlace?.kind==='SECTOR'&&selectedPlace.lifecycle!=='ARCHIVED'&&!mapContainerContext.footprints.some(entry=>entry.place.placeId===selectedPlace.placeId)
    ?[...mapContainerContext.footprints,{place:selectedPlace,active:true,interactive:false}]:mapContainerContext.footprints;
  const [accessPathChoices,setAccessPathChoices]=useState<WorkspaceAccessPathChoice[]>([]);
  const [accessFitRevision,setAccessFitRevision]=useState(0);
  const accessRevision=useMemo(()=>({online:offline.online,snapshot:offline.snapshot,queue:offline.queue,actor:offline.actorId,reloadVersion}),
    [offline.online,offline.snapshot,offline.queue,offline.actorId,reloadVersion]);
  // Server ancestry when loaded; otherwise the loaded hierarchy (offline, or before the detail request returns).
  // The server chain is kept only while it belongs to the selected place: until the next detail arrives it still
  // describes the previous selection, which made Escape re-select the place just navigated to.
  const selectedAncestry=useMemo(()=>selectedAncestorChain.length&&selectedAncestorChain.at(-1)?.placeId===selectedPlace?.parentPlaceId?
    selectedAncestorChain:placeAncestry(selectedPlace,contextPlaces),[selectedAncestorChain,selectedPlace,contextPlaces]);
  const selectedAccessOwner=selectedPlace&&['REGION','AREA','SECTOR'].includes(selectedPlace.kind)?selectedPlace:
    selectedAncestry.filter(place=>['REGION','AREA','SECTOR'].includes(place.kind)).at(-1);
  const accessPlaceIds=[...(mainView==='map'?mapContainerContext.parkingPlaceIds:[]),
    ...(shownSection==='access'&&selectedAccessOwner?[selectedAccessOwner.placeId]:[])];
  const mapAccess=useContainerAccess(accessPlaceIds,async(sectorId,signal):Promise<RockdevAccessPlaceResponseV3>=>{
    if(offline.online)return loadSharedPlaceAccess(sectorId,signal);
    const workspace=offline.snapshot?.workspace;
    if(workspace?.schemaVersion!==14&&workspace?.schemaVersion!==15&&workspace?.schemaVersion!==16)throw Error('Saved access is unavailable');
    const placeKind=workspace.placeHierarchy.places.find(p=>p.placeId===sectorId)?.kind==='SECTOR'?'SECTOR':workspace.placeHierarchy.places.find(p=>p.placeId===sectorId)?.kind==='REGION'?'REGION':'AREA';
    const access=approachJournalDraftsV3(workspace.access,offline.queue,offline.actorId).access,
      approaches=access.approaches.filter(approach=>!approach.retiredAt&&approach.owners.some(owner=>owner.sectorId===sectorId&&!owner.retiredAt)),
      approachIds=new Set(approaches.map(approach=>approach.approachId)),parkingIds=new Set(approaches.map(approach=>approach.parkingId));
    return {schemaVersion:3,contract:ROCKDEV_ACCESS_V3_CONTRACT,placeId:sectorId,placeKind,
      parkings:access.parkings.filter(parking=>!parking.tombstonedAt&&(parking.placeIds.includes(sectorId)||parkingIds.has(parking.parkingId))),
      approaches,unmapped:access.unmapped?unmappedAccessForPlaces(access.unmapped,new Set([sectorId])):undefined,
      ownerContext:access.ownerContext.filter(context=>approachIds.has(context.approachId)),network:access.currentNetwork,
      snapRadiusMetres:access.snapRadiusMetres,preferenceRevision:placeKind==='SECTOR'?access.sectorPreferences.find(value=>value.sectorId===sectorId)?.revision??1:null};
  },accessRevision);
  const selectedSectorAccess=mapAccess.values.find(access=>access.placeId===selectedPlace?.placeId);
  // Rockexplorer frames the Approaches action with the sector's opening box; it needs no loaded access.
  const accessRequest=useMemo(()=>accessCameraRequest&&selectedPlace&&accessCameraRequest.placeId===selectedPlace.placeId?{...accessCameraRequest,place:selectedPlace}:undefined,
    [accessCameraRequest,selectedPlace]);
  const setSelectedSectorAccess=useCallback((access:RockdevAccessPlaceResponseV3)=>mapAccess.update(access.placeId,access),[mapAccess.update]);
  useEffect(()=>setAccessPathChoices([]),[selectedPlace?.placeId]);
  const openAccessCard=useCallback((id:string,sectorId?:string)=>{
    setAccessPathChoices([]);const sector=contextPlaces.find(place=>place.placeId===(sectorId??selectedPlace?.placeId));
    if(sector?.kind==='SECTOR')openSectorPaths.current(sector,id);
    else if(sector){selectMapPlace(sector.placeId);setPlaceTab('access');}
  },[contextPlaces,selectedPlace?.placeId,selectMapPlace]);
  const [parkingVisible,setParkingVisible]=useState(()=>{try{return localStorage.getItem('rockdev-parking-visible')!=='false';}catch{return true;}});
  const changeParkingVisible=useCallback((visible:boolean)=>{setParkingVisible(visible);try{localStorage.setItem('rockdev-parking-visible',String(visible));}catch{/* Storage may be disabled. */}},[]);
  const accessOverlay=useMemo<WorkspaceAccessOverlay|undefined>(()=>{
    const shownParking=selectedParking&&selectedParking.parkingId===selectedPlaceId&&parkingVisible?selectedParking:undefined;
    const labels={passageLabels:Object.fromEntries(Object.entries(PASSAGE_KIND_LABELS).map(([kind,label])=>[kind,t(label)])),obsoleteLabel:t('Obsolete')};
    if(!mapAccess.values.length)return shownParking?{sectorId:'',parkings:[shownParking],lines:[],...labels,onParking:()=>undefined,onPaths:()=>undefined}:undefined;
    const parkings=new Map<string,WorkspaceAccessOverlay['parkings'][number]>(),parkingOwners=new Map<string,string>();
    for(const access of mapAccess.values){const sectorId=access.placeId;
      for(const parking of access.parkings)if(!parking.tombstonedAt&&(shownSection==='access'&&sectorId===selectedPlace?.placeId||parking.placeIds.some(id=>mapContainerContext.parkingPlaceIds.includes(id)))){
        parkings.set(parking.parkingId,{parkingId:parking.parkingId,name:parking.name,estimated:parking.estimated,obsolete:Boolean(parking.obsolete),
          unverifiedName:Boolean(fieldVerification(parking,'name')),coordinate:parking.location.coordinates});
        parkingOwners.set(parking.parkingId,parking.placeIds.find(id=>mapContainerContext.accessSectorIds.includes(id))??
          parking.placeIds.find(id=>mapContainerContext.parkingPlaceIds.includes(id))??sectorId);
      }
    }
    if(shownParking&&!parkings.has(shownParking.parkingId))parkings.set(shownParking.parkingId,shownParking);
    return {sectorId:mapAccess.values[0]!.placeId,parkings:parkingVisible?[...parkings.values()]:[],lines:workspaceAccessLines(mapAccess.values,(name,parking)=>approachDisplayName(name,parking,explorerT)),
      passages:workspacePassageMarkers(mapAccess.values),...labels,
      onParking:parkingId=>openAccessCard(`access-parking-${parkingId}`,parkingOwners.get(parkingId)),onPaths:choices=>{
        if(choices.length===1)openAccessCard(`access-path-${choices[0]!.approachId}-${choices[0]!.pathId}`,choices[0]!.sectorId);else setAccessPathChoices(choices);
      }};
  },[shownSection,selectedPlace?.placeId,selectedPlaceId,selectedParking,parkingVisible,mapAccess.values,mapContainerContext.parkingPlaceIds,mapContainerContext.accessSectorIds,openAccessCard,t]);
  const googleFeatureFallback=useMemo(()=>googleUnsupportedReason({
    ...(editorMap?.geometryDraft?{geometryDraft:editorMap.geometryDraft}:{}),...(editorMap?.approachDraft?{approachDraft:editorMap.approachDraft}:{}),...(editorMap?.trailDraft?{trailDraft:editorMap.trailDraft}:{}),...(editorMap?.sketchDraft?{sketchDraft:editorMap.sketchDraft}:{}),
    ...(accessOverlay?{accessOverlay}:{}),selectingScanCells}),[editorMap,accessOverlay,selectingScanCells]);
  useEffect(()=>{if(viewMode==='GOOGLE_3D'&&googleFeatureFallback){setCesiumError(googleFeatureFallback);setViewMode('DGT_2D');}},[viewMode,googleFeatureFallback]);
  const searchAreaDraft=useMemo(()=>{
    if(createOpen&&!createdInline&&!queuedInline&&createKind==="SEARCH_AREA"){
      const radius=SearchAreaRadiusMetresSchema.safeParse(createRadius);
      if(radius.success&&Number.isFinite(createLongitude)&&Number.isFinite(createLatitude))
        return searchAreaDraftFootprint([createLongitude,createLatitude],radius.data);
    }
    if(detailsOpen&&selectedPlace?.kind==="SEARCH_AREA"&&selectedPlace.labelPoint&&searchRadiusPreview!==undefined)
      return searchAreaDraftFootprint(selectedPlace.labelPoint.coordinates,searchRadiusPreview);
    return undefined;
  },[createOpen,createdInline,queuedInline,createKind,createRadius,createLongitude,createLatitude,detailsOpen,selectedPlace,searchRadiusPreview]);
  const mapContainerFootprints=useMemo(()=>searchAreaDraft?[...containerFootprints,searchAreaDraft]:containerFootprints,[containerFootprints,searchAreaDraft]);
  // A container with sketch-placed Boulders, or one of those Boulders, offers the whole cluster for correction.
  // Online, the editor loads the full sibling list itself, so a lone selected sketch Boulder is enough to start.
  const selectedSketchCluster=useMemo<SketchClusterIntent|undefined>(()=>{
    if(!selectedPlace)return undefined;
    const parentPlaceId=selectedPlace.kind==='BOULDER'?selectedPlace.parentPlaceId:selectedPlace.placeId;
    if(!parentPlaceId)return undefined;
    const boulders=contextPlaces.filter((place):place is SketchBoulder=>isSketchBoulder(place)&&place.parentPlaceId===parentPlaceId);
    if(boulders.length<2&&!(offline.online&&isSketchBoulder(selectedPlace)))return undefined;
    return {parentPlaceId,parentName:contextPlaces.find(place=>place.placeId===parentPlaceId)?.name,boulders};
  },[selectedPlace,contextPlaces,offline.online]);
  // Desktop Escape climbs one level without moving the camera, then closes at the top.
  // Phones use Escape for the sheet; fields, menus and dialogs keep their own Escape.
  useEffect(()=>{
    // Measure and Inspect own Escape while active (they cancel the tool).
    if(compactLayout||!detailsOpen||!selectedPlace||measuring||inspectingPoint)return;
    const escape=(event:globalThis.KeyboardEvent)=>{
      if(event.key!=='Escape'||event.defaultPrevented||document.querySelector('.ant-modal-root .ant-modal,.ant-drawer-open,.ant-dropdown:not(.ant-dropdown-hidden),.ant-select-dropdown:not(.ant-select-dropdown-hidden)'))return;
      // Text entry keeps Escape; checkboxes, switches and buttons (including ones left focused in a closed drawer) do not.
      const target=event.target as HTMLElement|null;
      if(target?.closest('textarea,select,[contenteditable="true"],input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"])'))return;
      event.preventDefault();const parent=selectedAncestry.at(-1);
      if(parent)navigateMapSelection({kind:'PLACE',placeId:parent.placeId});else closeMapSelection();
    };
    // Capture phase: focus left inside a closed antd drawer would otherwise swallow the key in the drawer's own handler.
    window.addEventListener('keydown',escape,true);return()=>window.removeEventListener('keydown',escape,true);
  },[compactLayout,detailsOpen,selectedPlace,selectedAncestry,navigateMapSelection,closeMapSelection,measuring,inspectingPoint]);
  useEffect(()=>{
    if(!pendingPlaceExploreId||selectedPlaceId!==pendingPlaceExploreId)return;
    const place=mapHierarchyPlaces.find(place=>place.placeId===pendingPlaceExploreId)
      ??(selectedPlace?.placeId===pendingPlaceExploreId?selectedPlace:undefined);
    if(!place)return;
    setPendingPlaceExploreId(undefined);
    // Rockexplorer frames the owner's opening box (outline, parkings, child containers); Rockdev adds nothing.
    const selection=placeSelection(place);
    if(!selection){setActionStatus(t('Not positioned'));return;}
    setExploreNode({...selection,revision:Date.now(),fitBounds:true});
  },[pendingPlaceExploreId,mapHierarchyPlaces,selectedPlace,selectedPlaceId]);
  const visibleDetectorCandidates=useMemo(()=>characteristicFilters.length?[]:
    filterMapCandidates(detectorCandidates,visibleVectorKinds,visibleVectorStages,{bustedOpportunities:showBustedOpportunities}).filter(candidate=>
      matchesOpportunitySource(candidateSourceKeys(candidate),opportunitySources)&&candidateMatchesRecordKind(candidate.candidateKind,inventoryKind)&&
      (!inventoryLifecycle||candidate.status===inventoryLifecycle)),
        [characteristicFilters.length,detectorCandidates,visibleVectorKinds,visibleVectorStages,inventoryKind,inventoryLifecycle,showBustedOpportunities,opportunitySources]);
  const discoveryOpportunities=useMemo(()=>orderedOpportunities(mapHierarchyPlaces,visibleDetectorCandidates,viewport?[(viewport.west+viewport.east)/2,(viewport.south+viewport.north)/2]:[-8,39]),[mapHierarchyPlaces,visibleDetectorCandidates,viewport]);
  const mapDetectorCandidates=useMemo(()=>withSelectedCandidateFootprint(visibleDetectorCandidates,selectedDetectorCandidateId,selectedDetectorCandidate),
    [visibleDetectorCandidates,selectedDetectorCandidateId,selectedDetectorCandidate]);
  useEffect(()=>{
    const places=new Map(mapHierarchyPlaces.map(place=>[place.placeId,place]));
    const candidates=new Map(visibleDetectorCandidates.map(candidate=>[candidate.candidateId,candidate]));
    const approaches=(effectiveViewMode==='DGT_2D'?mapAppearance.twoD:mapAppearance.threeD).approaches;
    const access=new Map(accessOverlay&&approaches?accessMapHits(accessOverlay).map(hit=>[hit.key,hit]):[]);
    const resolve=(hit:MapHit):MapHit|undefined=>{
      if(hit.kind==='PLACE'){const place=places.get(hit.id);return refreshMapHit(hit,place?placeMapHit(place,undefined,
        place.parentPlaceId?contextPlaces.find(parent=>parent.placeId===place.parentPlaceId)?.name:undefined):undefined);}
      if(hit.kind==='CANDIDATE'){const candidate=candidates.get(hit.id);return refreshMapHit(hit,candidate?candidateMapHit(candidate):undefined);}
      if(hit.kind==='APPROACH'||hit.kind==='PARKING')return refreshMapHit(hit,access.get(hit.key));
      if(hit.kind==='SCAN_CELL'){
        const feature=scanCoverageVisible&&discoveryProgress.coverage?.features.find(feature=>String(feature.id)===hit.id);
        return refreshMapHit(hit,feature?scanMapHit(feature):undefined);
      }
      if(hit.kind==='AUTHORITY_ROUTE'&&!officialRoutes.features.some(f=>f.authorityRoute?.routeId===hit.id))return;
      if(hit.kind==='ROAD'&&!osm.layers.roads||hit.kind==='TRAIL'&&!(hit.objectType==='Via ferrata'?osm.layers.viaFerratas:osm.layers.trails)||hit.kind==='POI'&&!osm.layers.pois)return;
      return hit;
    };
    setMapHits(current=>current?reconcileMapHitCollection(current,resolve):current);
    setHighlightedHit(current=>current?resolve(current):current);
    if(mapHitDetail){const next=resolve(mapHitDetail);if(next!==mapHitDetail){setMapHitDetail(next);
      // An invalidated detail becomes an empty chooser, never an unrelated
      // result. Back navigation and the original hierarchy remain available.
      if(!next)setMapHits(collectMapHits([],{...(selectedPlaceId?{contextPlaceId:selectedPlaceId}:{})}));}}
  },[mapHierarchyPlaces,contextPlaces,visibleDetectorCandidates,osm.layers,scanCoverageVisible,discoveryProgress.coverage,
    mapAppearance,effectiveViewMode,accessOverlay,officialRoutes.features,mapHitDetail,selectedPlaceId]);
  const zoomToMapHits=useCallback(()=>{
    if(!mapHits)return;const bounds=mapHitBounds(mapHits.hits);if(!bounds)return;
    const [[w,s],[e,n]]=bounds;
    setExploreNode({node:{kind:'COUNT_GROUP',key:'hit-chooser',point:mapHits.coordinate??[(w+e)/2,(s+n)/2],bounds,
      immediateMemberCount:mapHits.hits.length,underlyingPlaceCount:mapHits.hits.length,children:[],nextExpansionZoom:Math.min(22,mapHits.zoom??Math.ceil(viewport?.zoom??14)+2)},revision:Date.now()});
  },[mapHits,viewport?.zoom]);
  const creatableKinds:CreatablePlaceKind[] = (["BOULDER", "SEARCH_AREA"] as CreatablePlaceKind[]).filter((kind) =>
    offline.online ? (kind === "BOULDER" ? bootstrap?.capabilities.canAddBoulder : bootstrap?.capabilities.canCreate) === true:
      kind==="BOULDER"&&offline.canCapture("rockdev.boulder.add"));
  const canCreate = creatableKinds.length > 0;
  // Cliffs and routes are created through the owner's roped batch, connected; offline they are added from a sector's Routes panel.
  const canCreateRoped=offline.online&&bootstrap?.capabilities.canCreate===true;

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

  const googleRasterStates=useMemo(()=>raster.threeDStates.map(state=>({...state,visible:false})),[raster.threeDStates]);
  const chosenRasterStates=effectiveViewMode==='CESIUM_3D'?raster.threeDStates:effectiveViewMode==='GOOGLE_3D'?googleRasterStates:raster.states;
  const activeRasterStates=useMemo(()=>fixedRasterOrder(chosenRasterStates),[chosenRasterStates]);
  const setActiveRasterStates=useCallback((next:typeof raster.states|((previous:typeof raster.states)=>typeof raster.states))=>{
    const states=typeof next==='function'?next(activeRasterStates):next;
    if(effectiveViewMode==='CESIUM_3D'){raster.setThreeDStates(states);return;}
    raster.setStates(states);
    if(effectiveViewMode==='GOOGLE_3D'&&states.some(state=>state.visible&&state.opacity>0)){
      setCesiumError('Google 3D cannot drape DGT or geology layers. This layer is shown in MapLibre; return to 3D to reuse the loaded native map.');setViewMode('DGT_2D');
    }
  },[effectiveViewMode,activeRasterStates,raster.setThreeDStates,raster.setStates]);
  const visibleRasters=raster.layers.filter(layer=>activeRasterStates.some(s=>s.id===layer.id&&s.visible&&s.opacity>0)&&
    layer.availability==='READY'&&(offline.online||layer.delivery==='IMMUTABLE')&&(!viewport||viewport.zoom>=layer.minimumZoom));
  const pathSource:import('@topomare/rockdev-contracts').PathSource={sourceId:effectiveViewMode!=='DGT_2D'?'google-photorealistic':('map-display:'+mapAppearance.twoD.basemap).slice(0,240),
    edition:effectiveViewMode!=='DGT_2D'?'current':String(mapCatalog?.catalogVersion??'unknown').slice(0,240),kind:'IMAGERY',permission:effectiveViewMode!=='DGT_2D'?'BLOCKED':'UNKNOWN',recordedAt:new Date().toISOString()};
  const pathSources:import('@topomare/rockdev-contracts').PathSource[]=[pathSource,...visibleRasters.flatMap(layer=>layer.sources.map(source=>({sourceId:source.sourceId,
    edition:source.sourceSha256,kind:'IMAGERY' as const,permission:'UNKNOWN' as const,permissionReference:source.license,recordedAt:new Date().toISOString()})))].slice(0,32);
  const mapAttributions=workspaceMapAttributions(displayMapCatalog,mapAppearance.twoD.basemap,effectiveViewMode==='DGT_2D',
    !!((osm.layers.trails||osm.layers.viaFerratas)&&osmTrails.length||osmPoisAvailable&&(osm.layers.roads||osm.layers.pois)),visibleRasters);
  mapAttributions.push(...thematic.layers.filter(l=>thematic.states.some(s=>s.id===l.id&&s.visible)).flatMap(l=>l.sourceUrl?[{text:l.attribution,url:l.sourceUrl}]:[]));
  const stateOptions = useMemo(
    () => states.map((value) => ({ value, label: t(statePresentation[value].label) })),
    [t],
  );

  const updateDraftMarker = useCallback((coordinate: [number, number]) => {
    if (!isValidDraftMarkerCoordinate(coordinate)) {
      setError("Marker coordinates must be inside the world map.");
      return;
    }
    setError(undefined);
    setDraftMarker(coordinate);
    setCanvasTool("BROWSE");
  }, []);

  const queuedReceipt=offline.queue.find(entry=>entry.batch.batchId===queuedInline?.batchId)?.receipt;
  const queuedReceiptStage=queuedReceipt&&"stage" in queuedReceipt?queuedReceipt.stage:undefined;
  const [syncedPlaceError, setSyncedPlaceError] = useState<string>();
  const [syncedPlaceRetry, setSyncedPlaceRetry] = useState(0);
  useEffect(() => {
    if (!queuedInline || !["APPLIED","COMMITTED"].includes(queuedReceiptStage??"") || !offline.online) return;
    let cancelled = false;
    setSyncedPlaceError(undefined);
    void (async()=>{
      const placeId=queuedReceipt&&"schemaVersion" in queuedReceipt&&(queuedReceipt.schemaVersion===9||queuedReceipt.schemaVersion===10)?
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
      if (values.kind!=='BOULDER'&&values.kind!=='CLIFF'&&pendingPhotos(manualPhotos).length) throw new Error("Remove the selected photos before creating a different kind of place.");
      if (values.kind==='CLIFF'?!canCreateRoped:!creatableKinds.includes(values.kind)) throw new Error("This place kind is not available with your current access");
      const placeName=resolvePlaceCreationName({
        kind:values.kind,mutationId:createMutationId,name:values.name,
        ...(!isUnlocatedCreation?{longitude:values.longitude,latitude:values.latitude}:{}),
      });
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
        name: placeName,
        location,
      };
      if(values.kind==='CLIFF'){
        // A cliff is created like a boulder, then gets its photos and routes the way a boulder gets problems.
        if(!offline.online)throw new Error("Connect to add a cliff. A boulder can also be saved offline.");
        if(!selectedParent)throw new Error("Choose the sector this cliff belongs to");
        const fix=locationFix.current,gps=fix&&fix.coordinate[0]===values.longitude&&fix.coordinate[1]===values.latitude?fix:undefined;
        const base=ropedCreationRecord(createMutationId,'CLIFF',selectedParent.placeId,placeName);
        const session=cliffSave.current?.key.startsWith(createMutationId+'|')?cliffSave.current:undefined;
        const observedAt=gps?.observedAt??session?.key.split('|')[1]??new Date().toISOString();
        const record={...base,spatial:ropedPlaceSpatial({kind:'CLIFF',point:[values.longitude,values.latitude],uncertaintyMetres:gps?.accuracy??null,
            method:gps?'GPS':'MANUAL',observedAt,outline:[],base:null}),
          cliff:{...base.cliff!,notes:values.notes?.trim()??'',...(values.routeKinds?.length?{routeKinds:[...values.routeKinds]}:{})}};
        const batch=ropedEditorBatch([{record,original:null}],crypto.randomUUID());
        batch.reason='Add a climbing place: a cliff';
        // A retried save of the same cliff keeps its mutation identity, so a lost acknowledgement never creates a second one.
        const key=`${createMutationId}|${observedAt}|${JSON.stringify(batch.commands)}`;
        if(session?.key===key)batch.mutationId=session.mutationId;else cliffSave.current={key,mutationId:batch.mutationId};
        const saved=(await saveRopedBatch(batch)).records[0]!;cliffSave.current=undefined;
        photoUploads.bind(manualPhotosKey,saved.id);
        setCreatedInline({placeId:saved.id,name:saved.name,kind:'CLIFF'});
        if(bootstrap?.capabilities.canAddPhoto)void photoUploads.upload(manualPhotosKey);
        setCreateParentContextId(undefined);setParentCandidates(undefined);setDraftMarker(undefined);setCanvasTool("BROWSE");
        createForm.resetFields();setSelectedPlaceId(saved.id);setSelectedPlaceRecord(undefined);setDetailsOpen(false);
        refreshPlaces();setActionStatus("Cliff saved and shared with RockDB.");
        return;
      }
      if(!offline.online){
        if(values.kind!=="BOULDER")throw new Error("Only geotagged Boulder drafts can be saved offline");
        if(values.parentPlaceId)throw new Error("Clear the group selection before saving this offline Boulder");
        const localPlaceId=crypto.randomUUID();
        const selected=await photoUploads.offlinePhotosV9(manualPhotosKey,{referenceKind:"LOCAL_PLACE",localPlaceId},[createMutationId]);
        const batch=await offline.queueOperations([{kind:"BOULDER_CREATE",
          operationId:createMutationId,localPlaceId,
          observedAt:new Date().toISOString(),name:placeName,
          ...(values.notes?.trim()?{notes:values.notes.trim()}:{}),
          featureKind:values.featureKind??"BOULDER",location,positionSource:photoPositionSource(photoGps,values.longitude,values.latitude)},...selected.operations],selected.objects);
        photoUploads.queued(manualPhotosKey,batch.batchId);
        setQueuedInline({batchId:batch.batchId,name:placeName,
          featureId:(batch.schemaVersion===9||batch.schemaVersion===10)&&batch.operations[0]?.kind==="BOULDER_CREATE"?
            batch.operations[0].localPlaceId:""});
        setDraftMarker(undefined);setCanvasTool("BROWSE");createForm.resetFields();
        setActionStatus("Geotagged Boulder saved in your offline queue. Its original coordinates will sync on reconnect.");
        return;
      }
      if (values.kind === "SEARCH_AREA" && !SearchAreaRadiusMetresSchema.safeParse(values.radiusMetres).success) {
        throw new Error("Choose a radius from 5 to 500 metres.");
      }
      const result = offline.online
        ? values.kind === "SEARCH_AREA"
          ? await createPointProposal({
            ...common,
            kind: "SEARCH_AREA",
            radiusMetres: SearchAreaRadiusMetresSchema.parse(values.radiusMetres),
            searchTarget: values.searchTarget ?? "BOULDERS",
          })
          : values.kind === "REGION"
          ? await createPointProposal({ ...common, kind: "REGION" })
          : values.kind === "BOULDER"
            ? isUnlocatedCreation ? await createBoulder({mutationId:createMutationId,name:placeName,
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
        setPlaceFeed(insertCreatedPlace(createdPlace));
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

  const cancelPhotoRead=()=>{
    photoImportGeneration.current++;setPhotoImportBusy(false);
  };
  const manualPositionChanged=()=>{
    cancelPhotoRead();setPendingPhotoGps(undefined);setPhotoGps(undefined);setPhotoImportNotice(undefined);
  };
  const openCreate = (kind: CreatablePlaceKind|'CLIFF' = "REGION", parent?: RockdevPlaceV4, pickedCoordinate?:[number,number], method?:'coordinates'|'map'|'photo'|'location') => {
    openPanel('create',{keepSelection:true,next:{createOpen:true}});
    setDetailsCoordinate(undefined);setMeasuring(false);
    setTaskPanel(undefined);
    setMainView('map');
    setGeometryOpen(false);setPositionOpen(false);if(compactLayout)setLegendOpen(false);openPanelFull();
    if(pickedCoordinate)setDraftMarker(pickedCoordinate);
    if(createdInline||queuedInline){setCreatedInline(undefined);setQueuedInline(undefined);setCreateMutationId(undefined);}
    if(createMutationId&&!createdInline&&!queuedInline){
      if(method||pickedCoordinate){cancelPhotoRead();setProposalMethod(method??'map');}
      if(pickedCoordinate){manualPositionChanged();createForm.setFieldsValue({longitude:Number(pickedCoordinate[0].toFixed(6)),latitude:Number(pickedCoordinate[1].toFixed(6)),unlocated:false});}
      setCreateOpen(true);return createMutationId;
    }
    const allowedKind = kind==='CLIFF'?(canCreateRoped?kind:creatableKinds.includes('BOULDER')?'BOULDER':undefined):creatableKinds.includes(kind) ? kind : creatableKinds[0];
    if (!allowedKind) return;
    setError(undefined);
    const mutationId=crypto.randomUUID();setCreateMutationId(mutationId);locationFix.current=undefined;cliffSave.current=undefined;
    setProposalMethod(method??'map');
    photoImportGeneration.current++;proposalPhotoAttachment.current=undefined;setPhotoGps(undefined);setPendingPhotoGps(undefined);setPhotoImportNotice(undefined);setPhotoImportBusy(false);

    setCreateParentContextId(offline.online?parent?.placeId:undefined);
    setParentCandidates(undefined);
    setParentCandidatesError(undefined);
    const parentCoordinate = parent
      ? parent.kind === "BOULDER" ? parent.location?.coordinates : parent.labelPoint?.coordinates
      : undefined;
    const coordinate = method==='photo'?undefined:pickedCoordinate ?? draftMarker ?? parentCoordinate;
    createForm.resetFields();
    createForm.setFieldsValue({
      kind: allowedKind,
      featureKind:"BOULDER",
      radiusMetres: SEARCH_AREA_RADIUS_DEFAULT_METRES,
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

  // One Add climbing place for boulders and cliffs alike (user, 2026-11-12): what it is is chosen inside the task.
  const climbingPlaceKind=():'BOULDER'|'CLIFF'=>creatableKinds.includes('BOULDER')?'BOULDER':'CLIFF';
  const startAdd=(intent:AddIntent)=>{
    if(intent==='CLIMBING_FACILITY'){setFacilityEditor(draftMarker?{coordinate:draftMarker}:{});return;}
    const draftKind=createForm.getFieldValue('kind');
    if(createMutationId&&!createdInline&&!queuedInline&&(intent==='SEARCH_AREA')!==(draftKind==='SEARCH_AREA')){
      setError(intent==='CLIMBING_PLACE'?'Finish or discard your current scouting area before adding a climbing place.':'Finish or discard your current climbing place before marking a scouting area.');
      openPanel('create',{keepSelection:true,next:{createOpen:true}});setCreateOpen(true);openPanelFull();return;
    }
    openCreate(intent==='CLIMBING_PLACE'?climbingPlaceKind():intent,undefined,undefined,'map');
  };
  const choosePositionSource=(method:'coordinates'|'map'|'photo'|'location')=>{
    cancelPhotoRead();setProposalMethod(method);setError(undefined);
    if(method==='location'){
      if(!navigator.geolocation){setPhotoImportNotice('GPS positioning is unavailable. Pick the position on the map or enter coordinates.');return;}
      setPositionLocating(true);
      navigator.geolocation.getCurrentPosition(position=>{setPositionLocating(false);const coordinate:[number,number]=[position.coords.longitude,position.coords.latitude];
        locationFix.current={coordinate:[Number(coordinate[0].toFixed(6)),Number(coordinate[1].toFixed(6))],accuracy:Math.round(position.coords.accuracy*10)/10,observedAt:new Date(position.timestamp).toISOString()};
        createForm.setFieldsValue({longitude:Number(coordinate[0].toFixed(6)),latitude:Number(coordinate[1].toFixed(6)),unlocated:false});
        setDraftMarker(coordinate);setDiscoveryLocate(current=>({coordinate,revision:(current?.revision??0)+1}));
        setPhotoImportNotice(position.coords.accuracy>50?'Current location recorded, but GPS accuracy is low. Check the position on the map.':'Current location recorded. Adjust it on the map if needed.');},
      ()=>{setPositionLocating(false);setPhotoImportNotice('GPS is unavailable. Pick the position on the map or enter coordinates.');},
      {enableHighAccuracy:true,timeout:20000,maximumAge:10000});
    }
  };

  const applyPhotoGps=(coordinate:[number,number])=>{
    createForm.setFieldsValue({longitude:Number(coordinate[0].toFixed(6)),latitude:Number(coordinate[1].toFixed(6)),unlocated:false});
    setPhotoGps(coordinate);setPendingPhotoGps(undefined);setDraftMarker(coordinate);
    setDiscoveryLocate(current=>({coordinate,revision:(current?.revision??0)+1}));
    setPhotoImportNotice('Photo GPS records the camera location. Check or correct the position before creating the place.');
  };
  const importPhotoProposal=async(file:File,replace=false)=>{
    if(!creatableKinds.includes('BOULDER')||!(offline.online?bootstrap?.capabilities.canAddPhoto:offline.canCapture('rockdev.photo.add')))return;
    if(!['image/jpeg','image/png','image/webp'].includes(file.type)||!file.size||file.size>(offline.online?64:32)*1024**2){
      setError(`Choose a JPEG, PNG, or WebP photo no larger than ${offline.online?64:32} MiB.`);return;
    }
    if(createMutationId&&!createdInline&&!queuedInline&&createForm.getFieldValue('kind')!=='BOULDER'){
      setError('Finish or discard your current place draft before proposing a Boulder from a photo.');openPanel('create',{keepSelection:true,next:{createOpen:true}});setCreateOpen(true);return;
    }
    const hadCoordinates=!!createMutationId&&!createdInline&&!queuedInline&&
      (Number.isFinite(createForm.getFieldValue('longitude'))||Number.isFinite(createForm.getFieldValue('latitude')));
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
    }catch{if(generation===photoImportGeneration.current)setPhotoImportNotice('Photo GPS could not be read. Enter coordinates or pick a point on the map; the photo remains attached.');}
    finally{if(generation===photoImportGeneration.current)setPhotoImportBusy(false);}
  };

  const openRenamePlace = async (place: RockdevPlaceV4) => {
    try {
      const detail = offline.online ? await loadPlaceDetail(place.placeId) : undefined;
      setRenamePlaceRecord(detail?.place ?? place);
    } catch (error) { setError(error instanceof Error ? error.message : "Could not load this place"); }
  };

  const canRenamePlace = (_place: RockdevPlaceV4) => offline.online?bootstrap?.capabilities.canTransition===true:offline.canCapture("rockdev.location.transition");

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
      setPlaceFeed(removeDeletedPlace(place.placeId));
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

  const changeMapViewMode=useCallback((mode:MapViewMode)=>{
    setMapContext(undefined);
    if(mode==='DGT_2D'){setViewMode(mode);return;}
    const provider=choosePreferred3DProvider(map3DConfiguration.value,mapAdmissions,effectiveProviderPreference,last3DProvider.current);if(!provider)return;
    if(provider==='google-maps'&&googleFeatureFallback){setCesiumError(googleFeatureFallback);setViewMode('DGT_2D');return;}
    if(cesiumError){setCesiumError(undefined);setCesiumAttempt(value=>value+1);}
    last3DProvider.current=provider;setViewMode(providerMode(provider));
  },[cesiumError,map3DConfiguration.value,mapAdmissions,googleFeatureFallback,effectiveProviderPreference]);
  const changeDevelopmentProvider=useCallback((provider:Map3DProvider)=>{
    if(!map3DConfiguration.value?.development?.active||(!mapAdmissions[provider]&&!canStart3D(map3DConfiguration.value,provider)))return;
    // Keep the existing grant-scoped diagnostic shortcut consistent with the
    // administrator's session choice instead of overriding a pin invisibly.
    if(bootstrap?.capabilities.canAdmin)changeProviderPreference(provider);
    if(provider==='google-maps'&&googleFeatureFallback){setCesiumError(googleFeatureFallback);setViewMode('DGT_2D');return;}
    setMapContext(undefined);setCesiumError(undefined);setCesiumAttempt(value=>value+1);
    last3DProvider.current=provider;setViewMode(providerMode(provider));
  },[map3DConfiguration.value,mapAdmissions,googleFeatureFallback,bootstrap?.capabilities.canAdmin,offline.actorId]);
  const map3DFailure=useCallback((provider:Map3DProvider,message:string)=>{
    recordMapAdmission(provider,false);
    // A Cesium start that fails (e.g. its shared Google tile quota is used up) falls back to Google 3D whenever Google can
    // start, even when Cesium is the pinned preference. Editors stay in MapLibre: Google 3D cannot edit drafts.
    const fallback=provider==='cesium-ion'&&!googleFeatureFallback?choosePreferred3DProvider(map3DConfiguration.value,mapAdmissions,effectiveProviderPreference,'google-maps',provider)??
      (mapAdmissions['google-maps']||canStart3D(map3DConfiguration.value,'google-maps')?'google-maps':undefined):undefined;
    setCesiumError(message+(fallback?' Falling back to Google 3D.':' Continue in MapLibre.'));
    if(fallback){last3DProvider.current=fallback;setViewMode(providerMode(fallback));}else setViewMode('DGT_2D');
  },[map3DConfiguration.value,mapAdmissions,recordMapAdmission,googleFeatureFallback,effectiveProviderPreference]);
  const inspectRasterLayer=useCallback((id:string)=>{setCanvasTool('INSPECT');setTerrainTool('NONE');raster.setInspectLayer(id);},[raster.setInspectLayer]);
  const presentation:MapPresentation={basemap:mapAppearance.twoD.basemap,underlays:activeRasterStates,
    overlays:{roads:osm.layers.roads,trails:osm.layers.trails,viaFerratas:osm.layers.viaFerratas,pois:osm.layers.pois,
      approaches:(effectiveViewMode==='DGT_2D'?mapAppearance.twoD:mapAppearance.threeD).approaches,scanCoverage:scanCoverageVisible},
    filters:{kinds:visibleVectorKinds,stages:visibleVectorStages,characteristics:characteristicFilters,archived:includeArchived}};
  const mapLegendView=<><MapBasemapControl value={mapAppearance.twoD.basemap} disabled={effectiveViewMode!=='DGT_2D'}
    onChange={basemap=>setMapAppearance(current=>({...current,twoD:{...current.twoD,basemap}}))}/>
    <MapLayerControl viewMode={effectiveViewMode} onViewModeChange={changeMapViewMode} threeDToggle={false}
    {...(cesiumUnavailableReason?{threeDUnavailableReason:cesiumUnavailableReason}:{})}
    threeDLoading={cesiumLoading}/></>;
  const mapLegendRasters=<>
    {rasterSource?<Alert type="info" message={t("Candidate source is pinned")} action={<Button size="small" onClick={()=>setRasterSource(undefined)}>{t("Use current")}</Button>}/>:null}
    <RasterLayerPanel compact layers={raster.layers} states={activeRasterStates} onChange={setActiveRasterStates}
      rockTypes={raster.rockTypes}
      {...(viewport?{viewport}:{})} onOpenMap={setLegendMap}
      threeD={effectiveViewMode==='CESIUM_3D'} online={offline.online} error={raster.error??rasterTileError}
      inspection={raster.inspection} inspecting={raster.inspecting} inspectLayer={raster.inspectLayer}
      onInspect={inspectRasterLayer}/>
  </>;
  const mapInteractionNotices=<>
    {draftMarker&&!editorMap&&!createOpen?<div className="draft-marker-sheet">
      <Typography.Text strong>{t("Draft marker")}</Typography.Text>
      <Typography.Text type="secondary">{draftMarker[1].toFixed(6)}, {draftMarker[0].toFixed(6)}</Typography.Text>
      {nearbyDraftPlace?<Alert type="warning" showIcon message={t("Existing location within {distance} m",{distance:Math.round(nearbyDraftPlace.distance)})} description={t("Open it instead of creating a duplicate.")}/>:null}
      <Space wrap size="small">
        {nearbyDraftPlace?<Button size="small" onClick={()=>selectMapPlace(nearbyDraftPlace.place.placeId)}>{t("Open nearby")}</Button>:creatableKinds.includes('BOULDER')?<Button size="small" icon={<MapPinPlus size={15}/>} onClick={()=>openCreate('BOULDER')}>{t("Add boulder")}</Button>:null}
        <Button size="small" onClick={()=>setCanvasTool('PLACE_MARKER')}>{t("Move")}</Button>
        <Button size="small" danger onClick={()=>{setDraftMarker(undefined);setCanvasTool('BROWSE');}}>{t("Remove")}</Button>
      </Space>
    </div>:null}
    {trailFacts?<Alert type="info" closable onClose={()=>setTrailFacts(undefined)} message={trailFacts.name??trailFacts.ref??t('Mapped trail segment')}
      description={[trailFacts.trailClass?t(trailFacts.trailClass.toLocaleLowerCase().replaceAll('_',' ')):undefined,trailFacts.surface?t(trailFacts.surface):undefined,
        trailFacts.accessClass?t('access: {value1}',{value1:t(trailFacts.accessClass.toLocaleLowerCase())}):undefined,
        t('Mapped trail segment—not a route recommendation. Unknown access does not imply permission.')].filter(Boolean).join(' · ')}/>:null}
  </>;
  const candidateLayerMessage=!offline.online?'Discovery candidates need an online connection.':detectorError??detectorStatusError;
  const connectivityAlert=!offline.online?<Alert className="rockdev-alert" type="warning" showIcon
    message={t("Connection required for live Rockdev actions")}
    description={offlineFieldEnabled&&offline.unlocked?
      t("You can save a geotagged Boulder draft now. Reconnect to refresh records and sync saved work."):
      t("Reconnect to refresh records and save changes. Any protected field draft stays on this device.")}
    action={<Button onClick={()=>setReloadVersion(value=>value+1)}>{t("Retry")}</Button>}/>:null;
  // Rockexplorer's one rule for the sheet's share of the map; its MapView reads the same detent from the panel host.
  const mapBottomInset=mapSheetInset(panelOpen,sheetDetent,window.innerHeight,compactLayout);
  // Switching Map and List keeps an open place, candidate or editor; tools, modes and map-only surfaces close.
  const changeMainView=(next:MainView)=>{
    setMainView(next);if(compactLayout)setLegendOpen(false);setCanvasTool("BROWSE");setMobileSearchOpen(false);
    const surface=panelSurface(panelSnapshotRef.current);
    if(surface==='create'||surface==='geometry'||surface==='position'){openPanelFull();return;}
    if(surface==='place'||surface==='candidate'){openSelectionCard();return;}
    closePanel();
    if(next==='map'&&hasSearch){setPanelOpen(true);setSheetDetent('near-full');}
  };
  const mobileSearchVisible=mobileSearchOpen||filtersOpen;
  const closeMobileSearch=()=>{setMobileSearchOpen(false);setFiltersOpen(false);};
  const closeMobileAccountMenu=()=>window.dispatchEvent(new Event('topomare:close-account-menu'));
  // A finished editor returns to what it was opened from, or closes the panel.
  const finishEditor=()=>{if(panelStackRef.current.length)backPanel();else closePanel();};
  // Opening hides editors without discarding their drafts; My work lists them for resuming.
  const openWorkspaceSection=(section:'discovery'|'administration')=>{
    openPanel(section,{next:{workspace:section}});
    closeMobileAccountMenu();setWorkspace(section);openPanelFull();if(compactLayout)setLegendOpen(false);
  };
  const openImports=(location:ImportsLocation)=>{
    openPanel(importPanelKey(location),{keepSelection:true,next:{workspace:'places',taskPanel:'imports',imports:location}});
    closeMobileAccountMenu();setImportsLocation(location);setWorkspace('places');setTaskPanel('imports');openPanelFull();
    if(compactLayout)setLegendOpen(false);
  };
  const openTaskPanel=(panel:TaskPanel)=>{
    openPanel('task:'+panel,{next:{workspace:'places',taskPanel:panel}});
    closeMobileAccountMenu();setWorkspace('places');setTaskPanel(panel);openPanelFull();if(compactLayout)setLegendOpen(false);
  };
  const openOfflineQueue=()=>{openPanel('queue',{next:{queueOpen:true}});setOfflineQueueOpen(true);openPanelFull();};
  const resumePlaceDraft=()=>{openPanel('create',{keepSelection:true,next:{createOpen:true}});setWorkspace('places');setMainView('map');setCreateOpen(true);openPanelFull();};
  const resumeTrailDraft=()=>{setPathWorkspaceView('trails');showTrails();authoredTrails.begin();};
  // Live editor drafts resume through their owning editor; device-registered drafts are merged in My work.
  const liveDrafts:LiveDraft[]=[
    ...(createMutationId&&!createdInline&&!queuedInline&&!createOpen?[{id:'place-create',kind:'PLACE_CREATE' as const,title:String(createForm.getFieldValue('name')||'Unfinished new place'),detail:'Saved on this device',onResume:resumePlaceDraft,onDiscard:()=>{createForm.resetFields();setCreateMutationId(undefined);}}]:[]),
    ...(positionTarget&&!positionOpen?[{id:'position',kind:'POSITION' as const,title:positionTarget.name,detail:'Saved on this device',onResume:showPositionDraft,onDiscard:()=>{setPositionTarget(undefined);setRestoredPosition(undefined);}}]:[]),
    ...(geometryIntent&&!geometryOpen?[{id:'boundary',kind:'BOUNDARY' as const,title:'Unsaved boundary',detail:'Saved on this device',onResume:showGeometryDraft,onDiscard:()=>{setGeometryIntent(undefined);setRestoredGeometry(undefined);}}]:[]),
    ...(authoredTrails.draft&&!(authoredTrails.open&&authoredTrails.editing)?[{id:'trail',kind:'TRAIL' as const,title:authoredTrails.draft.name||'Unnamed trail',
      detail:authoredTrails.draftSaved?'Saved on this device':'Open in this tab',onResume:resumeTrailDraft,onDiscard:()=>void authoredTrails.discard()}]:[]),
  ];
  const registeredDrafts=useRegisteredDrafts(offline.actorId);
  // Unfinished work lives in the device draft store, so a reload brings it back whatever the offline state.
  const [positionDraft,setPositionDraft]=useState<PositionDraft>(),[geometryDraft,setGeometryDraft]=useState<GeometryDraft>();
  const [restoredPosition,setRestoredPosition]=useState<PositionDraft>(),[restoredGeometry,setRestoredGeometry]=useState<GeometryDraft>();
  const [draftsRestored,setDraftsRestored]=useState(false);
  const createFields=Form.useWatch([],createForm) as Partial<CreateFields>|undefined;
  useEffect(()=>{const actor=offline.actorId;if(!actor)return;let active=true;setDraftsRestored(false);
    void (async()=>{
      const place=await readWorkspaceDraft<{mutationId:string;fields:Partial<CreateFields>}>(actor,'place-create').catch(()=>undefined);
      const position=await readWorkspaceDraft<{place:unknown;draft:PositionDraft}>(actor,'position').catch(()=>undefined);
      const boundary=await readWorkspaceDraft<{intent:ContainerGeometryIntent;draft:GeometryDraft}>(actor,'boundary').catch(()=>undefined);
      if(!active)return;
      if(place?.payload&&!createMutationId){createForm.setFieldsValue(place.payload.fields);setCreateMutationId(place.payload.mutationId);}
      if(position?.payload&&!positionTarget){const parsed=RockdevPlaceV5Schema.safeParse(position.payload.place);
        if(parsed.success&&parsed.data.kind==='BOULDER'){setRestoredPosition(position.payload.draft);setPositionTarget(parsed.data);}}
      if(boundary?.payload&&!geometryIntent){setRestoredGeometry(boundary.payload.draft);setGeometryIntent(boundary.payload.intent);}
      setDraftsRestored(true);
    })();
    return()=>{active=false;};
  // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per account.
  },[offline.actorId]);
  const keepDraft=useCallback((id:string,kind:DraftTaskKind,title:string,payload:unknown|undefined)=>{const actor=offline.actorId;if(!actor||!draftsRestored)return;
    if(payload===undefined){void discardWorkspaceDraft(actor,id).catch(()=>undefined);return;}
    return window.setTimeout(()=>void saveWorkspaceDraft({id,actorId:actor,kind,title,updatedAt:new Date().toISOString(),resume:{panel:'work'},payload}).catch(()=>undefined),500);
  },[offline.actorId,draftsRestored]);
  const placeDraftOpen=Boolean(createMutationId&&!createdInline&&!queuedInline);
  useEffect(()=>{const timer=keepDraft('place-create','PLACE_CREATE',String(createFields?.name||'Unfinished new place'),placeDraftOpen?{mutationId:createMutationId,fields:createForm.getFieldsValue(true)}:undefined);return()=>window.clearTimeout(timer);},[keepDraft,placeDraftOpen,createMutationId,createFields]);
  useEffect(()=>{const timer=keepDraft('position','POSITION',positionTarget?.name??'',positionTarget&&positionDraft?{place:positionTarget,draft:positionDraft}:undefined);return()=>window.clearTimeout(timer);},[keepDraft,positionTarget,positionDraft]);
  useEffect(()=>{const timer=keepDraft('boundary','BOUNDARY','Unsaved boundary',geometryIntent&&geometryDraft?{intent:geometryIntent,draft:geometryDraft}:undefined);return()=>window.clearTimeout(timer);},[keepDraft,geometryIntent,geometryDraft]);

  const draftCount=liveDrafts.length+registeredDrafts.drafts.filter(draft=>!liveDrafts.some(live=>live.id===draft.id)).length;
  const queueAttention=offline.queue.filter(offlineEntryNeedsAttention).length;
  const openRequest=useRef<(request:WorkspaceOpenRequest)=>void>(()=>undefined);
  useEffect(()=>subscribeWorkspaceOpen(request=>openRequest.current(request)),[]);
  openRequest.current=request=>{
    if(request.panel==='offline'||request.panel==='work'){openTaskPanel(request.panel);return;}
    if(request.panel==='osm'||request.panel==='paths'&&request.pathView==='osm'){openTaskPanel('osm');
      if(request.osmPoint)setOsmIntent({key:crypto.randomUUID(),view:'new',point:{key:crypto.randomUUID(),...request.osmPoint}});
      else if(request.candidate)setOsmIntent({key:crypto.randomUUID(),view:'mine',focus:{id:request.candidate}});return;}
    if(request.panel==='paths'){setTaskPanel(undefined);if(request.place)setSelectedPlaceId(request.place);
      setPathWorkspaceView(request.pathView==='approaches'||request.pathView==='parking'?'approaches':'trails');showTrails();
      if(request.trail)authoredTrails.inspect(request.trail);return;}
    if(request.panel==='discovery'){openWorkspaceSection('discovery');if(request.discoveryView)discoveryNavigation.navigate(request.discoveryView);
      if(request.candidate)selectDetectorCandidate(request.candidate);return;}
    if(request.candidate){setTaskPanel(undefined);selectDetectorCandidate(request.candidate);return;}
    if(request.place){setTaskPanel(undefined);setWorkspace('places');setMainView('map');selectMapPlace(request.place);if(request.tab)setPlaceTab(request.tab==='sync'||request.tab==='rockdb'?request.tab:normalizePlaceSection(request.tab));}
  };
  const canProposePhoto=!photoImportBusy&&creatableKinds.includes('BOULDER')&&
    (offline.online?bootstrap?.capabilities.canAddPhoto===true:offline.canCapture('rockdev.photo.add'));
  const hasRetainedPlaceDraft=Boolean(createMutationId&&!createOpen&&!createdInline&&!queuedInline);
  const addIntents:AddIntent[]=[...(creatableKinds.includes('BOULDER')||canCreateRoped?['CLIMBING_PLACE' as const]:[]),...(creatableKinds.includes('SEARCH_AREA')?['SEARCH_AREA' as const]:[]),...(offline.online&&bootstrap?.capabilities.canCreate?['CLIMBING_FACILITY' as const]:[])];
  const [menuOpen,setMenuOpen]=useState(false);
  const importsAccess=useImportAccess(offline.actorId,offline.online,menuOpen||taskPanel==='imports'||workspace==='administration');
  const mobilePropose=addIntents.length?<AddPlaceMenu intents={addIntents} onChoose={intent=>{setMenuOpen(false);startAdd(intent);}}/>:null;
  const filterState:ResultsFilterState={kind:inventoryKind,stage:inventoryLifecycle,characteristics:characteristicFilters,archive:browseArchive,
    mapKinds:visibleVectorKinds,mapStages:visibleVectorStages,showBustedSearchAreas,pendingOnly};
  const filterActions:ResultsFilterActions={onKind:kind=>{setInventoryKind(kind);if(kind==='CLIMBING_FACILITY'){changeInventoryLifecycle(undefined);setCharacteristicFilters([]);}},onStage:changeInventoryLifecycle,onCharacteristics:setCharacteristicFilters,
    onArchive:archive=>{setBrowseArchive(archive);setIncludeArchived(archive!=='ACTIVE');},onMapKinds:setVisibleVectorKinds,onMapStages:changeVisibleVectorStages,
    onShowBustedSearchAreas:setShowBustedSearchAreas,onPendingOnly:setPendingOnly};
  const destination:TaskDestination=taskPanel??(authoredTrails.open?'paths':workspace==='places'?'explore':workspace);
  const [accountTarget,setAccountTarget]=useState<HTMLElement|null>(null);
  useEffect(()=>setAccountTarget(document.getElementById('app-shell-mobile-workspace-actions')),[]);
  const quickView:QuickView=quickFeed??(inventoryLifecycle==='DEVELOPMENT_STARTED'?'started':inventoryLifecycle==='DEVELOPMENT_ADVANCED'?'advanced':
    browseSort==='last-edit'&&!inventoryLifecycle?'recent':'all');
  const chooseQuickView=(view:QuickView)=>{
    if(view==='needs-photos'||view==='incomplete-topos'){setQuickFeed(view);return;}
    setQuickFeed(undefined);
    if(view==='recent'){setInventoryLifecycle(undefined);setBrowseSort('last-edit');setBrowseMode('flat');return;}
    if(view==='started'||view==='advanced'){changeInventoryLifecycle(view==='started'?'DEVELOPMENT_STARTED':'DEVELOPMENT_ADVANCED');return;}
    setInventoryLifecycle(undefined);setBrowseSort('path');setBrowseMode('tree');
  };
  const mainViewOptions=[
    {value:'map',label:<span className="workspace-view-label"><MapIcon size={18} aria-hidden="true"/>{t('Map')}</span>},
    {value:'browse',label:<span className="workspace-view-label"><GitFork size={18} className="workspace-list-icon" aria-hidden="true"/>{t('List')}</span>},
  ];

  const globalNotices=<>
      {actionStatus ? <Alert className="rockdev-alert" type="info" showIcon message={t(actionStatus)} /> : null}
      {mainView==='browse'?connectivityAlert:null}
      {queuedInline&&!createOpen?<Alert className="rockdev-alert" type="info" message={t("Boulder creation is queued for sync")} action={<Button onClick={()=>{openPanel('create',{keepSelection:true,next:{createOpen:true}});setCreateOpen(true);openPanelFull();}}>{t("View queued boulder")}</Button>}/>:null}
      {bootstrap && (bootstrap.epochs.hierarchy !== 2 || bootstrap.epochs.activeClients !== 2)
        ? <Alert className="rockdev-alert" type="info" showIcon message={t("Workspace update in progress")}
            description={t("Editing will become available when the update finishes.")} /> : null}
      {applicationUpdateAvailable || bootstrapContractMismatch || catalogContractMismatch ? (
        <Alert className="rockdev-alert" type="warning" showIcon message={t("Update Rockdev")}
          description={applicationUpdateError ? tm(applicationUpdateError) : offline.online
            ? t(applicationUpdateAvailable ? "An update is ready for this page. Save any unfinished edits, then update. Protected field drafts will be kept." : "This page cannot read the current Rockdev data. Save any unfinished edits, then update. Protected field drafts will be kept.")
            : t("Go online to update this page. Protected field drafts will be kept.")}
          action={<Button disabled={!offline.online} loading={applicationUpdating}
            onClick={() => void applyApplicationUpdate()}>{t("Update Rockdev")}</Button>} />
      ) : null}
      {error&&!(createOpen&&!createdInline&&!queuedInline) ? <Alert className="rockdev-alert" type="error" showIcon message={t("Rockdev request failed")} description={tm(error)} /> : null}
      {bootstrapError && !bootstrapContractMismatch ? <Alert className="rockdev-alert" type="error" showIcon message={t("Workspace unavailable")} description={tm(bootstrapError)}
        action={<Button onClick={() => setReloadVersion(current => current + 1)}>{t("Retry")}</Button>} /> : null}
  </>;
  const stackedBack=useMemo(()=>panelBackText?{label:panelBackText,onBack:()=>panelNavigation.current.backPanel()}:undefined,[panelBackText]);
  return (
    <ExplorerProvider t={t} locale={dateLocale}><PanelBackContext.Provider value={stackedBack}>
      <WorkspaceNavigation canViewImports={!!importsAccess.access} destination={destination} pendingCount={offline.pendingCount} draftCount={draftCount}
        add={mobilePropose} menuOpen={menuOpen} onMenu={setMenuOpen} onDestination={destination=>{
          if(destination==='explore')closePanel();
          else if(destination==='imports')openImports({});
          else if(destination==='paths')showTrails();
          else if(destination==='offline'||destination==='work'||destination==='osm'||destination==='preferences'){closeMobileAccountMenu();openTaskPanel(destination);}
          else openWorkspaceSection(destination);
        }}/>
      {/* Phones open the same destination drawer from the app bar; the badge carries the drafts and unsynced changes the drawer lists. */}
      {compactLayout&&mobileMenuTarget?createPortal(<Button type="text" className="workspace-mobile-menu-toggle" icon={<Menu size={20}/>}
        aria-label={offline.pendingCount+draftCount?t('Menu, {count} items need attention',{count:offline.pendingCount+draftCount}):t('Menu')}
        aria-expanded={menuOpen} aria-controls="workspace-menu" onClick={()=>{closeMobileAccountMenu();setMenuOpen(open=>!open);}}>
        {offline.pendingCount+draftCount?<span className="workspace-menu-badge" aria-hidden="true"/>:null}</Button>,mobileMenuTarget):null}
      {accountTarget?createPortal(<div className="workspace-mobile-account-actions workspace-account-actions">
        <Button type="text" icon={<SlidersHorizontal size={17}/>} aria-current={destination==='preferences'?'page':undefined}
          onClick={()=>openTaskPanel('preferences')}>{t('Preferences')}</Button>
        {bootstrap?.capabilities.canAdmin?<Button type="text" icon={<Settings2 size={17}/>} aria-current={destination==='administration'?'page':undefined}
          onClick={()=>openWorkspaceSection('administration')}>{t('Administration')}</Button>:null}
      </div>,accountTarget):null}
      <Drawer id="workspace-filters" title={t('Filters')} open={filtersOpen} onClose={()=>setFiltersOpen(false)} placement={compactLayout?'bottom':'right'}
        height="80dvh" width={420} forceRender><ResultsFilters value={filterState} actions={filterActions} containerColors={containerAppearance.colors}/></Drawer>

      {/* List view shows these at the top of the list and desktop maps inside the map notice stack, so they never cover either;
          only the phone map floats them above the sheet. */}
      <div className="workspace-global-notices" data-view={mainView}>{compactLayout&&mainView==='map'?globalNotices:null}</div>
      {mapContext?<MapContextMenu point={mapContext} onClose={closeMapContext} actions={[
        {label:t('Add climbing place here'),disabled:!(creatableKinds.includes('BOULDER')||canCreateRoped),reason:t('Place creation is not available for this account'),
          run:()=>openCreate(climbingPlaceKind(),selectedPlace?.kind==='SECTOR'?selectedPlace:undefined,mapContext.coordinate)},
        {label:t('Mark scouting area here'),disabled:!creatableKinds.includes('SEARCH_AREA'),reason:t('Place creation is not available for this account'),run:()=>openCreate('SEARCH_AREA',undefined,mapContext.coordinate)},
        ...route.contextActions(mapContext.coordinate),
        {label:t('Open details'),run:()=>{openPanel('coordinate:'+mapContext.coordinate.join(','),{next:{coordinate:mapContext.coordinate}});setDetailsCoordinate(mapContext.coordinate);setMainView('map');openPanelFull();}},
        {label:t('Measure distance'),run:()=>{setCanvasTool('BROWSE');setTerrainTool('NONE');setPickingObjects(false);setInspectingPoint(false);setDistancePoints([mapContext.coordinate]);setMeasuring(true);}},
      ]}/>:null}
      {detailsCoordinate?<CoordinateDetailsPanel key={detailsCoordinate.join(',')} coordinate={detailsCoordinate} online={offline.online} onClose={closePanel}
        onRetryGeology={()=>setDetailsRetry(v=>v+1)} geology={<><GeologyContextDetails onOpenSheet={setLegendSheetCode} onOpenMap={setLegendMap}
          {...(contextGeology?{geology:contextGeology}:{})} geologyLoading={contextGeologyLoading} {...(contextGeologyError?{geologyError:contextGeologyError}:{})}
          {...(pointGeology&&pointGeology.coordinate.join(',')===detailsCoordinate.join(',')?{context:pointGeology}:{})} contextLoading={pointGeologyLoading} {...(pointGeologyError?{contextError:pointGeologyError}:{})}
          onHighlightUnit={unit=>{const request=++outlineRequest.current;setPointGeologyError(undefined);
            void (async()=>offline.online?loadGeologyOutline(unit,geologyRevision):offlineGeologyOutline(unit))().then(value=>{
              if(request===outlineRequest.current)setGeologyOutline(value);
            }).catch(error=>{if(request===outlineRequest.current)setPointGeologyError(error instanceof Error?error.message:'Unit outline unavailable');});}}/>
          {geologyOutline?<Button onClick={()=>{outlineRequest.current++;setGeologyOutline(undefined);}}>{t('Clear geological unit outline')}</Button>:null}</>}/>:null}
      <LnegSheetLegendDrawer code={legendSheetCode} onClose={()=>setLegendSheetCode(undefined)}/>
      <LnegMapLegendDrawer map={legendMap} onClose={()=>setLegendMap(undefined)}/>
      <Modal open={accessPathChoices.length>1} title={t('Choose an approach path')} footer={null} onCancel={()=>setAccessPathChoices([])}>
        <Space direction="vertical" style={{width:'100%'}}>{accessPathChoices.map(choice=><Button key={`${choice.approachId}:${choice.pathId}`}
          onClick={()=>openAccessCard(`access-path-${choice.approachId}-${choice.pathId}`,choice.sectorId)}>{choice.name}{accessPathChoices.filter(other=>other.name===choice.name).length>1?` · ${t('Route {value1}',{value1:accessPathChoices.filter(other=>other.name===choice.name).indexOf(choice)+1})}`:''}
          {choice.preferred?` · ${t('Preferred')}`:''}</Button>)}</Space>
      </Modal>
      <ExplorerWorkspace workspaceRef={mapWorkspace} navigating={route.navigating}
        className={`rockdev-map-workspace${!panelOpen?' panel-collapsed':''}${mainView==='browse'?' place-inventory-mode':''}`}
        view={mainView==='map'?'map':'list'} onView={value=>changeMainView(value==='map'?'map':'browse')}
        query={query} onQuery={value=>{setQuery(value);if(compactLayout)setLegendOpen(false);setCanvasTool('BROWSE');
          const searching=Boolean(value.trim()||inventoryLifecycle||inventoryKind||characteristicFilters.length);
          if(mainView==='map'&&searching){openPanel('search',{next:{searching:true}});setWorkspace('places');openPanelFull();}
          else if(mainView!=='map'||panelSurface(panelSnapshotRef.current)==='search')closePanel();}}
        loading={loading} onRefresh={()=>setReloadVersion(current=>current+1)} filtersOpen={filtersOpen} onFilters={()=>setFiltersOpen(open=>!open)}
        leading={!compactLayout?<Button className="workspace-menu-toggle" type="text" icon={<Menu size={20}/>} aria-label={t('Menu')}
          aria-expanded={menuOpen} aria-controls="workspace-menu" onClick={()=>setMenuOpen(open=>!open)}/>:null}
        actions={<>{canvasTool!=='BROWSE'?<Button type="primary" onClick={()=>{setCanvasTool('BROWSE');setTerrainTool('NONE');}}>{t(canvasTool.replaceAll('_',' ').toLowerCase())} · {t('Done')}</Button>:null}
          {draftCount?<Button onClick={()=>openTaskPanel('work')}>{t('{count} drafts',{count:draftCount})}</Button>:null}</>}
        chips={<AppliedFilterChips value={filterState} actions={filterActions}/>}
        list={<>        {mainView==='browse'||browseVisited?<ListSurface hidden={mainView!=='browse'} views={<ExploreQuickViews value={quickView} onChange={chooseQuickView}/>}>
          {mainView==='browse'?<div className="workspace-inline-notices">{globalNotices}</div>:null}
          {quickFeed?<WorkFeedList kind={quickFeed==='needs-photos'?'NEEDS_PHOTOS':'INCOMPLETE_TOPO'} online={offline.online} active={active&&mainView==='browse'}/>:null}
          {mainView==='browse'&&query.trim()?<SearchResults recordLabel="Rockdev places" records={<div hidden={!!quickFeed}><PlaceInventory key={offline.actorId??'anonymous'} active={mainView==='browse'&&!quickFeed} selectedPlaceId={selectedPlaceId} selectedCandidateId={selectedDetectorCandidateId} online={offline.online} offlinePlaces={offlinePlaces} draftIds={offlineDrafts.ids} query={query}
          {...(inventoryKind?{kind:inventoryKind}:{})} {...(inventoryLifecycle?{stage:inventoryLifecycle}:{})}
          archive={browseArchive} includeBusted={includeBusted} pendingReview={pendingOnly} mode={browseMode} sort={browseSort} characteristicFilters={characteristicFilters}
          refreshVersion={reloadVersion} onMode={setBrowseMode} onSort={setBrowseSort}
          onOpenPlace={selectMapPlace}
          onShowMap={showBrowsePlaceOnMap}
          onOpenCandidate={selectDetectorCandidate}
          onShowMedia={id=>{selectMapPlace(id);setPlaceTab('climbing');openPanelFull();}}/></div>} geography={geographicSearchResults}/>:<div hidden={!!quickFeed}><PlaceInventory key={offline.actorId??'anonymous'} active={mainView==='browse'&&!quickFeed} selectedPlaceId={selectedPlaceId} selectedCandidateId={selectedDetectorCandidateId} online={offline.online} offlinePlaces={offlinePlaces} draftIds={offlineDrafts.ids} query={query}
          {...(inventoryKind?{kind:inventoryKind}:{})} {...(inventoryLifecycle?{stage:inventoryLifecycle}:{})}
          archive={browseArchive} includeBusted={includeBusted} pendingReview={pendingOnly} mode={browseMode} sort={browseSort} characteristicFilters={characteristicFilters}
          refreshVersion={reloadVersion} onMode={setBrowseMode} onSort={setBrowseSort}
          onOpenPlace={selectMapPlace}
          onShowMap={showBrowsePlaceOnMap}
          onOpenCandidate={selectDetectorCandidate}
          onShowMedia={id=>{selectMapPlace(id);setPlaceTab('climbing');openPanelFull();}}/></div>}</ListSurface>:null}
</>}
        map={<>        <section className="rockdev-results" hidden={mainView!=='map'} aria-label={t("Development locations")} aria-busy={loading}>
          <div>
              <div className="rockdev-map-frame">
                {inspectingPoint?<Alert className="map-tool-hint" type="info" showIcon message={t('Click the map to inspect a point.')}
                  action={<Button size="small" onClick={()=>setInspectingPoint(false)}>{t('Cancel')}</Button>}/>:null}
                {measuring&&distancePoints.length===0?<Alert className="map-tool-hint" type="info" showIcon message={t('Click the map to start measuring.')}
                  action={<Button size="small" onClick={()=>setMeasuring(false)}>{t('Cancel')}</Button>}/>:null}
                {distancePoints.length>0?<DistanceMeasurePanel points={distancePoints} measuring={measuring} onUndo={()=>setDistancePoints(p=>p.slice(0,-1))}
                  onFinish={()=>setMeasuring(false)} onClear={()=>{setDistancePoints([]);setMeasuring(false);}}/>:null}
                <WorkspaceMap navigation={navigation.state} navigationMode={navigation.mode} onNavigationPan={()=>navigation.controller.follow(false)} poiCategories={poiPreferences.categories}
                  containerColors={containerAppearance.colors}
                  presentation={presentation}
                  creditContainer={creditContainer} mapAttributions={mapAttributions}
                  mapBottomInset={mapBottomInset}
                  mapRevealRevision={mapRevealRevision}
                  viewMode={effectiveViewMode} active={active&&mainView==='map'&&(displayMapCatalog!==undefined||mapCatalogError!==undefined||!offline.online)} locationSource={location.source}
                  locationStatus={location.status} onLocate={location.locate} onLocationOff={()=>location.toggle(false)} {...(location.recenter?{locationRecenterRequest:location.recenter}:{})}
                  retryRevision={cesiumAttempt} onAdmissionChange={recordMapAdmission}
                  {...(cesiumConfiguration?.selectionRevision ? {cesiumSelectionRevision:cesiumConfiguration.selectionRevision} : {})}
                  {...(googleConfiguration?.selectionRevision ? {googleSelectionRevision:googleConfiguration.selectionRevision} : {})}
                  {...(cesiumConfiguration?{cesiumCredentialStates:cesiumConfiguration.accounts}:{})}
                  {...(googleConfiguration?{googleCredentialStates:googleConfiguration.accounts}:{})}
                  labelsEnabled={osm.layers.names} onLoading={setCesiumLoading} onFailure={map3DFailure}
                  onRequireMapLibre={reason=>{setCesiumError(reason);setViewMode('DGT_2D');}}
                  hierarchyPlaces={mapHierarchyPlaces}
                  onMapHits={selectMapHits} {...(highlightedHit?{highlightedHit}:{})}
                  {...(hierarchyExpansion?{hierarchyExpansion}:{})} containerFootprints={mapContainerFootprints}
                  {...(selectedFootprint?{selectedFootprint}:{})}{...(selectedLocation?{selectedGeometry:selectedLocation}:{})}{...(frameSelection?{frameSelection}:{})}
                  footprintFocusRevision={footprintFocusRevision}
                  detectorCandidates={mapDetectorCandidates}
                  discoverySummary={discoverySummaryState?.filters===discoverySummaryFilters?discoverySummaryState.summary:undefined}
                  {...(discoveryProgress.coverage?{scanCoverage:discoveryProgress.coverage}:{})}
                  showScanCoverage={scanCoverageVisible}
                  scanCoverageStale={discoveryProgress.coverageStale}
                  coverageMode={coverageMode} coverageOpacity={coverageOpacity}
                  rasterLayers={raster.layers} rasterStates={activeRasterStates}
                  thematicFeatures={thematicFeatures}
                  nativeThematicLayers={thematic.nativeLayers} nativeThematicRevision={thematic.nativeRevision} onNativeThematicReport={thematic.reportNative}
                  onRasterError={setRasterTileError}
                  inspectCoordinate={measuring||inspectingPoint||pickingObjects||canvasTool==="INSPECT"} onInspectCoordinate={(coordinate,input)=>{
                    if(measuring){setDistancePoints(points=>points.length<200?[...points,coordinate]:points);return;}
                    if(inspectingPoint){setInspectingPoint(false);openPanel('coordinate:'+coordinate.join(','),{next:{coordinate}});setDetailsCoordinate(coordinate);openPanelFull();return;}
                    if(pickingObjects)setObjectCoordinate(previous=>({point:coordinate,revision:(previous?.revision??0)+1,...(input?{input}:{})}));else void raster.inspect(coordinate);}}
                  selectingScanCells={selectingScanCells} selectedScanCellIds={selectedScanCellIds} prioritySelection={prioritySelection.displayCells}
                  selectionMode={prioritySelection.mode} onSelectionGesture={g=>{void prioritySelection.gesture(g);}}
                  onScanCoverageSelect={cellId=>navigateMapSelection({kind:'SCAN_CELL',cellId,...(selectedPlaceId?{contextPlaceId:selectedPlaceId}:{})})}
                  {...(discoveryLocate ? {discoveryLocate} : {})}
                  showDetectorCandidates={offline.online}
                  imageryRefresh={imageryRefresh}
                  {...(selectedDetectorCandidateId
                    ? { selectedDetectorCandidateId }
                    : {})}
                  {...(selectedMapItemId ? { selectedPlaceId: selectedMapItemId } : {})}
                  onNodeSelect={selectMapNode}
                  cameraSelectionRevision={selectionRevision}
                  {...(exploreNode?{exploreNode}:{})}
                  {...(displayMapCatalog ? { mapCatalog:displayMapCatalog } : {})}
                  overlaySourceIds={osm.layers.trails||osm.layers.viaFerratas?osmTrails:[]}
                  trailsEnabled={osm.layers.trails} viaFerratasEnabled={osm.layers.viaFerratas}
                  roadsEnabled={osm.layers.roads}
                  {...(portablePackRevision ? {portablePackRevision} : {})}
                  terrainEnabled={false}
                  namesEnabled={osm.layers.names} poisEnabled={osm.layers.pois}
                  buildingsEnabled={false} hillshadeEnabled={false}
                  {...(geographicSelection ? { geographicSelection } : {})}
                  geographicLocateRevision={geographicLocateRevision}
                  terrainTool={terrainTool}
                  coordinatePicking={!!route.picking||(editorMap?.coordinatePicking??(createOpen&&!createdInline&&!queuedInline))}
                  online={offline.online}
                  markerPlacementEnabled={canvasTool === "PLACE_MARKER"}
                  {...(editorMap?.marker?{draftMarker:editorMap.marker}:draftMarker ? { draftMarker } : {})}
                  onSelect={selectMapPlace}
                  onDetectorCandidateSelect={selectDetectorCandidate}
                  onCandidateGroupSelect={selectCandidateGroup}
                  {...(editorMap?.geometryDraft?{geometryDraft:editorMap.geometryDraft}:{})}
                  {...(editorMap?.approachDraft?{approachDraft:editorMap.approachDraft}:{})}
                  {...(editorMap?.sketchDraft?{sketchDraft:editorMap.sketchDraft}:{})}
                  {...(editorMap?.trailDraft?{trailDraft:editorMap.trailDraft}:{})}
                  {...(accessOverlay?{accessOverlay,accessFitRevision}:{})}
                  accessRequest={accessRequest}
                  {...(editorMap?.geometryFrame?{geometryFrame:editorMap.geometryFrame}:{})}
                  onCoordinatePick={(longitude, latitude) => {
                    if(route.consumeMapPoint([longitude,latitude]))return;
                    if(editorMap){editorMap.onCoordinatePick(longitude,latitude);return;}
                    manualPositionChanged();
                    createForm.setFieldsValue({
                      longitude: Number(longitude.toFixed(6)),
                      latitude: Number(latitude.toFixed(6)),
                    });
                  }}
                  onDraftMarkerChange={updateDraftMarker}
                  {...(geologyOutline?{geologyOutline:geologyOutline.geometry}:{})}
                  onMapContextMenu={setMapContext}
                  onTrailSegment={setTrailFacts}
                  onTerrainMeasurement={setTerrainMeasurement}
                  onViewportChange={updateViewport}
                />
                <MapControls toolbar={<MapToolbar routeAvailable={navigationAvailable}
                  threeD={{active:effectiveViewMode!=='DGT_2D',loading:cesiumLoading,unavailableReason:cesiumUnavailableReason,
                    onToggle:()=>changeMapViewMode(effectiveViewMode==='DGT_2D'?'CESIUM_3D':'DGT_2D')}}
                  active={[...route.toolbarActive,...(measuring?['measure' as const]:[]),...(inspectingPoint?['inspect' as const]:[])]}
                  onTool={(tool:MapToolKey)=>{
                    if(tool==='route'){route.toggle();return;}
                    setCanvasTool('BROWSE');setTerrainTool('NONE');setPickingObjects(false);
                    if(tool==='measure'){setInspectingPoint(false);if(measuring)setMeasuring(false);else{setDistancePoints([]);setMeasuring(true);}return;}
                    setMeasuring(false);setInspectingPoint(value=>!value);
                  }}/>} legend={<MapKey open={mapKeyOpen} onOpenChange={changeMapKeyOpen} content={{sources:discoverySources.value,places:true,candidates:offline.online,kinds:visibleVectorKinds,stages:visibleVectorStages,containerColors:containerAppearance.colors,
                  onKinds:setVisibleVectorKinds,onStages:changeVisibleVectorStages,
                  bustedSearchAreas:{checked:showBustedSearchAreas,onChange:setShowBustedSearchAreas},bustedOpportunities:{checked:showBustedOpportunities,onChange:setShowBustedOpportunities},
                  parkingToggle:{checked:parkingVisible,onChange:changeParkingVisible},
                  approachesToggle:{checked:presentation.overlays.approaches===true,onChange:approaches=>setMapAppearance(current=>effectiveViewMode==='DGT_2D'
                    ?{...current,twoD:{...current.twoD,approaches}}:{...current,threeD:{approaches}})},
                  trailsToggle:{checked:osm.layers.trails,onChange:trails=>osm.setLayers(current=>({...current,trails}))},
                  roadsToggle:{checked:osm.layers.roads,onChange:roads=>osm.setLayers(current=>({...current,roads}))},
                  approaches:presentation.overlays.approaches===true,osmTrails:osm.layers.trails&&osmTrails.length>0&&(viewport?.zoom??0)>=10,
                  rockdevTrails:authoredTrails.enabled,roads:osm.layers.roads&&osmPoisAvailable&&(viewport?.zoom??0)>=10,
                  viaFerratas:osm.layers.viaFerratas&&osmTrails.length>0&&(viewport?.zoom??0)>=10,officialRoutes:officialRoutes.enabled,
                  outdoor:Boolean(mapCatalog?.sources.some(source=>'outdoorContract' in source)),pois:osm.layers.pois&&osmPoisAvailable&&(viewport?.zoom??0)>=10,
                  rasters:visibleRasters,scanCoverage:scanCoverageVisible&&coverageOpacity>0}}/>} layers={<MapLegend outdoor={Boolean(mapCatalog?.sources.some(source=>'outdoorContract' in source))} containerColors={containerAppearance.colors} trails={osm.layers.trails&&osmTrails.length>0&&(viewport?.zoom??0)>=10} pois={osm.layers.pois&&osmPoisAvailable&&(viewport?.zoom??0)>=10}
                  credits={<WorkspaceAttribution cesium={effectiveViewMode==='CESIUM_3D'} attributions={mapAttributions} onContainer={setCreditContainer}/>}
                  scanCoverage={scanCoverageVisible&&coverageOpacity>0} candidates={offline.online} places rasters={visibleRasters}
                  controls={{poiCategories:poiPreferences.categories,onPoiCategoryChange:poiPreferences.change,preferenceError:poiPreferences.error,open:legendOpen,onOpenChange:changeLegendOpen,view:mapLegendView,
                    candidatesAvailable:offline.online,
                    onCandidatesRefresh:()=>setDetectorReloadVersion(value=>value+1),...(candidateLayerMessage?{candidateMessage:candidateLayerMessage}:{}),
                    vectorKinds:visibleVectorKinds,vectorStages:visibleVectorStages,onVectorKindsChange:setVisibleVectorKinds,onVectorStagesChange:changeVisibleVectorStages,
                    showBustedSearchAreas,onShowBustedSearchAreas:setShowBustedSearchAreas,showBustedOpportunities,onShowBustedOpportunities:setShowBustedOpportunities,
                    onCoverageVisible:setScanCoverageVisible,coverageMode,onCoverageMode:setCoverageMode,coverageOpacity,onCoverageOpacity:setCoverageOpacity,
                    namesEnabled:osm.layers.names,onNamesEnabled:names=>osm.setLayers(current=>({...current,names})),
                    trailsEnabled:osm.layers.trails,trailsAvailable:osmTrails.length>0,onTrailsEnabled:trails=>osm.setLayers(current=>({...current,trails})),
                    viaFerratasEnabled:osm.layers.viaFerratas,onViaFerratasEnabled:viaFerratas=>osm.setLayers(current=>({...current,viaFerratas})),
                    officialRoutes:<><OfficialRoutesLegend enabled={officialRoutes.enabled} onChange={officialRoutes.toggle} error={officialRoutes.error}/><TrailLegend model={authoredTrails} onOpen={()=>{setPathWorkspaceView('trails');showTrails();authoredTrails.setEditing(false);}}/></>,
                    roadsEnabled:osm.layers.roads,roadsAvailable:osmPoisAvailable,onRoadsEnabled:roads=>osm.setLayers(current=>({...current,roads})),
                    poisEnabled:osm.layers.pois,poisAvailable:osmPoisAvailable,onPoisEnabled:pois=>osm.setLayers(current=>({...current,pois})),zoom:viewport?.zoom??0,
                    parkingEnabled:parkingVisible,onParkingEnabled:changeParkingVisible,
                    approachesEnabled:presentation.overlays.approaches,onApproachesEnabled:approaches=>setMapAppearance(current=>effectiveViewMode==='DGT_2D'
                      ?{...current,twoD:{...current.twoD,approaches}}:{...current,threeD:{approaches}}),
                    rasters:mapLegendRasters,datasets:<OverlayLayersPanel model={thematic} online={offline.online} canAdmin={bootstrap?.capabilities.canAdmin===true}/>}}/>}/>
                {/* The route planner floats on its own, outside the narrow map-control column. */}
                {navigationAvailable?<NavigationPanel {...route.panel} searchSelection={geographicSelection}/>:null}
                {navigationAvailable?<NavigationView {...route.view}/>:null}
                <div className="workspace-map-notices">
                  {sourceAssessments&&sourceAssessments.id===selectedPlaceId&&sourceAssessments.items.length?<div role="status"><SourceAssessmentStatus items={sourceAssessments.items}/></div>:null}
                  {cliffPlacement&&cliffPlacement.routeId===selectedPlaceId?<div role="status">{t('Physical cliff placement')} · {cliffPlacement.cliffName} <UnverifiedTag entry={cliffPlacement.nameMark} subject={t('Name')}/><UnverifiedTag entry={cliffPlacement.mark}/></div>:null}
                  {!compactLayout&&mainView==='map'?globalNotices:null}
                  {mapInteractionNotices}
                  {connectivityAlert}
                  {!offline.online&&unavailableOfflineFilter?<Alert type="info" message={t("Reconnect for problem, approach or archive filters")}/>:null}
                  {view==="MAP"&&placeFeed?.truncated?<Alert type="warning" message={t("More places are in this view than can be displayed. Zoom in, or use search to find a place.")}/>:null}
                  {view==="MAP"&&offline.online&&viewport&&(viewport.east-viewport.west>10||viewport.north-viewport.south>10)?
                    <Alert type="info" message={t("Regions are visible across the supported map. Zoom in to load detailed places.")}/>:null}
                  {mapCatalogError&&!catalogContractMismatch&&view==="MAP"?<Alert type="warning" showIcon message={t("Map data is unavailable")} description={mapCatalogError}
                    action={<Button onClick={()=>setReloadVersion(current=>current+1)}>{t("Retry")}</Button>}/>:null}
                  {placeFeedError&&view==="MAP"?<Alert type="warning" showIcon message={t("Place hierarchy feed is unavailable")} description={placeFeedError}/>:null}
                  {hierarchy.error&&view==='MAP'?<Alert type="warning" message={t('Map context is incomplete')} description={hierarchy.error}/>:null}
                  {cesiumError&&!cesiumNoticeExpired?<Alert type="info" className="google-map-error" message={tm(cesiumError)}/>:null}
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


        </section>

</>}
        panels={<>        <ExplorerPanelHost className={compactLayout&&scanMapActive?'rockdev-scan-picking':''} open={panelOpen}
          detent={sheetDetent} canPeek={hasSheetSelection||scanMapActive} onDetentChange={changeMobileSheet}>
          {compactLayout&&scanMapActive?<div className="discovery-selection-summary">
            {selectingScanCells?<ScanCellSelectionTools mode={prioritySelection.mode} onMode={prioritySelection.setMode}/>:null}
            <span role="status">{t(selectingScanCells?'{count} cells selected':'Select dataset items on the map',{count:prioritySelection.cells.length.toLocaleString(dateLocale)})}</span>
            <Button type="primary" onClick={()=>{setSelectingScanCells(false);setPickingObjects(false);}}>{t('Done')}</Button>
            <Button onClick={()=>{if(scanMapSession.current)prioritySelection.replace(scanMapSession.current.cells);setSelectingScanCells(false);setPickingObjects(false);setObjectPreview(undefined);}}>{t('Cancel')}</Button>
          </div>:null}
          {/* Discovery and Administration are modes, not panels: closing them closes the panel and returns to place browsing. */}
          {workspace!=='places'?<div className="workspace-panel-chrome">
            {panelBackText?<Button type="text" size="small" className="workspace-panel-back" onClick={backPanel}><span>{panelBackText}</span></Button>:null}
            <Button type="text" size="small" className="workspace-mode-close" icon={<X size={17}/>}
              aria-label={t(workspace==='discovery'?'Close Discovery':'Close Administration')} onClick={closePanel}>{t('Close')}</Button>
          </div>:null}
          <WorkspacePanel open={taskPanel==='offline'} title={t("Offline")} onClose={closePanel}>
            <Tag color={offline.syncing?"blue":offline.pendingCount?"orange":offline.snapshot?"green":"default"}>
              {t(offline.syncing?"Sending":offline.pendingCount?"Saved on device":offline.snapshot?"Ready offline":"Online only")}
            </Tag>
            <RockdevOfflinePanel {...(mapCatalog?{mapCatalog}:{})} activeSourceIds={mapCatalog && mapCatalog.schemaVersion>=4?
            workspaceOfflineSourceIds(mapCatalog,visibleRasters,osm.layers.trails||osm.layers.viaFerratas,mapAppearance.twoD.basemap):[]}
            basemap={mapAppearance.twoD.basemap}
            layerIds={visibleRasters.filter(layer=>layer.id!=='lneg-rock-types'&&layer.offlineAllowed&&layer.availability==='READY').map(layer=>layer.id)}
            layers={raster.layers}
            {...(raster.catalog?{mapRevision:raster.catalog.revision}:{})}
            {...(rasterSource?{sourceSha256:rasterSource}:{})}
            {...(viewport?{viewport}:{})}
            onOpenQueue={openOfflineQueue}
            onPortablePackMounted={pack=>{setPortablePackRevision(pack.outerSha256);
              setMapAppearance(current=>applySavedPackBasemap(current,pack.manifest.plan.request.presentation?.basemap));}}/></WorkspacePanel>
          <RockdevOfflineQueue open={offlineQueueOpen} onClose={closePanel}/>
          <ImportsPanel key={offline.actorId??'anonymous'} open={taskPanel==='imports'} online={offline.online}
            access={importsAccess.access} error={importsAccess.error} location={importsLocation} onNavigate={openImports}
        onChange={setImportsLocation} onClose={closePanel} onRecord={id=>{
          // The source ledger identifies routes, problems and pitches before their shared record view loads.
          climbIds.current.add(id);
          selectMapPlace(id);
        }}/>
          <WorkspacePanel open={taskPanel==='work'} title={t('My work')} onClose={closePanel}>
            <MyWorkPanel actorId={offline.actorId} online={offline.online} active={active&&taskPanel==='work'} liveDrafts={liveDrafts}
              queueAttention={queueAttention} onOpenOffline={()=>openTaskPanel('offline')}/>
          </WorkspacePanel>
          <WorkspacePanel open={taskPanel==='osm'} title={t('OpenStreetMap')} onClose={closePanel}>
            <PathAuthoringContext.Provider value={{source:pathSource,sources:pathSources,location:location.source,...(displayMapCatalog?{catalog:displayMapCatalog}:{})}}>
              <OsmWorkspace canEdit={canEditTrails} active={active&&taskPanel==='osm'} intent={osmIntent}/>
            </PathAuthoringContext.Provider>
          </WorkspacePanel>
          <WorkspacePanel open={taskPanel==='preferences'} title={t('Preferences')} onClose={closePanel}>
            <PreferencesPanel onOpenOffline={()=>openTaskPanel('offline')} mapDefaults={<Space direction="vertical">
              <MapBasemapControl value={mapAppearance.twoD.basemap} disabled={false} onChange={basemap=>setMapAppearance(current=>({...current,twoD:{...current.twoD,basemap}}))}/>
              <Checkbox checked={mapAppearance.twoD.approaches} onChange={event=>setMapAppearance(current=>({...current,twoD:{...current.twoD,approaches:event.target.checked}}))}>{t('Show approach paths')}</Checkbox>
              <Typography.Text type="secondary">{t('Map choices are remembered on this device.')}</Typography.Text></Space>}/>
          </WorkspacePanel>
          {mainView==='map'&&hasSearch?<SearchResults recordLabel="Rockdev places" geography={query.trim()?geographicSearchResults:null} records={<UnifiedSearchResults q={query} {...(inventoryKind?{kind:inventoryKind}:{})}
            {...(inventoryLifecycle?{stage:inventoryLifecycle}:{})} archive={browseArchive} includeBusted={includeBusted} filters={characteristicFilters}
            online={offline.online} offlinePlaces={offlinePlaces} refreshVersion={reloadVersion} onPlace={showBrowsePlaceOnMap}
            onCandidate={id=>{selectDetectorCandidate(id);
              setView('MAP');
              const request=++searchLocateRequest.current;
              const locate=(coordinate:[number,number])=>{if(request===searchLocateRequest.current)
                setDiscoveryLocate(current=>({coordinate,revision:(current?.revision??0)+1}));};
              const known=detectorCandidates.find(candidate=>candidate.candidateId===id);
              if(known)locate(known.location.coordinates as [number,number]);
              else if(offline.online)void loadDetectorCandidate(id,new AbortController().signal).then(candidate=>locate(candidate.location.coordinates as [number,number]))
                .catch(error=>{if(request===searchLocateRequest.current)
                  setActionStatus(error instanceof Error?error.message:'Could not locate this candidate');});
            }}/>}/>:null}


          {bootstrap?.capabilities.canAdmin&&adminVisited?<div className="workspace-administration" hidden={workspace!=='administration'}>
            <WorkflowHeading title={t('Administration')} description={t('Manage sources, providers and workspace behavior.')}/>
            <TaskSections label={t('Administration sections')} active={adminSections[0]??'providers'}
            onChange={key=>setAdminSections([key])} items={[
            ...(importsAccess.access?.permissions.configure?[{key:'imports',label:t('Import processing'),children:
              <ImportProcessingSettings key={importsAccess.access.actorId} canOperate={importsAccess.access.permissions.operate} active={workspace==='administration'&&panelOpen&&adminSections.includes('imports')}/>}]:[]),
            {key:'providers',label:t('Providers and diagnostics'),children:<>
              <Alert type="info" showIcon message={t('Accounts and budgets apply to everyone. Renderer testing applies to this tab only.')}/>
              <ProviderAccountsPanel active={workspace==='administration'&&panelOpen&&adminSections.includes('providers')}/>
              <MapProviderPanel preference={effectiveProviderPreference} onPreference={changeProviderPreference} viewMode={effectiveViewMode}
                onOpen={()=>{setMainView('map');changeMapViewMode('CESIUM_3D');}}
                {...(cesiumUnavailableReason?{unavailableReason:cesiumUnavailableReason}:{})} loading={cesiumLoading}/>
              <MapLayerControl viewMode={effectiveViewMode} onViewModeChange={changeMapViewMode} {...(map3DBudgets?{budgets:map3DBudgets}:{})}
                {...(map3DConfiguration.value?.development?.active?{onDevelopmentProvider:changeDevelopmentProvider}:{})}
                {...(cesiumUnavailableReason?{threeDUnavailableReason:cesiumUnavailableReason}:{})} threeDLoading={cesiumLoading}/></>},
            {key:'appearance',label:t('Shared appearance'),children:<>
              <Alert type="info" showIcon message={t('Changes here apply to everyone.')}/>
              <MapBehaviorKey/>
              <ContainerColors policy={containerAppearance.policy} online={offline.online} loading={containerAppearance.loading} error={containerAppearance.error}
                onReload={containerAppearance.refresh} onSave={containerAppearance.save}/></>},
            {key:'grouping',label:t('Geographic grouping'),children:<>
              <Alert type="warning" showIcon message={t('Changes here apply to everyone and can move existing places between groups. Preview before applying.')}/>
              <GroupingDistances canEdit online={offline.online} onApplied={refreshPlaces}/></>},
            {key:'datasets',label:t('Datasets and acquisition'),children:<>
              <ScanningDatasetsAdminPanel online={offline.online} active={workspace==='administration'&&panelOpen&&adminSections.includes('datasets')} onChanged={thematic.refresh}/>
              <DgtAcquisitionPanel/></>},
            {key:'discovery',label:t('Discovery configuration'),children:<><NationalDetectorAdminPanel online={offline.online}/><DetectorReviewPanel embedded online={offline.online} {...(detectorStatus?{status:detectorStatus}:{})}/>
              <ScannerDetectorsPanel online={offline.online} canAdmin/></>},
          ]}/></div>:null}
          {workspace==='discovery'?<>
            <WorkflowHeading title={t('Discovery')} description={t('Find places worth exploring through terrain analysis, imported records and areas marked by people. Check each opportunity’s source and evidence, then record what you find.')}/>
            <DiscoveryNavigation view={discoveryNavigation.view} onView={view=>{setSelectingScanCells(false);setPickingObjects(false);setScanDetailsOpen(false);discoveryNavigation.navigate(view);}}/>
            {discoveryNavigation.view==='sources'?<DiscoverySourcesPanel value={discoverySources.value} error={discoverySources.error} online={offline.online}
              canAdmin={bootstrap?.capabilities.canAdmin===true} canMark={creatableKinds.includes("SEARCH_AREA")} onRefresh={discoverySources.refresh}
              onShow={key=>{changeOpportunitySources([key]);discoveryNavigation.navigate('candidates');}}
              onScanning={()=>discoveryNavigation.navigate('scans')} onMark={()=>openCreate('SEARCH_AREA')}
              onChanged={()=>{setDetectorReloadVersion(v=>v+1);setReloadVersion(v=>v+1);}}/>:null}
            {discoveryNavigation.view==='overview'?<section className="discovery-overview" aria-label={t('LiDAR coverage')}>
              <Typography.Title level={4}>{t('LiDAR coverage in this view')}</Typography.Title>
              <p role="status">{t('{count} candidates in this view',{count:visibleDetectorCandidates.length.toLocaleString(dateLocale)})}</p>
              <p>{t(!offline.online?'Offline · last received status':discoveryProgress.coverageUpdating?'Checking coverage…':discoveryProgress.error&&!discoveryProgress.coverage?'Coverage status unavailable. Open Activity to retry.':!discoveryProgress.coverage?.summary||discoveryProgress.coverage.summary.stage==='NO_COVERAGE'?'No LiDAR coverage here. Imported and hand-marked opportunities may still be available.':discoveryProgress.coverage.summary.stage==='NOT_SCANNED'?'Not scanned by the current scanner revision. Older results remain available in Scanner history.':discoveryProgress.coverage.summary.stage==='PARTIAL'?'Partial coverage · scan the remaining eligible area':discoveryProgress.coverage.summary.stage==='SKIPPED'?'This area is excluded by the processing rules.':['SCANNED','READY'].includes(discoveryProgress.coverage.summary.stage)?'Coverage available in this view':'Survey processing is in progress.')}</p>
              {discoveryProgress.progress?<p>{t('{running} running · {queued} queued',{running:discoveryProgress.progress.scans.running,queued:discoveryProgress.progress.scans.queued})}</p>:null}
              {discoveryProgress.error?<Alert type="warning" message={t(discoveryProgress.error)}/>:null}
              {discoveryProgress.progress?.problems.length?<Alert type="warning" message={t('Some scans need attention. Open Activity for recovery actions.')}/>:null}
              <Space wrap><Button type="primary" onClick={()=>discoveryNavigation.navigate('candidates')}>{t('Find candidates')}</Button>
                <Button onClick={()=>discoveryNavigation.navigate('scans')}>{t('Create a scan')}</Button>
                <Button onClick={()=>discoveryNavigation.navigate('activity')}>{t('View activity')}</Button></Space>
              <Collapse items={[{key:'scanner',label:t('Scanner readiness and detectors'),children:<ScannerDetectorsPanel online={offline.online} canAdmin={bootstrap?.capabilities.canAdmin===true}/>}]}/>
            </section>:null}
          </>:null}
          <div hidden={workspace!=='discovery'||discoveryNavigation.view!=='scans'}>{scansVisited||workspace==='discovery'&&discoveryNavigation.view==='scans'?<ManualScanningSelectionsPanel active={active&&workspace==='discovery'&&discoveryNavigation.view==='scans'} online={offline.online} canAdmin={bootstrap?.capabilities.canAdmin===true}
            objects={{layers:thematic.scanningLayers,states:thematic.scanningStates,picking:pickingObjects,
              geologyVisible:thematic.states.some(s=>s.id==='efc0df03-936b-5a52-9b8b-61c983706de3'&&s.visible&&s.opacity>0),
              onEnableLayer:id=>{
                if(id==='lneg-rock-types')thematic.enableScanningLayer('efc0df03-936b-5a52-9b8b-61c983706de3');
                else thematic.enableScanningLayer(id);
              },
              ...(viewport?{zoom:viewport.zoom}:{}),
              ...(objectCoordinate?{coordinate:objectCoordinate}:{}),...(geologyRevision?{geologyRevision}:{}),
              onPicking:value=>{setPickingObjects(value);if(value){setSelectingScanCells(false);setCanvasTool('BROWSE');setTerrainTool('NONE');setMainView('map');}},
              onPreview:setObjectPreview,onLocate:coordinate=>setDiscoveryLocate({coordinate,revision:Date.now()})}}
            onEditorClose={()=>{if(compactLayout&&scanMapSession.current)setSheetDetent(scanMapSession.current.sheet);scanMapSession.current=undefined;}}
            selecting={selectingScanCells} selection={prioritySelection} onSelecting={value=>{setSelectingScanCells(value);if(value){setPickingObjects(false);setScanDetailsOpen(false);}}}
            onChanged={discoveryProgress.refresh}/>:null}</div>
          <div hidden={workspace!=='discovery'||discoveryNavigation.view!=='activity'}>{activityVisited||workspace==='discovery'&&discoveryNavigation.view==='activity'?<DiscoveryProgressPanel online={offline.online} canAdmin={bootstrap?.capabilities.canAdmin===true}
            progress={discoveryProgress.progress} coverage={discoveryProgress.coverage} error={discoveryProgress.error} stale={discoveryProgress.progressStale} coverageStale={discoveryProgress.coverageStale}
            coverageMode={coverageMode}
            coverageUpdating={discoveryProgress.coverageUpdating} coverageVisible={scanCoverageVisible}
            selected={discoveryProgress.coverage?.features.find(f=>f.id===selectedScanArea?.id)?.properties??selectedScanArea}
            onSelect={setSelectedScanArea} detailsOpen={scanDetailsOpen} onDetailsOpen={open=>{
              if(!open){closePanel();return;}
              openPanel('scan:'+String(selectedScanArea?.id??''),{keepSelection:true,next:{scanDetailsOpen:true}});setScanDetailsOpen(true);}}
            onBack={backPanel}
            onLocate={locateScanArea} onRefresh={discoveryProgress.refresh} visibleCandidates={visibleDetectorCandidates.length}
            filtered={visibleVectorKinds.length!==mapVectorKinds.length||visibleVectorStages.length!==mapVectorStages.length||detectorMinimumScore>0||detectorExcluded}/>:null}</div>
          {geographicSelection?<WorkspacePanel open title={geographicSelection.name} onClose={closePanel}>
            <Space direction="vertical" size="small" className="site-detail-stack">
              <Tag>{t(isCoordinateEntry(geographicSelection)?"Coordinates":"Map place")}</Tag>
              <Typography.Text type="secondary">{geographicResultContext(geographicSelection,t)}</Typography.Text>
              <Typography.Text>{geographicSelection.location.coordinates[1].toFixed(6)}, {geographicSelection.location.coordinates[0].toFixed(6)}</Typography.Text>
              <Space wrap><Button size="small" icon={<Crosshair size={14}/>} onClick={() => setGeographicLocateRevision(value => value + 1)}>{t("Locate")}</Button></Space>
            </Space>
          </WorkspacePanel>:null}

          {/* No form exists before a proposal starts. Once started, keep it
              mounted when closed so draft fields and photo state survive. */}
          {createOpen||createMutationId||createdInline||queuedInline?<WorkspacePanel open={createOpen&&!offlinePanelOpen} title={createdInline?createdInline.name:queuedInline?queuedInline.name:t(createKind==='SEARCH_AREA'?'Mark scouting area':'Add climbing place')} onClose={closePanel}>
            {createdInline?<>
              <Alert type="success" message={t(createdInline.kind==='CLIFF'?"Cliff saved":"Boulder saved")} description={t(createdInline.kind==='CLIFF'?"Add photos and draw its routes now or return later.":"Add photos and topos now or return later.")} action={<Button onClick={()=>{
                setCreateOpen(false);setCanvasTool('BROWSE');setPlaceTab('climbing');selectMapPlace(createdInline.placeId);
              }}>{t("Open place")}</Button>}/>
              <RockdevMediaPanel placeId={createdInline.placeId} placeKind={createdInline.kind} compact active={createOpen&&!offlinePanelOpen}
                {...(drawpileClientOrigin?{drawpileClientOrigin}:{})} {...(drawpileConfigurationError?{drawpileConfigurationError}:{})}/>
            </>:queuedInline?<>
              <Alert type="success" message={t("Geotagged Boulder queued for sync")} description={t("Your coordinates and notes are saved in the encrypted queue. Open Offline & Sync to review its receipt.")}/>
              {queuedReceiptStage === "FAILED" || queuedReceiptStage === "QUARANTINED" ? <Alert type="warning" message={t("This sync needs attention. Open Offline & Sync to inspect its receipt.")}/> : null}
              {syncedPlaceError ? <Alert type="warning" message={syncedPlaceError} action={<Button onClick={() => setSyncedPlaceRetry(value => value + 1)}>{t("Try again")}</Button>}/> : null}
              <SavedPhotoDrafts batchId={queuedInline.batchId}/>
              <Button onClick={()=>setCreateOpen(false)}>{t("Close")}</Button>
            </>:<>
            <section className="rockdev-tool-section create-location-card" aria-labelledby="create-location-title" data-proposal-method={proposalMethod}>
              <Typography.Title id="create-location-title" level={5}>
                {t(createKind==='SEARCH_AREA'?'Mark scouting area':'Add climbing place')}
              </Typography.Title>
              {!isUnlocatedCreation?<Segmented block aria-label={t('Position from')} value={proposalMethod} onChange={value=>choosePositionSource(value as typeof proposalMethod)}
                options={[{value:'map',label:t('Map')},{value:'location',label:t('My location')},
                  ...((createKind==='BOULDER'||createKind==='CLIFF')&&offlineFieldEnabled&&canProposePhoto?[{value:'photo',label:t('Photo')}]:[]),{value:'coordinates',label:t('Coordinates')}]}/>:null}
              <Typography.Paragraph type="secondary">
                {t(isUnlocatedCreation?"This Boulder will remain unlocated until you record its position. It can receive protected photos in the meantime."
                  :proposalMethod==='photo'?"Choose a photo to use its GPS position, then check the location before creating the place."
                  :proposalMethod==='location'?(positionLocating?'Finding your location…':'Your current GPS position is used. Click the map to adjust it.')
                  :proposalMethod==='map'?"Click the map to place it. Click again or edit the coordinates to adjust it."
                  :"Enter the latitude and longitude of the place. You can also adjust its position on the map.")}
              </Typography.Paragraph>
              {photoImportBusy?<Typography.Paragraph role="status">{t("Reading photo GPS…")}</Typography.Paragraph>:null}
              {proposalMethod==='photo'&&(createKind==='BOULDER'||createKind==='CLIFF')?<>
                <PhotoSourcePicker label="Proposal location photo" inputLabel="Choose geotagged proposal photo" cameraLabel="Take proposal photo"
                  chooseLabel={manualPhotos.photos.some(photo=>photo.id===proposalPhotoAttachment.current?.id)?'Replace geotagged photo':'Choose geotagged photo'}
                  disabled={submitting||photoImportBusy||!(offline.online?bootstrap?.capabilities.canAddPhoto:offline.canCapture('rockdev.photo.add'))}
                  onFiles={async files=>{if(files[0])await importPhotoProposal(files[0],true);}}/>
                {manualPhotos.photos.filter(photo=>photo.id===proposalPhotoAttachment.current?.id).map(photo=>
                  <Typography.Text key={photo.id}>{t('Location photo: {name}',{name:photo.name})}</Typography.Text>)}
              </>:null}
              {(proposalMethod==='photo'||proposalMethod==='location')&&photoImportNotice?<Alert type="info" message={t(photoImportNotice)}/>:null}
              {proposalMethod==='photo'&&pendingPhotoGps?<Space wrap><Button size="small" onClick={()=>{setPendingPhotoGps(undefined);setPhotoImportNotice('Draft coordinates kept. The photo is attached.');}}>{t("Keep current coordinates")}</Button>
                <Button size="small" onClick={()=>applyPhotoGps(pendingPhotoGps)}>{t("Use photo coordinates")}</Button></Space>:null}
              <Form<CreateFields> form={createForm} layout="vertical" disabled={submitting||photoImportBusy} onFinish={() => void submitCreate()}
                onValuesChange={changed=>{
                  if('longitude' in changed||'latitude' in changed)manualPositionChanged();
                  if('kind' in changed&&changed.kind!=='BOULDER'&&changed.kind!=='CLIFF'){cancelPhotoRead();if(proposalMethod==='photo')setProposalMethod('coordinates');}
                }}>
                {createKind==="BOULDER"&&offline.online&&createParentContextId?<Form.Item name="unlocated" valuePropName="checked">
                  <Checkbox>{t("Leave this Boulder unlocated")}</Checkbox></Form.Item>:null}
                <div className="create-location-grid">
                  {/* A climbing place is a boulder or a cliff, chosen here; a scouting area is a different task. */}
                  {createKind==='BOULDER'||createKind==='CLIFF'?<Form.Item name="kind" label={t("What is it?")} rules={[{ required: true }]} className="create-kind-choice">
                    <Segmented block options={[{value:'BOULDER',label:t('Boulder'),disabled:!creatableKinds.includes('BOULDER')},
                      {value:'CLIFF',label:t('Cliff'),disabled:!canCreateRoped||!offline.online}]}/></Form.Item>
                    :<Form.Item name="kind" hidden rules={[{ required: true }]}><Input/></Form.Item>}
                  {createKind==='CLIFF'?<Form.Item name="routeKinds" label={t("Kinds of routes")} extra={t("Leave empty if you don't know yet.")}>
                    <Checkbox.Group options={[{value:'sport',label:t('Sport')},{value:'trad',label:t('Trad')},{value:'multipitch',label:t('Multi-pitch')}]}/></Form.Item>:null}
                  <Form.Item name="name" label={t("Location name (optional)")} rules={[{ max: 240 }]}>
                    <Input autoFocus placeholder={t("Automatic from type and coordinates")} />
                  </Form.Item>
                  <Form.Item name="latitude" label={t("Latitude")} hidden={isUnlocatedCreation} rules={[{ required: !isUnlocatedCreation, type: "number", min: -90, max: 90 }]}>
                    <InputNumber className="coordinate-input" precision={6} />
                  </Form.Item>
                  <Form.Item name="longitude" label={t("Longitude")} hidden={isUnlocatedCreation} rules={[{ required: !isUnlocatedCreation, type: "number", min: -180, max: 180 }]}>
                    <InputNumber className="coordinate-input" precision={6} />
                  </Form.Item>
                  {createKind==="SEARCH_AREA"?<Form.Item name="searchTarget" label={t("Search for")} initialValue="BOULDERS"
                    extra={t("The map marks it with a magnifying glass over a boulder or over a cliff.")}>
                    <Segmented aria-label={t("Search for")} options={[{value:"BOULDERS",label:t("Boulders")},{value:"CLIFFS",label:t("Cliffs")}]}/>
                  </Form.Item>:null}
                  {createKind==="SEARCH_AREA"?<Form.Item name="radiusMetres" label={t("Radius (m)")} initialValue={SEARCH_AREA_RADIUS_DEFAULT_METRES}
                    extra={t("Circle around the marked point. From 5 to 500 m.")}
                    rules={[{required:true,type:"number",min:SEARCH_AREA_RADIUS_MIN_METRES,max:SEARCH_AREA_RADIUS_MAX_METRES}]}>
                    <InputNumber className="coordinate-input" min={SEARCH_AREA_RADIUS_MIN_METRES} max={SEARCH_AREA_RADIUS_MAX_METRES} step={1} precision={0}/>
                  </Form.Item>:null}
                </div>
                {createKind !== "REGION"&&offline.online ? (
                  <Form.Item name="parentPlaceId" label={t(createKind==='CLIFF'?"Sector":"Group (optional)")}
                    rules={createKind==='CLIFF'?[{required:true,message:t('Choose the sector this cliff belongs to')}]:[]}>
                    <Select
                      allowClear
                      showSearch
                      loading={parentCandidatesLoading}
                      optionFilterProp="label"
                      placeholder={t(createKind==='CLIFF'?"Choose the sector this cliff belongs to":"Standalone place")}
                      options={parentCandidates?.candidates.map((candidate) => ({
                        value: candidate.placeId,
                        label: isUnlocatedCreation?candidate.breadcrumbs.map(part=>part.name).join(" › "):`${candidate.breadcrumbs.map((part) => part.name).join(" › ")} · ${
                          candidate.containmentStatus === "COVERS"
                            ? t("covers point") : candidate.distanceMetres===null?t("Position unknown"):`${Math.round(candidate.distanceMetres)} m outside`
                        }`,
                      })) ?? []}
                    />
                  </Form.Item>
                ) : null}
                {createKind === "BOULDER" || createKind === "CLIFF" ? (
                  <Form.Item name="notes" label={t("Working notes")} rules={[{ max: 10_000 }]}>
                    <Input.TextArea rows={3} />
                  </Form.Item>
                ) : null}
                {!isUnlocatedCreation&&selectedCreateParent?.containmentStatus === "OUTSIDE" ? (
                  <Alert
                    type="warning"
                    showIcon
                    message={t("Point is outside the selected parent footprint")}
                    description={t("Creation remains allowed. Confirm that the active parent and coordinates are intentional.")}
                  />
                ) : null}
                {parentCandidatesError ? (
                  <Alert type="warning" showIcon message={t("Group suggestions unavailable")}
                    description={parentCandidatesError} />
                ) : null}
                {(createKind==='BOULDER'||createKind==='CLIFF')&&createMutationId?<PhotoPicker draftKey={manualPhotosKey}
                  canAdd={offline.online?bootstrap?.capabilities.canAddPhoto===true:offline.canCapture("rockdev.photo.add")}
                  disabled={submitting} online={offline.online}/>:null}
                {createKind!=='BOULDER'&&pendingPhotos(manualPhotos).length?<Alert type="warning" message={t("Remove selected boulder photos before saving another place kind.")}
                  action={<Button onClick={()=>photoUploads.discard(manualPhotosKey)}>{t("Remove photos")}</Button>}/>:null}
                {error?<Alert className="rockdev-alert" type="error" showIcon message={t("Rockdev request failed")} description={tm(error)}/>:null}
                <Space wrap size="small">
                  <Button size="small" type="primary" htmlType="submit" loading={submitting}
                    disabled={photoImportBusy || (createKind==='CLIFF'?!canCreateRoped||!offline.online:!creatableKinds.includes(createKind)) || Boolean(createParentPlaceId && selectedCreateParent === undefined) || (createKind!=='BOULDER'&&createKind!=='CLIFF'&&pendingPhotos(manualPhotos).length>0)}>
                    {t(createKind==='SEARCH_AREA'?'Create scouting area':createKind==='CLIFF'?'Create cliff':'Create boulder')}
                  </Button>
                  <Button size="small" onClick={() => {
                    photoImportGeneration.current++;proposalPhotoAttachment.current=undefined;setPhotoImportBusy(false);setPhotoGps(undefined);setPendingPhotoGps(undefined);setPhotoImportNotice(undefined);
                    photoUploads.discard(manualPhotosKey);
                    setCreateOpen(false);
                    setError(undefined);
                    setCreateMutationId(undefined);
                    setProposalMethod('coordinates');
                    setDraftMarker(undefined);
                    setCanvasTool('BROWSE');
                    setCreateParentContextId(undefined);
                    setParentCandidates(undefined);
                    setParentCandidatesError(undefined);
                    createForm.resetFields();
                  }}>{t("Discard draft")}</Button>
                </Space>
              </Form>
            </section>
            </>}
          </WorkspacePanel>:null}

          {workspace==='discovery'&&discoveryNavigation.view==='candidates'?<DiscoveryOpportunities items={discoveryOpportunities}
            selectedSources={opportunitySources} onSources={changeOpportunitySources} sources={discoverySources.value} placeSources={savedOpportunitySources.sources}
            onPlace={selectMapPlace} onCandidate={selectDetectorCandidate} loading={detectorLoading} incomplete={detectorTruncated||placeFeed?.truncated===true}
            error={detectorError??savedOpportunitySources.error??discoverySources.error} online={offline.online}
            advanced={lidarOnly?<details><summary>{t('Advanced LiDAR options')}</summary>
              <ScannerRevisionHistory history={scannerHistory} selected={scannerRevisions} onChange={changeScannerRevisions} error={scannerHistoryError} online={offline.online}/>
              <Checkbox checked={detectorExcluded} onChange={e=>setDetectorExcluded(e.target.checked)}>{t('Show excluded candidates')}</Checkbox>
              <label>{t('Minimum ranking score')}<InputNumber aria-label={t('Minimum discovery ranking score')} min={0} max={1} step={0.05} value={detectorMinimumScore} onChange={v=>setDetectorMinimumScore(v??0)}/></label>
              <p>{t('Ranking scores order candidates; they are not probabilities.')}</p>
            </details>:null}/>:null}

        </ExplorerPanelHost></>}/>


      <PathAuthoringContext.Provider value={{source:pathSource,sources:pathSources,location:location.source,...(displayMapCatalog?{catalog:displayMapCatalog}:{})}}>
      <TrailPanel model={authoredTrails} onClosed={closePanel} canEdit={canEditTrails} onMapChange={setTrailMap} visible={!offlinePanelOpen&&mainView==='map'}
        approachSelector={<SectorPicker online={offline.online} excluded={[]} {...(offline.snapshot?.workspace.schemaVersion===14||(offline.snapshot?.workspace.schemaVersion===15||offline.snapshot?.workspace.schemaVersion===16)?{workspace:offline.snapshot.workspace}:{})} onChange={id=>{setSelectedPlaceId(id);}}/>}
        view={pathWorkspaceView} onView={setPathWorkspaceView}
        onContribute={record=>{setOsmIntent({key:crypto.randomUUID(),view:'new',paths:{segmentIds:record.sections?.flatMap(s=>s.mode==='FREE'&&s.path&&!s.traversal&&s.backing!=='OSM'&&s.path.classification!=='OFF_PATH'?[s.path.segmentId]:[])??[],...(record.name?{trailName:record.name}:{})}});openTaskPanel('osm');}}
        onOpenContribution={id=>{setOsmIntent({key:crypto.randomUUID(),view:'mine',focus:{kind:'PATH_BUNDLE',id}});openTaskPanel('osm');}}
        {...(selectedPlace?.kind==='SECTOR'?{sectorName:selectedPlace.name,
          approaches:<WorkspaceApproachMapContext.Provider value={setSharedPathMap}>
            <RockdevAccessPanel key={`access:${selectedPlace.placeId}`} place={selectedPlace} online={offline.online}
              canEdit={bootstrap?.capabilities.canEditAccess===true} onChanged={refreshPlaces}
              {...(selectedSectorAccess?{sharedAccess:selectedSectorAccess}:{})} onSharedAccess={setSelectedSectorAccess}
              onShowAllAccess={()=>setAccessFitRevision(value=>value+1)}
              {...(navigationAvailable?{onRoute:route.routeTo}:{})}/>
          </WorkspaceApproachMapContext.Provider>}:{})}
        onOpenOffline={()=>openTaskPanel('offline')}/>
      </PathAuthoringContext.Provider>
      <WorkspacePanel title={t('Choose an object')} open={!offlinePanelOpen&&!!mapHits&&mainView==='map'}
        compact={compactLayout&&sheetDetent==='peek'} {...selectionBack} onClose={closeMapSelection}>
        {mapHits?<MapHitChooser collection={mapHits} onSelect={selectMapHit} onHighlight={setHighlightedHit} onZoom={zoomToMapHits}/>:null}
      </WorkspacePanel>
      <WorkspacePanel title={mapHitDetail?markedMapName(mapHitDetail.name,mapHitDetail.properties,t):t('Object details')} open={!offlinePanelOpen&&!!mapHitDetail&&mainView==='map'}
        compact={compactLayout&&sheetDetent==='peek'} {...selectionBack} onClose={closeMapSelection}>
        {mapHitDetail?<Space direction="vertical"><Typography.Text>{t(mapHitDetail.objectType)}{mapHitDetail.stage?` · ${t(mapHitDetail.stage)}`:''}</Typography.Text>
          {mapHitDetail.context?<Typography.Text type="secondary">{mapHitDetail.context}</Typography.Text>:null}
          {mapHitDetail.kind==='AUTHORITY_ROUTE'?<AuthorityRouteDetails value={mapHitDetail.properties?.authorityRoute}/>:mapHitDetail.kind==='TRAIL'||mapHitDetail.kind==='ROAD'?<Typography.Text>{t('Authority status: unverified')}</Typography.Text>:null}
          {mapHitDetail.objectType==='Via ferrata'?<Typography.Text>{mapHitDetail.properties?.via_ferrata_scale!==undefined?
            t('Via ferrata difficulty: {grade}',{grade:String(mapHitDetail.properties.via_ferrata_scale)}):t('Via ferrata difficulty not recorded')}</Typography.Text>:null}
          {Object.entries(mapHitDetail.properties??{}).filter(([key,value])=>!key.startsWith('rd_')&&!['unverified','unverifiedName','nameUnverifiedReason','nameUnverifiedNote'].includes(key)&&(typeof value==='string'||typeof value==='number'||typeof value==='boolean')).slice(0,64)
            .map(([key,value])=><Typography.Text key={key}>{key}: {String(value).slice(0,300)}</Typography.Text>)}
          {mapHitDetail.activate?<Button onClick={()=>{const hit=mapHitDetail;setMapHitDetail(undefined);setDetailsOpen(!!selectedPlaceId);hit.activate?.();}}>{t('Open details')}</Button>:null}
          {(()=>{const target=mapHitDetail.context==='OpenStreetMap'&&canEditTrails&&offline.online?parseOsmObjectReference(mapHitDetail.id,mapHitDetail.kind==='POI'?'node':'way'):undefined;
            return target?<Button icon={<MapIcon size={15}/>} onClick={()=>{setOsmIntent({key:crypto.randomUUID(),view:'new',edit:target});openTaskPanel('osm');}}>{t('Edit in OpenStreetMap')}</Button>:null;})()}
        </Space>:null}
      </WorkspacePanel>
      <WorkspacePanel
        title={shownPanel&&shownPanel.host===selectedPlaceId?shownPanel.title:selectedPlace?.name??t("Location details")}
        scrollKey={selectedPlace?selectedPlace.placeId+':'+(shownSection??''):undefined}
        open={!authoredTrails.open&&!offlinePanelOpen&&detailsOpen && selectedPlaceId !== undefined&&!createOpen&&!geometryOpen&&!positionOpen}
        compact={compactLayout&&sheetDetent==='peek'}
        summary={selectedPlace&&offlineBoulderDraftIds.has(selectedPlace.placeId)?<Space wrap><Tag>{t(selectedPlace.kind==='CLIMBING_FACILITY'?'Climbing Gym':selectedPlace.kind==='BOULDER'?'Boulder':selectedPlace.kind)}</Tag>{selectedPlace.kind!=='CLIMBING_FACILITY'?<AccessibleTag color={lifecyclePresentation[selectedPlace.lifecycle].color}>{t(lifecyclePresentation[selectedPlace.lifecycle].label)}</AccessibleTag>:null}</Space>:undefined}
        {...selectionBack} onClose={closeMapSelection}
      >
        {selectedPlace&&offlineBoulderDraftIds.has(selectedPlace.placeId)?
          <Alert type="info" showIcon message={t("Saved on this device")}
            description={t("This geotagged Boulder is waiting in the offline queue. Open Offline & Sync to see its receipt and retry when connected.")}/>:null}
        {selectedPlaceId&&!offlineBoulderDraftIds.has(selectedPlaceId) ? (
          <PlaceDetailContent>
            {(()=>{
              // Rockdev's editors in the shared panel's sections, its record actions in the heading (Rockexplorer 2.7.0).
              const edit=(body:ReactNode)=><details className="rockdev-record-authoring" open={authoringOpen} onToggle={event=>setAuthoringOpen(event.currentTarget.open)}><summary>{t('Edit facts and drawings')}</summary>{authoringOpen?body:null}</details>;
              let content:RecordSectionContent|undefined,actions:ReactNode;
              if(selectedPlace){
                const kind=selectedPlace.kind,rock=kind==='BOULDER'||kind==='CLIFF',container=kind==='REGION'||kind==='AREA'||kind==='SECTOR';
                // Tide is edited on its card; the shared panel already shows the record's sources and discovery provenance.
                const information=(section:'details'|'approach')=>'record' in selectedPlace?<ClimbingInformationEditor key={selectedPlace.placeId+':'+section} record={selectedPlace.record} section={section}
                  omitCharacteristics={['TIDE_DEPENDENT']} approachElsewhere={kind==='SECTOR'} online={offline.online} onChanged={refreshPlaces}/>:null;
                const roped=<>{['SECTOR','CLIFF','BOULDER'].includes(selectedPlace.kind)?<RopedMapPickContext.Provider value={ropedMapPick}>
              <RopedRoutesPanel placeId={selectedPlace.placeId} kind={selectedPlace.kind} online={offline.online} onChanged={refreshPlaces}
                onPosition={request=>setRopedPlace({mode:'EDIT',kind:request.kind,id:request.id,name:request.name})}
                onAddCliff={()=>{const label='labelPoint' in selectedPlace?selectedPlace.labelPoint:undefined;
                  openCreate('CLIFF',selectedPlace,label?[label.coordinates[0],label.coordinates[1]]:undefined);}}
                onOsm={route=>requestWorkspaceOpen({panel:'osm',osmPoint:{coordinate:route.coordinate,name:route.name,preset:'CLIMBING_ROUTE_BOTTOM'}})}
                editId={ropedEditId} onEditId={setRopedEditId}/></RopedMapPickContext.Provider>:null}</>,media=<>{['REGION','AREA','SECTOR','BOULDER','CLIFF'].includes(selectedPlace.kind) ? (
              <RockdevMediaPanel
                key={selectedPlace.placeId}
                active={detailsOpen&&!offlinePanelOpen}
                refreshVersion={reloadVersion}
                placeId={selectedPlace.placeId}
                placeKind={selectedPlace.kind}
                includeArchived={includeArchived}
                {...(drawpileClientOrigin ? { drawpileClientOrigin } : {})}
                {...(drawpileConfigurationError ? { drawpileConfigurationError } : {})}
              />
            ) : null}</>,tide=<PlaceCharacteristicsCard key={`characteristics:${selectedPlace.placeId}`} place={{...selectedPlace,characteristics:selectedPlace.characteristics.filter(value=>value.key==='TIDE_DEPENDENT')}} online={offline.online} onChanged={refreshPlaces}/>;
                actions=<Space wrap><Dropdown trigger={['click']} menu={{items:[
              ...(selectedPlace.kind==='CLIMBING_FACILITY'?[{key:'facility',label:t('Edit climbing gym'),icon:<Pencil size={15}/>,disabled:!offline.online||!bootstrap?.capabilities.canCurate}]:[]),
              {key:'rename',label:t('Rename'),icon:<Pencil size={15}/>,disabled:!canRenamePlace(selectedPlace)},
              ...((selectedPlace.kind==='BOULDER'||selectedPlace.kind==='SEARCH_AREA')?[{key:'stage',label:t('Change stage'),icon:<Replace size={15}/>,
                disabled:offline.online?!bootstrap?.capabilities.canTransition:!offline.canCapture('rockdev.location.transition')}]:[]),
              ...(selectedPlace.kind==='BOULDER'?[{key:'position',label:t(selectedPlace.location?'Adjust Boulder position':'Position Boulder'),icon:<Crosshair size={15}/>,
                disabled:offline.online?(!positionTarget&&(!bootstrap?.capabilities.canAddBoulder||Boolean(selectedPlace.location&&!bootstrap?.capabilities.canCurate))):
                  !offline.canCapture('rockdev.boulder.add')||Boolean(selectedPlace.location&&!offline.canCapture('rockdev.curate'))}]:[]),
              ...(selectedPlace.kind==='CLIFF'?[{key:'roped-position',label:t(selectedPlace.labelPoint?'Adjust cliff position':'Position cliff'),icon:<Crosshair size={15}/>,
                disabled:!offline.online||!bootstrap?.capabilities.canCurate},
                {key:'roped-stage',label:t('Change stage'),icon:<Replace size={15}/>,disabled:offline.online?!bootstrap?.capabilities.canTransition:!offline.canCapture('rockdev.location.transition')}]:[]),
              ...(selectedSketchCluster?[{key:'sketch',label:t('Correct sketch placement'),icon:<Move size={15}/>,
                disabled:offline.online?!bootstrap?.capabilities.canCurate:!offline.canCapture('rockdev.curate')}]:[]),
              {key:'osm',label:t('Add to OpenStreetMap'),icon:<MapIcon size={15}/>,disabled:!offline.online||!canEditTrails||selectedPlace.kind==='BOULDER'&&!selectedPlace.location},
              {type:'divider'},
              {key:'delete',label:t(selectedPlace.source==='ROCKEXPLORER'?'Archive place':'Delete mistaken place'),icon:<Trash2 size={15}/>,danger:true,
                disabled:!offline.online||selectedPlace.management.deletion.status!=='ALLOWED'},
            ],onClick:({key})=>{
              if(key==='facility')setFacilityEditor({id:selectedPlace.placeId});
              if(key==='rename')openRenamePlace(selectedPlace);
              if(key==='stage')openTransition(selectedPlace);
              if(key==='roped-position')setRopedPlace({mode:'EDIT',kind:'CLIFF',id:selectedPlace.placeId,name:selectedPlace.name});
              if(key==='roped-stage')setRopedEditId(selectedPlace.placeId);
              if(key==='position'&&selectedPlace.kind==='BOULDER'){if(!positionTarget)setPositionTarget(selectedPlace);showPositionDraft();}
              if(key==='sketch'&&selectedSketchCluster){setSketchCluster(selectedSketchCluster);setViewMode('DGT_2D');showPositionDraft();}
              if(key==='delete'){setDeletePlaceRecord(selectedPlace);setDeleteMutationId(crypto.randomUUID());}
              if(key==='osm'){const point=selectedPlace.kind==='BOULDER'?selectedPlace.location?.coordinates:selectedPlace.labelPoint?.coordinates;
                requestWorkspaceOpen({panel:'osm',osmPoint:{...(point?{coordinate:[point[0],point[1]] as [number,number]}:{}),name:selectedPlace.name,subject:{kind:'PLACE',id:selectedPlace.placeId},
                  preset:selectedPlace.kind==='BOULDER'?'CLIMBING_BOULDER':selectedPlace.kind==='SECTOR'||selectedPlace.kind==='CLIFF'?'CLIMBING_CRAG':'CLIMBING_SITE'}});}
            }}}><Button icon={<MoreVertical size={16}/>}>{t('Manage')}</Button></Dropdown>
              <Button onClick={()=>setPlaceAction('sync')}>{t('Sync')}</Button><Button onClick={()=>setPlaceAction('rockdb')}>{t('Open in RockDB')}</Button>
            </Space>;
                content={
                  ...(rock?{climbing:edit(<>{roped}{media}</>)}:{}),
                  ...(container?{places:edit(<>{roped}{media}</>)}:{}),
                  ...(kind==='SECTOR'?{access:edit(<>{tide}{information('approach')}{selectedPlace.kind==='SECTOR'?<Button type="primary" onClick={()=>openSectorPaths.current(selectedPlace)}>{t('Open approaches in Paths')}</Button>:null}</>)}:{}),
                  details:edit(<>{selectedPlace.kind==='SEARCH_AREA'?<SearchAreaProspectSummary prospect={placeProspect(selectedPlace)} consumption={'record' in selectedPlace?selectedPlace.record.searchArea?.consumption:undefined}/>:null}{selectedPlace.kind==='SEARCH_AREA'?<SearchAreaRadiusField place={selectedPlace} online={offline.online}
              canEdit={bootstrap?.capabilities.canCreate===true} onPreview={setSearchRadiusPreview}
              onSaved={place=>{setSelectedPlaceRecord(place);setSearchRadiusPreview(undefined);
                setActionStatus("Search area radius updated.");refreshPlaces();}}/>:null}{selectedPlace.kind === "BOULDER" && !selectedPlace.location ? (
              <Alert type="info" showIcon message={t("This Boulder has not been positioned yet. It can still receive protected photos.")} />
            ) : null}{kind!=='SECTOR'?tide:null}{information('details')}</>),
                  ...(kind!=='CLIMBING_FACILITY'||selectedPlace.management.deletion.status==='BLOCKED'?{sources:edit(<>{selectedPlace.kind!=='CLIMBING_FACILITY'?<PlaceDiscoverySource placeId={selectedPlace.placeId} online={offline.online} onOpen={selectDetectorCandidate}/>:null}{selectedPlace.management.deletion.status === "BLOCKED" ? (
              <details className="workspace-management"><summary>{t("Deletion restrictions")}</summary><Alert type="warning" showIcon message={t("Deletion is blocked")}
                description={selectedPlace.management.deletion.blockers
                  .map((blocker) => blocker === "HAS_DISCOVERY_EVIDENCE" ? t("Scan evidence is retained with the archived place.") : t(blocker.toLowerCase().replaceAll("_", " "))).join(" · ")} /></details>
            ) : null}</>)}:{}),
                };
              }
              return <><CanonicalRecordPanel onRoute={navigationAvailable?route.routeTo:undefined} onShow={setShownPanel} onView={onCanonicalView} id={selectedPlaceId} online={offline.online} revision={reloadVersion}
              section={placeTab} onSection={(section,kind)=>{setPlaceTab(section as typeof placeTab);if(section==='access'&&kind==='SECTOR'){changeParkingVisible(true);setMapAppearance(current=>effectiveViewMode==='DGT_2D'?{...current,twoD:{...current.twoD,approaches:true}}:{...current,threeD:{approaches:true}});setAccessCameraRequest({placeId:selectedPlaceId,key:crypto.randomUUID()});}}} onPlace={selectMapPlace}
              content={content} actions={actions} onShownSection={setShownSection} canEditClimb={bootstrap?.capabilities.canDrawTopo}
              onReviewChange={accepted=>{if(accepted)setActionStatus('Submitted. This record is no longer pending review.');refreshPlaces();}}/>
            {!selectedPlace&&(selectedPlaceLoading||selectedPlaceError)?<details className="rockdev-record-authoring"><summary>{t('Edit facts and drawings')}</summary>
              {selectedPlaceError?<Alert type="warning" message={t('Could not refresh the selected place')} description={selectedPlaceError}/>:<Skeleton active/>}</details>:null}
              {selectedPlace?<>{placeAction==='sync'?<Modal open title={t('Sync')} footer={null} onCancel={()=>setPlaceAction(undefined)}>
            <RockdevFieldProjectionPanel key={selectedPlace.placeId} placeId={selectedPlace.placeId} online={offline.online} refreshVersion={reloadVersion}/>
            {detailsOpen && selectedPlace.source === "MERGIN" ? <RockdevPlaceCommandsPanel key={selectedPlace.placeId}
              placeId={selectedPlace.placeId} online={offline.online} refreshVersion={reloadVersion} onSettled={refreshPlaces} /> : null}
            <Collapse items={[{key:'technical',label:t('Technical details'),children:<Space direction="vertical" className="site-detail-stack">
              <Typography.Text type="secondary">{t('Aggregate revision')} {selectedPlace.aggregateRevision} · {t('geometry revision')} {selectedPlace.geometryRevision}</Typography.Text>
              {collaborationUnavailable?<Alert type="warning" showIcon message={collaborationUnavailable}/>:null}
              {placeCollaborators.length?<Space wrap aria-label={t('Editors currently working here')}>{placeCollaborators.map(item=>{const label=collaboratorLabels.get(item.actor_user_id)??item.actor_user_id;return <Tag key={`${item.actor_user_id}:${item.field_key}`} title={label}><Avatar size="small">{label.slice(0,2).toUpperCase()}</Avatar> {label} · {item.field_key.replaceAll('_',' ').toLowerCase()}</Tag>;})}</Space>:null}
              {placeActivity.length?<Typography.Text type="secondary" aria-label={t('Recent collaboration activity')}>{placeActivity.join(' · ')}</Typography.Text>:null}
            </Space>}]}/>
            </Modal>:null}
              {placeAction==="rockdb"?<Modal open title="RockDB" footer={null} onCancel={()=>setPlaceAction(undefined)}><PublicationPanel key={selectedPlace.placeId} placeId={selectedPlace.placeId} online={offline.online} revision={reloadVersion} {...('record' in selectedPlace&&selectedPlace.record.review==='PENDING'?{review:'PENDING' as const}:{})}/></Modal>:null}</>:null}</>;
            })()}
          </PlaceDetailContent>
        ) : null}
      </WorkspacePanel>

      {ropedPlace?<RopedPlaceEditor key={ropedPlace.mode==='EDIT'?ropedPlace.id:'create:'+ropedPlace.kind} intent={ropedPlace} open={!offlinePanelOpen} online={offline.online}
        onMapChange={setRopedPlaceMap} onClose={()=>setRopedPlace(undefined)} onDone={result=>{setRopedPlace(undefined);
          if(result){setActionStatus(result.notice);refreshPlaces();if(result.created&&result.kind==='CLIFF')selectMapPlace(result.id);}}}/>:null}
      {ropedPick?<div className="draft-marker-sheet" role="status"><Typography.Text>{t('Click the map to place {value1}',{value1:ropedPick.label})}</Typography.Text>
        <Button size="small" onClick={()=>{ropedPick.resolve(undefined);setRopedPick(undefined);}}>{t('Cancel')}</Button></div>:null}
      {sketchCluster?<SketchClusterEditor key={sketchCluster.parentPlaceId} cluster={sketchCluster} open={positionOpen&&!offlinePanelOpen} onMapChange={setPositionMap}
        onClose={()=>{setSketchCluster(undefined);closePanel();}} onDone={notice=>{
          setSketchCluster(undefined);finishEditor();
          if(notice){setActionStatus(notice);refreshPlaces();}
        }}/>:positionTarget?<BoulderPositionEditor key={positionTarget.placeId} initialDraft={restoredPosition} onDraft={setPositionDraft} place={positionTarget} open={positionOpen&&!offlinePanelOpen} mapMarker={draftMarker} onMapChange={setPositionMap}
        onClose={closePanel} onDone={notice=>{
          setPositionTarget(undefined);finishEditor();
          if(notice){setActionStatus(notice);refreshPlaces();}
        }}/>:null}
      {geometryIntent?<ContainerGeometryEditor initialDraft={restoredGeometry} onDraft={setGeometryDraft} intent={geometryIntent} open={geometryOpen&&!offlinePanelOpen} online={offline.online}
        onMapChange={setGeometryMap}
        onClose={closePanel} onDone={result=>{
          setGeometryIntent(undefined);if(!result?.place)finishEditor();else setGeometryOpen(false);
          if(result){setActionStatus(result.notice);refreshPlaces();
            if(result.place){setSelectedPlaceId(result.place.placeId);setSelectedPlaceRecord(RockdevPlaceV5Schema.parse({
              ...result.place,characteristics:"characteristics" in result.place?result.place.characteristics:[],
            }));setDetailsOpen(true);setView("MAP");}}
        }}/>:null}

      <WorkspacePanel
        title={t(selectedDetectorCandidate ? candidateGroupPresentation[candidatePresentation[selectedDetectorCandidate.candidateKind].group].item : "Discovery candidate")}
        open={!offlinePanelOpen&&detectorDetailsOpen && selectedDetectorCandidateId !== undefined&&!createOpen&&!geometryOpen&&!positionOpen&&!scanDetailsOpen}
        compact={compactLayout&&sheetDetent==='peek'}
        {...selectionBack} onClose={closeMapSelection}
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
              if(sourceSha256){setDetectorDetailsOpen(false);setLegendOpen(true);setRasterSource(sourceSha256);
                setActiveRasterStates(current=>[{id:'discovery-imagery',visible:true,opacity:1},...current.filter(s=>s.id!=='discovery-imagery')]);}

              setDiscoveryLocate(current=>({coordinate:selectedDetectorCandidate.location.coordinates,revision:(current?.revision??0)+1}));
            }}
            canReview={bootstrap?.capabilities.canCreate===true&&(['CLIFF_TO_APRON','SCOUTING_AREA','POTENTIAL_CLIFF'].includes(selectedDetectorCandidate.candidateKind)||bootstrap?.capabilities.canAddBoulder===true)}
            canTransition={bootstrap?.capabilities.canTransition===true}
            canAddPhoto={bootstrap?.capabilities.canAddPhoto===true}
            {...(drawpileClientOrigin?{drawpileClientOrigin}:{})} {...(drawpileConfigurationError?{drawpileConfigurationError}:{})}
            // The saved place opens on its own first section (2.7.0), not always on its topos.
            onOpenPlace={selectMapPlace}
            onConsumed={()=>{setDetectorReloadVersion(n=>n+1);setDetectorCandidates(current=>current.filter(c=>c.objectId!==selectedDetectorCandidate.objectId));setSelectedDetectorCandidate(current=>current?{...current,status:'BUSTED'}:current);}}
            onPlaceSaved={place=>{
              const objectId=selectedDetectorCandidate.objectId;
              setSelectedDetectorCandidate(current=>current?.objectId===objectId?{...current,reviewedPlaceId:place.placeId}:current);
              setDetectorCandidates(current=>current.filter(c=>c.objectId!==objectId));
              setDetectorReloadVersion(n=>n+1);setReloadVersion(n=>n+1);
            }}
          />
        ) : null}
      </WorkspacePanel>

      {facilityEditor?<FacilityEditor {...facilityEditor} canPublish={bootstrap?.capabilities.canCurate===true} onClose={()=>setFacilityEditor(undefined)} onSaved={id=>{refreshPlaces();selectMapPlace(id);}}/>:null}
      <Modal
        className="workflow-compact-dialog" title={renamePlaceRecord ? t("Rename {value1}", {value1: t(renamePlaceRecord.kind.toLowerCase())}) : t("Rename place")}
        open={renamePlaceRecord !== undefined}
        okText={t("Close")}
        onOk={() => setRenamePlaceRecord(undefined)}
        onCancel={() => setRenamePlaceRecord(undefined)}
        destroyOnHidden
      >
        <Space direction="vertical" className="site-detail-stack">
          <Typography.Text type="secondary">
            {renamePlaceRecord?.kind === "BOULDER" ? t("Use the name climbers use for this individual Boulder.") : t("Use a geographic container name; do not use an individual Boulder name.")}
          </Typography.Text>
          {renamePlaceRecord?<CollaborativePlaceName key={renamePlaceRecord.placeId}
            placeId={renamePlaceRecord.placeId} initialName={renamePlaceRecord.name}
            onSaved={()=>{setActionStatus("Place name saved; projection pending");setReloadVersion(value=>value+1);}}/>:null}
        </Space>
      </Modal>

      <Modal
        title={t(deletePlaceRecord?.source==='ROCKEXPLORER'?"Archive place?":"Delete mistaken place?")}
        open={deletePlaceRecord !== undefined}
        okText={t(deletePlaceRecord?.source==='ROCKEXPLORER'?"Archive place":"Delete permanently")}
        okButtonProps={{ danger: true }}
        confirmLoading={placeCorrectionBusy}
        onOk={() => void submitPlaceDelete()}
        onCancel={() => { setDeletePlaceRecord(undefined); setDeleteMutationId(undefined); }}
        destroyOnHidden
      >
        <Alert type="warning" showIcon message={t(deletePlaceRecord?.source==='ROCKEXPLORER'?"Confirm archive":"Confirm permanent deletion")}
          description={t(deletePlaceRecord?.source==='ROCKEXPLORER'?"Archive {value1} and retain its records and history.":"This marks {value1} as a permanent user-confirmed mistake. Audit, action, snapshot, and outbox evidence is retained.", {value1: deletePlaceRecord?.name ?? "the place"})} />
      </Modal>

      <Modal
        title={transitionPlaceRecord ? t("Change stage · {value1}", {value1: transitionPlaceRecord.name}) : t("Change place stage")}
        open={transitionPlaceRecord !== undefined}
        okText={t("Apply transition")}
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
        {transitionPlaceRecord?<StagePublicationNotice status={transitionPublication.status} from={transitionPlaceRecord.lifecycle} to={transitionTarget}/>:null}
        <Form<TransitionFields> form={transitionForm} layout="vertical">
          <Form.Item name="state" label={t("New stage")} rules={[{ required: true }]}>
            <Select options={stateOptions.filter((option) => option.value !== transitionPlaceRecord?.lifecycle && allowedPlaceStages(transitionPlaceRecord?.kind??'BOULDER').some(stage=>stage===option.value))} />
          </Form.Item>

        </Form>
      </Modal>
    </PanelBackContext.Provider></ExplorerProvider>
  );
}
