import type {RockdevPlaceV4,RockdevMapCatalog,MapNodeV1,GeographicSearchEntry,DiscoveryMapMarker,
  DiscoveryCoverageMode,MapLayerDescriptor,MapLayerState,DiscoveryScanCoverage as DiscoveryCoverage,
  PrioritySelectedCell,PriorityRulesStatus,ScanningCellPreviewSchema} from '@topomare/rockdev-contracts';
import type {z as ScanningZod} from 'zod';
import type {MapCamera,MapCameraRequest} from './map-view-policy.js';
import type {ContainerPlace} from './place-map-hierarchy.js';
import type {TerrainTool} from './MapLayerControl.js';
import type {TerrainSampleStatus,TerrainProfileSample} from './terrain-sampler.js';
import type {PlaceGeometryDraft,BoundaryCoordinate} from './place-geometry-map.js';
import type {WorkspaceApproachDraft,WorkspaceAccessOverlay} from './workspace-approach-map.js';
import type {MapContextPoint} from './MapContextMenu.js';
import type {DiscoveryCandidateChoice} from './DiscoveryCandidateChoices.js';
import type {BuildingMapFacts} from './map-annotations.js';
import type {SelectionOperation,SelectionGesture} from './priority-selection.js';

export type TerrainMeasurement = {
  kind: "ELEVATION";
  status: TerrainSampleStatus;
  coordinate: [number, number];
  elevationMetres?: number;
  sourceId?: string;
  nativeResolutionMetres?: number;
  samplingResolutionMetres?:number;
  verticalDatum?:string;
  surfaceModel?:boolean;
  sourceTitle?:string;
} | {
  kind: "PROFILE";
  status: TerrainSampleStatus;
  from: [number, number];
  to: [number, number];
  samples: TerrainProfileSample['samples'];
  sourceId?: string;
  nativeResolutionMetres?: number;
  verticalDatum?:string;
  surfaceModel?:boolean;
  sourceTitle?:string;
};

export interface TrailSegmentFacts {
  osmWayId?: string;
  trailClass?: string;
  name?: string;
  ref?: string;
  surface?: string;
  accessClass?: string;
}
// Shared contract: tool state remains in the workspace, not in either renderer.
export type WorkspaceMapProps = {
  rasterLayers?:readonly MapLayerDescriptor[];rasterStates?:readonly MapLayerState[];
  onRasterError?:(message:string|undefined)=>void;
  inspectCoordinate?:boolean;onInspectCoordinate?:(coordinate:[number,number])=>void;
  coverageMode?:DiscoveryCoverageMode;coverageOpacity?:number;
  scanCoverage?:DiscoveryCoverage;
  geologyOutline?:PrioritySelectedCell['geometry'];
  scanningOrigin?:[number,number];scanningCells?:ScanningZod.infer<typeof ScanningCellPreviewSchema>['cells'];
  priorityRulePreview?:PriorityRulesStatus['examples'];priorityRuleArea?:PrioritySelectedCell['geometry'];
  prioritySelection?:readonly PrioritySelectedCell[];selectionMode?:SelectionOperation;onSelectionGesture?:(gesture:SelectionGesture)=>void;
  selectingScanCells?:boolean;selectedScanCellIds?:readonly string[];
  showScanCoverage?:boolean;
  scanCoverageStale?:boolean;
  onScanCoverageSelect?:(id:string)=>void;
  active?: boolean;
  cameraRequest?: MapCameraRequest;
  mapRevealRevision?:number;
  onCameraChange?: (camera: MapCamera) => void;
  mapBottomInset?: number;
  hierarchyPlaces: RockdevPlaceV4[];
  selectedPlaceId?: string;
  selectedNodeKey?:string;
  selectedNodePlaceIds?:readonly string[];
  onNodeSelect?:(node:MapNodeV1)=>void;
  exploreNode?:{node:MapNodeV1;revision:number};
  fanNode?:MapNodeV1;
  selectedFootprint?: ContainerPlace;
  footprintFocusRevision?: number;
  imageryRefresh?:number;
  detectorCandidates?: DiscoveryMapMarker[];
  showDetectorCandidates?: boolean;
  selectedDetectorCandidateId?: string;
  mapCatalog?: RockdevMapCatalog;
  baseSourceId?: string;
  overlaySourceIds: string[];
  portablePackRevision?: string;
  imageryArchiveRevision?: string;
  geologyArchiveRevision?: string;
  terrainEnabled: boolean;
  terrainTool: TerrainTool;
  coordinatePicking: boolean;
  online?: boolean;
  markerPlacementEnabled?: boolean;
  draftMarker?: [number, number];
  geometryDraft?: PlaceGeometryDraft;
  approachDraft?:WorkspaceApproachDraft;
  accessOverlay?:WorkspaceAccessOverlay;accessFitRevision?:number;
  geometryFrame?: {key:number;coordinates:BoundaryCoordinate[]};
  onSelect: (placeId: string) => void;
  onDetectorCandidateSelect?: (candidateId: string) => void;
  onCandidateGroupSelect?: (choice: DiscoveryCandidateChoice) => void;
  candidateGroupExplore?: {coordinate:[number,number];zoom:number;revision:number};
  onCoordinatePick: (longitude: number, latitude: number) => void;
  onDraftMarkerChange?: (coordinate: [number, number]) => void;
  onMapContextMenu?: (point:MapContextPoint|undefined)=>void;
  onTrailSegment?: (facts: TrailSegmentFacts) => void;
  onTerrainMeasurement?: (measurement: TerrainMeasurement) => void;
  onViewportChange?: (viewport: {
    west: number; south: number; east: number; north: number; zoom: number;
  }) => void;
  namesEnabled?: boolean;
  poisEnabled?: boolean;
  poiCategories?: readonly string[];
  buildingsEnabled?: boolean;
  hillshadeEnabled?: boolean;
  geographicSelection?: GeographicSearchEntry;
  geographicLocateRevision?: number;
  discoveryLocate?: { coordinate: [number, number]; revision: number };
  onBuildingSelect?: (facts: BuildingMapFacts) => void;
};

