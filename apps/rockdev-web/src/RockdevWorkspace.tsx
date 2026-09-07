import type {
  RockdevDetectorMapCandidateKind,
  RockdevDetectorCandidateMapItem,
  RockdevDetectorCandidateStatus,
  RockdevDetectorStatusResponse,
  RockdevMapCatalog,
  RockdevDetectionProvenanceV1,
  RockdevSiteRecord,
  RockdevSiteState,
  RockdevPlaceFeedResponse,
  RockdevPlaceKind,
  RockdevParentCandidatesResponse,
  RockdevPlaceV2,
} from "@topomare/rockdev-contracts";
import {
  Alert,
  Button,
  Card,
  Collapse,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Pagination,
  Popover,
  Segmented,
  Select,
  Skeleton,
  Space,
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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MapAttribution } from "./MapAttribution.js";
import { MapLayerControl, type TerrainTool } from "./MapLayerControl.js";
import {
  loadMapCatalog,
  mapAreaCoversPoint,
  mapStyleSources,
  retainOrSelectBaseSource,
} from "./map-catalog-api.js";
import { loadDetectionProvenance, loadSites, transitionSite } from "./site-api.js";
import {
  SiteMap,
  type MapSelectionBounds,
  type MapNavigationOverlay,
  type TerrainMeasurement,
  type TrailSegmentFacts,
} from "./SiteMap.js";
import { RockdevMediaPanel } from "./RockdevMediaPanel.js";
import { RockdevFieldProjectionPanel } from "./RockdevFieldProjectionPanel.js";
import { RockdevOfflineHierarchyBatch } from "./RockdevOfflineHierarchyBatch.js";
import { RockdevHierarchyView } from "./RockdevHierarchyView.js";
import { RockdevPromotionPanel } from "./RockdevPromotionPanel.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";
import { RockdevOfflinePanel, type RockdevMapViewport } from "./RockdevOfflinePanel.js";
import { TrailRoutingClient } from "./trail-routing-client.js";
import {
  distanceFromPolylineMetres,
  type TrailRouteResult,
} from "./trail-navigation.js";
import type {
  MountedPortableImagery,
  MountedPortableMapPackV2,
} from "./offline-pmtiles.js";
import { DetectorReviewPanel } from "./DetectorReviewPanel.js";
import { loadDetectorCandidates, loadDetectorStatus } from "./detector-review-api.js";
import {
  createPointProposal,
  deletePlace,
  loadParentCandidates,
  loadPlaceViewport,
  renamePlace,
} from "./place-api.js";
import { MapLegend } from "./MapLegend.js";
import { lifecyclePresentation } from "./presentation-registry.js";
import {
  DEFAULT_TERRAIN_ENABLED,
  isValidDraftMarkerCoordinate,
  mapViewportNeedsUpdate,
} from "./site-map-policy.js";

const states: RockdevSiteState[] = [
  "POTENTIAL_UNVISITED",
  "SCOUTED",
  "BUSTED",
  "DEVELOPMENT_STARTED",
  "DEVELOPMENT_ADVANCED",
];

const statePresentation: Record<RockdevSiteState, { label: string; color: string }> = Object.fromEntries(
  Object.entries(lifecyclePresentation).filter(([key]) => key !== "ARCHIVED")
    .map(([key, value]) => [key, { label: value.label, color: value.color }]),
) as Record<RockdevSiteState, { label: string; color: string }>;

type WorkspaceView = "MAP" | "HIERARCHY";
type CanvasMapTool = "BROWSE" | "PLACE_MARKER" | "PACK_SELECT" | "ELEVATION" | "PROFILE" | "NAVIGATING";

interface CreateFields {
  kind: RockdevPlaceKind;
  name: string;
  parentPlaceId?: string;
  notes?: string;
  longitude: number;
  latitude: number;
}

interface TransitionFields {
  state: RockdevSiteState;
  potential?: number;
  reason: string;
}

function StateTag({ site }: { site: RockdevSiteRecord }) {
  const presentation = statePresentation[site.state];
  return (
    <Tag color={presentation.color}>
      {presentation.label}{site.potential === undefined ? "" : ` · ${site.potential}/3`}
    </Tag>
  );
}

function terrainMeasurementText(measurement: TerrainMeasurement): string {
  const completeness = measurement.status === "COMPLETE" ? "complete"
    : measurement.status === "PARTIAL" ? "partial" : "unavailable";
  const source = measurement.sourceId
    ? ` · ${measurement.sourceId}${measurement.nativeResolutionMetres
      ? ` (${measurement.nativeResolutionMetres} m native resolution)` : ""}`
    : "";
  if (measurement.kind === "ELEVATION") {
    const location = `${measurement.coordinate[1].toFixed(6)}, ${measurement.coordinate[0].toFixed(6)}`;
    return measurement.elevationMetres === undefined
      ? `Terrain elevation unavailable at ${location}${source}.`
      : `Terrain elevation · ${measurement.elevationMetres.toFixed(1)} m (Cascais height datum) · ${location}${source} · ${completeness}`;
  }
  const measured = measurement.samples.flatMap((sample) =>
    sample.elevationMetres === undefined ? [] : [sample.elevationMetres]);
  const distance = measurement.samples.at(-1)?.distanceMetres ?? 0;
  return measured.length === 0
    ? `Terrain profile · ${distance.toFixed(0)} m · analytical elevation unavailable${source}.`
    : `Terrain profile · ${distance.toFixed(0)} m · ${Math.min(...measured).toFixed(1)}–${Math.max(...measured).toFixed(1)} m${source} · ${completeness}.`;
}

function coordinateDistanceMetres(left: [number, number], right: [number, number]): number {
  const radians = (value: number) => value * Math.PI / 180;
  const latitude = radians((left[1] + right[1]) / 2);
  return Math.hypot(
    radians(right[0] - left[0]) * Math.cos(latitude),
    radians(right[1] - left[1]),
  ) * 6_371_008.8;
}

function provisionalPointFootprint(
  coordinate: [number, number],
  radiusMetres = 5,
) {
  const latitudeRadians = coordinate[1] * Math.PI / 180;
  const latitudeRadius = radiusMetres / 6_371_008.8 * 180 / Math.PI;
  const longitudeRadius = latitudeRadius / Math.max(0.01, Math.cos(latitudeRadians));
  const ring = Array.from({ length: 17 }, (_, index): [number, number] => {
    const angle = index / 16 * Math.PI * 2;
    return [
      coordinate[0] + Math.cos(angle) * longitudeRadius,
      coordinate[1] + Math.sin(angle) * latitudeRadius,
    ];
  });
  return { type: "Polygon" as const, coordinates: [ring] };
}

function contextualChildKinds(kind: RockdevPlaceKind): RockdevPlaceKind[] {
  if (kind === "REGION") return ["AREA"];
  if (kind === "AREA") return ["AREA", "SECTOR"];
  if (kind === "SECTOR") return ["SECTOR", "BOULDER"];
  return [];
}

export function RockdevWorkspace({
  merginUrl,
  merginError,
  drawpileClientOrigin,
  drawpileConfigurationError,
  catalogReviewUrlTemplate,
  catalogReviewConfigurationError,
}: {
  merginUrl?: string;
  merginError?: string;
  drawpileClientOrigin?: string;
  drawpileConfigurationError?: string;
  catalogReviewUrlTemplate?: string;
  catalogReviewConfigurationError?: string;
}) {
  const [query, setQuery] = useState("");
  const [state, setState] = useState<RockdevSiteState>();
  const [view, setView] = useState<WorkspaceView>("MAP");
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<Awaited<ReturnType<typeof loadSites>>>();
  const [selectedSiteId, setSelectedSiteId] = useState<string>();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [reloadVersion, setReloadVersion] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [createMutationId, setCreateMutationId] = useState<string>();
  const [createParentContextId, setCreateParentContextId] = useState<string>();
  const [parentCandidates, setParentCandidates] = useState<RockdevParentCandidatesResponse>();
  const [parentCandidatesLoading, setParentCandidatesLoading] = useState(false);
  const [parentCandidatesError, setParentCandidatesError] = useState<string>();
  const [transitionSiteRecord, setTransitionSiteRecord] = useState<RockdevSiteRecord>();
  const [transitionMutationId, setTransitionMutationId] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [createForm] = Form.useForm<CreateFields>();
  const [transitionForm] = Form.useForm<TransitionFields>();
  const [viewport, setViewport] = useState<RockdevMapViewport>();
  const [placeFeed, setPlaceFeed] = useState<RockdevPlaceFeedResponse>();
  const [placeFeedError, setPlaceFeedError] = useState<string>();
  const [placeReloadVersion, setPlaceReloadVersion] = useState(0);
  const [selectedPlaceId, setSelectedPlaceId] = useState<string>();
  const [renamePlaceRecord, setRenamePlaceRecord] = useState<RockdevPlaceV2>();
  const [renameMutationId, setRenameMutationId] = useState<string>();
  const [renameName, setRenameName] = useState("");
  const [renameError, setRenameError] = useState<string>();
  const [deletePlaceRecord, setDeletePlaceRecord] = useState<RockdevPlaceV2>();
  const [deleteMutationId, setDeleteMutationId] = useState<string>();
  const [placeCorrectionBusy, setPlaceCorrectionBusy] = useState(false);
  const [mapCatalog, setMapCatalog] = useState<RockdevMapCatalog>();
  const [mapCatalogError, setMapCatalogError] = useState<string>();
  const [baseSourceId, setBaseSourceId] = useState<string>();
  const [overlaySourceIds, setOverlaySourceIds] = useState<string[]>([]);
  const [terrainEnabled, setTerrainEnabled] = useState(DEFAULT_TERRAIN_ENABLED);
  const [terrainTool, setTerrainTool] = useState<TerrainTool>("NONE");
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
  const [portablePackBounds, setPortablePackBounds] = useState<MapSelectionBounds>();
  const [mountedPortableImagery, setMountedPortableImagery] = useState<MountedPortableImagery>();
  const [mountedPortableGeology, setMountedPortableGeology] = useState<MountedPortableMapPackV2["geology"]>();
  const [routingReady, setRoutingReady] = useState(false);
  const routingClient = useRef<TrailRoutingClient | undefined>(undefined);
  const geolocationWatch = useRef<number | undefined>(undefined);
  const offRouteFixes = useRef<{ count: number; startedAt: number }>({ count: 0, startedAt: 0 });
  const navigationRouteRef = useRef<TrailRouteResult | undefined>(undefined);
  const navigationDestinationRef = useRef<[number, number] | undefined>(undefined);
  const [detectionProvenance, setDetectionProvenance] = useState<RockdevDetectionProvenanceV1>();
  const [detectorStatus, setDetectorStatus] = useState<RockdevDetectorStatusResponse>();
  const [detectorCandidates, setDetectorCandidates] = useState<RockdevDetectorCandidateMapItem[]>([]);
  const [detectorEnabled, setDetectorEnabled] = useState(false);
  const [detectorKind, setDetectorKind] = useState<RockdevDetectorMapCandidateKind>();
  const [detectorCandidateStatus, setDetectorCandidateStatus] = useState<RockdevDetectorCandidateStatus>();
  const [detectorMinimumScore, setDetectorMinimumScore] = useState(0.35);
  const [selectedDetectorCandidate, setSelectedDetectorCandidate] = useState<RockdevDetectorCandidateMapItem>();
  const [detectorDetailsOpen, setDetectorDetailsOpen] = useState(false);
  const [detectorError, setDetectorError] = useState<string>();
  const [detectorReloadVersion, setDetectorReloadVersion] = useState(0);
  const detectorBecameAvailable = useRef(false);
  const offline = useRockdevOffline();
  const legacySiteOfflineReadOnly = !offline.online &&
    offline.snapshot?.workspace.schemaVersion === 5;
  const transitionState = Form.useWatch("state", transitionForm);
  const createKind = Form.useWatch("kind", createForm);
  const createLongitude = Form.useWatch("longitude", createForm);
  const createLatitude = Form.useWatch("latitude", createForm);
  const createParentPlaceId = Form.useWatch("parentPlaceId", createForm);
  const limit = 100;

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
      if (!currentParentId || !response.candidates.some((candidate) =>
        candidate.placeId === currentParentId)) {
        createForm.setFieldValue("parentPlaceId", response.recommendation?.parentPlaceId);
      }
    };

    if (!offline.online) {
      const workspace = offline.snapshot?.workspace;
      if (workspace?.schemaVersion !== 5) {
        setParentCandidates(undefined);
        setParentCandidatesError("Point-place creation offline requires a field-v2 workspace.");
        setParentCandidatesLoading(false);
        return;
      }
      const validKinds: RockdevPlaceKind[] = createKind === "AREA" ? ["REGION", "AREA"]
        : createKind === "SECTOR" ? ["AREA", "SECTOR"] : ["SECTOR"];
      const placeById = new Map(workspace.placeHierarchy.places.map(
        (place) => [place.placeId, place] as const,
      ));
      const assignedPlaceIds = new Set(
        workspace.placeAssignments.map((assignment) => assignment.placeId),
      );
      const candidates = workspace.placeHierarchy.places.flatMap((place) => {
        if (place.kind === "BOULDER" || !validKinds.includes(place.kind) ||
            !assignedPlaceIds.has(place.placeId)) return [];
        const breadcrumbs = [];
        let cursor: RockdevPlaceV2 | undefined = place;
        const visited = new Set<string>();
        while (cursor && cursor.kind !== "BOULDER" && !visited.has(cursor.placeId) &&
            breadcrumbs.length < 32) {
          visited.add(cursor.placeId);
          breadcrumbs.unshift({
            placeId: cursor.placeId,
            kind: cursor.kind,
            name: cursor.name,
            aggregateRevision: cursor.aggregateRevision,
          });
          cursor = cursor.parentPlaceId ? placeById.get(cursor.parentPlaceId) : undefined;
        }
        const covers = mapAreaCoversPoint(place.footprint, location);
        return [{
          placeId: place.placeId,
          kind: place.kind,
          name: place.name,
          depth: place.depth,
          aggregateRevision: place.aggregateRevision,
          containmentStatus: covers ? "COVERS" as const : "OUTSIDE" as const,
          distanceMetres: covers ? 0 : coordinateDistanceMetres(place.labelPoint.coordinates, location),
          breadcrumbs,
        }];
      }).sort((left, right) =>
        Number(right.placeId === createParentContextId) - Number(left.placeId === createParentContextId) ||
        Number(right.containmentStatus === "COVERS") - Number(left.containmentStatus === "COVERS") ||
        (left.containmentStatus === "COVERS" ? right.depth - left.depth
          : left.distanceMetres - right.distanceMetres) ||
        right.depth - left.depth || left.name.localeCompare(right.name) ||
        left.placeId.localeCompare(right.placeId));
      const recommended = candidates.find((candidate) => candidate.placeId === createParentContextId) ??
        candidates.find((candidate) => candidate.containmentStatus === "COVERS") ?? candidates[0];
      if (!recommended) {
        setParentCandidates(undefined);
        setParentCandidatesError(`No active ${validKinds.join(" or ")} parent is available offline.`);
        setParentCandidatesLoading(false);
        return;
      }
      applyCandidates({
        schemaVersion: 2,
        contract: "topomare.rockdev.parent-candidates.v2",
        childKind: createKind,
        location: { type: "Point", coordinates: location },
        candidates,
        recommendation: {
          parentPlaceId: recommended.placeId,
          basis: recommended.placeId === createParentContextId ? "SELECTED_CONTEXT"
            : recommended.containmentStatus === "COVERS" ? "DEEPEST_COVERING" : "NEAREST",
          outsideFootprint: recommended.containmentStatus === "OUTSIDE",
        },
      });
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

  const updateViewport = useCallback((next: RockdevMapViewport) => {
    setViewport((current) => mapViewportNeedsUpdate(current, next) ? next : current);
  }, []);

  useEffect(() => {
    if (!offline.online) {
      const workspace = offline.snapshot?.workspace;
      setPlaceFeed(workspace?.schemaVersion === 4 || workspace?.schemaVersion === 5 ? {
        schemaVersion: 2,
        contract: "topomare.rockdev.places.v2",
        places: workspace.placeHierarchy.places,
        truncated: false,
      } : undefined);
      setPlaceFeedError(undefined);
      return;
    }
    if (!viewport || viewport.east - viewport.west > 10 ||
        viewport.north - viewport.south > 10) {
      setPlaceFeed(undefined);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadPlaceViewport({ ...viewport, limit: 5_000 }, controller.signal)
        .then((feed) => { setPlaceFeed(feed); setPlaceFeedError(undefined); })
        .catch((caught: Error & { status?: number }) => {
          if (controller.signal.aborted) return;
          if (caught.status === 503 || caught.status === 404) {
            setPlaceFeed(undefined);
            setPlaceFeedError(undefined);
          } else setPlaceFeedError(caught.message);
        });
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [offline.online, offline.snapshot, placeReloadVersion, viewport]);

  useEffect(() => {
    if (!offline.online && offline.snapshot?.workspace.schemaVersion !== 1 && offline.snapshot) {
      setMapCatalog(offline.snapshot.workspace.mapCatalog);
      setMapCatalogError(undefined);
      return;
    }
    const controller = new AbortController();
    void loadMapCatalog(controller.signal)
      .then((catalog) => {
        setMapCatalog(catalog);
        setMapCatalogError(undefined);
      })
      .catch((caught) => {
        if (controller.signal.aborted) return;
        if (offline.snapshot?.workspace.schemaVersion !== 1 && offline.snapshot) {
          setMapCatalog(offline.snapshot.workspace.mapCatalog);
          setMapCatalogError("Network unavailable; using the encrypted offline map catalog.");
        } else {
          setMapCatalogError(caught instanceof Error ? caught.message : "Could not load map catalog");
        }
      });
    return () => controller.abort();
  }, [offline.online, offline.snapshot?.workspace.schemaVersion !== 1 && offline.snapshot
    ? offline.snapshot.workspace.mapCatalog.catalogVersion : undefined]);

  useEffect(() => {
    if (!mapCatalog) return;
    const selected = retainOrSelectBaseSource(mapCatalog, baseSourceId, offline.online);
    if (selected !== baseSourceId) setBaseSourceId(selected);
  }, [baseSourceId, mapCatalog]);

  useEffect(() => {
    if (!mapCatalog) return;
    const trail = mapCatalog.sources.find((source) => source.role === "TRAIL_OVERLAY");
    if (trail) {
      setOverlaySourceIds((current) => current.includes(trail.sourceId)
        ? current : [...current, trail.sourceId]);
    }
    if (mapCatalog.schemaVersion === 1 || !mapCatalog.trailRoutingGraph) {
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
    if (!offline.online && offline.snapshot) {
      const normalizedQuery = query.trim().toLocaleLowerCase();
      const sites = offline.snapshot.sites.sites.filter((site) =>
        (!state || site.state === state) &&
        (normalizedQuery === "" || site.name.toLocaleLowerCase().includes(normalizedQuery)),
      );
      setPage({
        ...offline.snapshot.sites,
        sites,
        total: sites.length,
        limit,
        offset: 0,
      });
      setLoading(false);
      setError(undefined);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(undefined);
      void loadSites(
        { query, ...(state ? { state } : {}), limit, offset },
        controller.signal,
      )
        .then((result) => {
          setPage(result);
          if (query.trim() === "" && !state && offset === 0) void offline.cacheSites(result);
          setSelectedSiteId((current) =>
            current && result.sites.some((site) => site.id === current) ? current : undefined,
          );
        })
        .catch((caught) => {
          if (!controller.signal.aborted) {
            if (offline.snapshot) {
              setPage(offline.snapshot.sites);
              setError("Network unavailable; showing the encrypted offline workspace.");
            } else {
              setError(caught instanceof Error ? caught.message : "Could not load RockDev locations");
            }
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [offset, query, reloadVersion, state, offline.online]);

  useEffect(() => {
    if (!offline.online) {
      setDetectorStatus(undefined);
      setDetectorCandidates([]);
      setDetectorEnabled(false);
      detectorBecameAvailable.current = false;
      return;
    }
    const controller = new AbortController();
    void loadDetectorStatus(controller.signal).then((status) => {
      setDetectorStatus(status);
      setDetectorError(undefined);
      if (status.bootstrapRunId && !detectorBecameAvailable.current) {
        detectorBecameAvailable.current = true;
        setDetectorEnabled(true);
      }
    }).catch((caught) => {
      if (!controller.signal.aborted) {
        setDetectorError(caught instanceof Error ? caught.message : "Could not load detector status");
      }
    });
    return () => controller.abort();
  }, [detectorReloadVersion, offline.online, reloadVersion]);

  useEffect(() => {
    if (!offline.online || !detectorEnabled || !detectorStatus?.bootstrapRunId || !viewport) return;
    if (viewport.east - viewport.west > 5 || viewport.north - viewport.south > 5) {
      setDetectorCandidates([]);
      setDetectorError("Zoom into a bounded area to load LiDAR candidates.");
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void loadDetectorCandidates({
        west: viewport.west,
        south: viewport.south,
        east: viewport.east,
        north: viewport.north,
        ...(detectorKind ? { kind: detectorKind } : {}),
        ...(detectorCandidateStatus ? { status: detectorCandidateStatus } : {}),
        minimumScore: detectorMinimumScore,
      }, controller.signal).then((result) => {
        setDetectorCandidates(result.candidates);
        setDetectorError(undefined);
        setSelectedDetectorCandidate((selected) => selected
          ? result.candidates.find((candidate) => candidate.candidateId === selected.candidateId) ?? selected
          : undefined);
      }).catch((caught) => {
        if (!controller.signal.aborted) {
          setDetectorError(caught instanceof Error ? caught.message : "Could not load detector candidates");
        }
      });
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    detectorCandidateStatus,
    detectorEnabled,
    detectorKind,
    detectorMinimumScore,
    detectorReloadVersion,
    detectorStatus?.bootstrapRunId,
    offline.online,
    viewport,
  ]);

  const selectedSite = page?.sites.find((site) => site.id === selectedSiteId);
  const selectedPlace = placeFeed?.places.find((place) => place.placeId === selectedPlaceId);
  const selectedMapItemId = selectedPlaceId ?? selectedSiteId;
  const selectSite = useCallback((siteId: string) => {
    setSelectedPlaceId(undefined);
    setSelectedSiteId(siteId);
    setSelectedDetectorCandidate(undefined);
    setDetectorDetailsOpen(false);
    setDetailsOpen(true);
  }, []);
  const selectMapPlace = useCallback((placeId: string) => {
    const place = placeFeed?.places.find((candidate) => candidate.placeId === placeId);
    if (!place) {
      selectSite(placeId);
      return;
    }
    setSelectedSiteId(undefined);
    setSelectedPlaceId(placeId);
    setSelectedDetectorCandidate(undefined);
    setDetectorDetailsOpen(false);
    setDetailsOpen(true);
  }, [placeFeed?.places, selectSite]);
  const nearbyDraftSite = draftMarker ? page?.sites
    .map((site) => ({ site, distance: coordinateDistanceMetres(site.location.coordinates, draftMarker) }))
    .filter(({ distance }) => distance <= 250)
    .sort((left, right) => left.distance - right.distance)[0] : undefined;

  useEffect(() => {
    if (!selectedSiteId || !offline.online) {
      setDetectionProvenance(undefined);
      return;
    }
    const controller = new AbortController();
    void loadDetectionProvenance(selectedSiteId, controller.signal)
      .then(setDetectionProvenance)
      .catch(() => {
        if (!controller.signal.aborted) setDetectionProvenance(undefined);
      });
    return () => controller.abort();
  }, [offline.online, selectedSiteId]);
  const activeMapSources = useMemo(() => {
    if (!mapCatalog) return [];
    return mapStyleSources(
      mapCatalog,
      baseSourceId,
      overlaySourceIds,
      terrainEnabled || terrainTool !== "NONE",
    );
  }, [baseSourceId, mapCatalog, overlaySourceIds, terrainEnabled, terrainTool]);
  const mapAttributions = useMemo(() => Array.from(new Map(
    activeMapSources.map((source) => [
      `${source.attribution.url}\0${source.attribution.text}`,
      source.attribution,
    ]),
  ).values()), [activeMapSources]);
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
    setCanvasTool("BROWSE");
  }, []);

  const updatePortablePackBounds = useCallback((bounds: MapSelectionBounds) => {
    const corners: [number, number][] = [
      [bounds.west, bounds.south], [bounds.west, bounds.north],
      [bounds.east, bounds.south], [bounds.east, bounds.north],
    ];
    if (mapCatalog && mapCatalog.schemaVersion !== 1 &&
        !corners.every((corner) => mapAreaCoversPoint(mapCatalog.areas.acquisition, corner))) {
      setError("Portable imagery pack rectangles must remain inside the reviewed Arrábida imagery coverage.");
      return;
    }
    setError(undefined);
    setPortablePackBounds(bounds);
    setCanvasTool("BROWSE");
  }, [mapCatalog]);

  const calculateNavigationRoute = useCallback(async (
    start: [number, number],
    destination: [number, number],
  ) => {
    const client = routingClient.current;
    if (!client || !routingReady) throw new Error("The offline Arrábida trail graph is not ready");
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
    if (!routingReady) {
      setNavigationStatus("The offline Arrábida trail graph is not ready.");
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

  const submitCreate = async () => {
    if (!createMutationId) return;
    const values = await createForm.validateFields();
    setSubmitting(true);
    setError(undefined);
    try {
      const location = {
        type: "Point" as const,
        coordinates: [values.longitude, values.latitude] as [number, number],
      };
      const selectedParent = values.kind === "REGION" ? undefined
        : parentCandidates?.candidates.find((candidate) =>
          candidate.placeId === values.parentPlaceId);
      if (values.kind !== "REGION" && !selectedParent) {
        throw new Error("Choose a valid active parent before creating this place");
      }
      const common = {
        mutationId: createMutationId,
        name: values.name,
        location,
      };
      const result = offline.online
        ? values.kind === "REGION"
          ? await createPointProposal({ ...common, kind: "REGION" })
          : values.kind === "BOULDER"
            ? await createPointProposal({
              ...common,
              kind: "BOULDER",
              parentPlaceId: selectedParent!.placeId,
              expectedParentAggregateRevision: selectedParent!.aggregateRevision,
              ...(values.notes?.trim() ? { notes: values.notes.trim() } : {}),
              positionSource: "MANUAL",
            })
            : await createPointProposal({
              ...common,
              kind: values.kind,
              parentPlaceId: selectedParent!.placeId,
              expectedParentAggregateRevision: selectedParent!.aggregateRevision,
            })
        : undefined;
      let locallyCreatedPlace: RockdevPlaceV2 | undefined;
      if (!offline.online) {
        const workspace = offline.snapshot?.workspace;
        if (!offline.unlocked || workspace?.schemaVersion !== 5) {
          throw new Error("Unlock a field-v2 offline workspace before creating places offline");
        }
        const parentPlace = selectedParent
          ? workspace.placeHierarchy.places.find((place) => place.placeId === selectedParent.placeId)
          : undefined;
        const parentAssignment = selectedParent
          ? workspace.placeAssignments.find((assignment) =>
            assignment.placeId === selectedParent.placeId)
          : undefined;
        if (selectedParent && (!parentPlace || !parentAssignment)) {
          throw new Error("The selected parent is not assigned in the current field-v2 project");
        }
        await offline.queueOperations([{
          kind: "PLACE_CREATE",
          operationId: createMutationId,
          featureId: createMutationId,
          placeKind: values.kind,
          parent: parentPlace && parentAssignment ? {
            referenceKind: "ASSIGNED_PLACE",
            placeId: parentPlace.placeId,
            sourceFeatureId: parentAssignment.sourceFeatureId,
            expectedAggregateRevision: parentPlace.aggregateRevision,
            expectedGeometryRevision: parentPlace.geometryRevision,
          } : null,
          name: values.name,
          lifecycle: "POTENTIAL_UNVISITED",
          ...(values.kind === "BOULDER" && values.notes?.trim()
            ? { notes: values.notes.trim() } : {}),
          location,
          observedAt: new Date().toISOString(),
        }]);
        const now = new Date().toISOString();
        const shared = {
          placeId: createMutationId,
          name: values.name,
          parentPlaceId: parentPlace?.placeId ?? null,
          depth: (parentPlace?.depth ?? -1) + 1,
          lifecycle: "POTENTIAL_UNVISITED" as const,
          source: "MERGIN" as const,
          aggregateRevision: 1,
          geometryRevision: 1,
          management: {
            renameMode: "MERGIN_SYNC" as const,
            deletion: {
              status: "BLOCKED" as const,
              blockers: ["SOURCE_OWNED" as const, "MERGIN_DELETE_UNSUPPORTED" as const],
            },
          },
          createdAt: now,
          updatedAt: now,
        };
        locallyCreatedPlace = values.kind === "BOULDER" ? {
          ...shared,
          kind: "BOULDER",
          parentPlaceId: parentPlace!.placeId,
          depth: parentPlace!.depth + 1,
          location,
          positionSource: "MANUAL",
          originatingCandidateId: null,
          ...(values.notes?.trim() ? { notes: values.notes.trim() } : {}),
        } : {
          ...shared,
          kind: values.kind,
          labelPoint: location,
          footprint: provisionalPointFootprint(location.coordinates),
          footprintMode: "PROVISIONAL",
          revealChildrenAtZoom: 16,
          provisionalReason: "NO_LOCATED_DESCENDANT_BOULDERS",
        };
      }
      const createdPlace = result?.place ?? locallyCreatedPlace;
      setCreateOpen(false);
      setCreateMutationId(undefined);
      setCreateParentContextId(undefined);
      setParentCandidates(undefined);
      setDraftMarker(undefined);
      setCanvasTool("BROWSE");
      createForm.resetFields();
      setQuery("");
      setState(undefined);
      setOffset(0);
      setSelectedSiteId(undefined);
      setSelectedPlaceId(createdPlace?.placeId);
      setDetailsOpen(true);
      if (createdPlace) {
        setPlaceFeed((current) => current ? {
          ...current,
          places: [createdPlace, ...current.places.filter(
            (place) => place.placeId !== createdPlace.placeId,
          ).map((place) => !offline.online && place.placeId === createdPlace.parentPlaceId
            ? { ...place, aggregateRevision: place.aggregateRevision + 1, updatedAt: new Date().toISOString() }
            : place)],
        } : current);
      }
      if (offline.online) {
        setReloadVersion((current) => current + 1);
        setPlaceReloadVersion((current) => current + 1);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create location");
    } finally {
      setSubmitting(false);
    }
  };

  const submitTransition = async () => {
    if (!transitionSiteRecord || !transitionMutationId) return;
    if (legacySiteOfflineReadOnly) {
      setError("Legacy site editing is read-only in a field-v2 offline workspace.");
      return;
    }
    let values: TransitionFields;
    try {
      values = await transitionForm.validateFields();
    } catch {
      return;
    }
    setSubmitting(true);
    setError(undefined);
    try {
      const mutation = {
        mutationId: transitionMutationId,
        expectedStateVersion: transitionSiteRecord.stateVersion,
        state: values.state,
        ...(values.state === "SCOUTED" && values.potential !== undefined
          ? { potential: values.potential }
          : {}),
        reason: values.reason,
        observedAt: new Date().toISOString(),
      };
      const result = offline.online
        ? await transitionSite(transitionSiteRecord.id, mutation)
        : undefined;
      if (!offline.online) {
        const assignment = offline.snapshot?.workspace.assignments.find(
          (candidate) => candidate.siteId === transitionSiteRecord.id,
        );
        if (!assignment) throw new Error("This location is not assigned for offline field work");
        await offline.queueOperations([{
          kind: "SITE_TRANSITION",
          operationId: transitionMutationId,
          siteId: transitionSiteRecord.id,
          sourceFeatureId: assignment.siteFeatureId,
          expectedStateVersion: transitionSiteRecord.stateVersion,
          state: mutation.state,
          ...(mutation.potential !== undefined ? { potential: mutation.potential } : {}),
          reason: mutation.reason,
          observedAt: mutation.observedAt,
        }]);
        setPage((current) => current ? {
          ...current,
          sites: current.sites.map((site) => site.id === transitionSiteRecord.id ? {
            ...site,
            state: mutation.state,
            ...(mutation.potential !== undefined ? { potential: mutation.potential } : {}),
            ...(
              mutation.potential === undefined && "potential" in site
                ? { potential: undefined }
                : {}
            ),
            stateVersion: site.stateVersion + 1,
            aggregateRevision: site.aggregateRevision + 1,
            acceptsNewBoulderMedia: mutation.state !== "BUSTED",
            updatedAt: mutation.observedAt,
          } : site),
        } : current);
      }
      setTransitionSiteRecord(undefined);
      setTransitionMutationId(undefined);
      transitionForm.resetFields();
      setSelectedSiteId(result?.site.id ?? transitionSiteRecord.id);
      if (offline.online) setReloadVersion((current) => current + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not transition location");
    } finally {
      setSubmitting(false);
    }
  };

  const openTransition = (site: RockdevSiteRecord) => {
    setTransitionSiteRecord(site);
    setTransitionMutationId(crypto.randomUUID());
    const nextState = states.find((candidate) => candidate !== site.state) ?? "BUSTED";
    transitionForm.setFieldsValue({ state: nextState, reason: "" });
  };

  const openCreate = (kind: RockdevPlaceKind = "REGION", parent?: RockdevPlaceV2) => {
    setCreateMutationId(crypto.randomUUID());
    setCreateParentContextId(parent?.placeId);
    setParentCandidates(undefined);
    setParentCandidatesError(undefined);
    const parentCoordinate = parent
      ? parent.kind === "BOULDER" ? parent.location?.coordinates : parent.labelPoint.coordinates
      : undefined;
    const coordinate = draftMarker ?? parentCoordinate;
    createForm.resetFields();
    createForm.setFieldsValue({
      kind,
      ...(parent ? { parentPlaceId: parent.placeId } : {}),
      ...(coordinate ? {
        longitude: Number(coordinate[0].toFixed(6)),
        latitude: Number(coordinate[1].toFixed(6)),
      } : {}),
    });
    setView("MAP");
    setCreateOpen(true);
  };

  const openRenamePlace = (place: RockdevPlaceV2) => {
    setRenamePlaceRecord(place);
    setRenameMutationId(crypto.randomUUID());
    setRenameName(place.name);
    setRenameError(undefined);
  };

  const assignedMerginPlace = (placeId: string) => {
    const workspace = offline.snapshot?.workspace;
    return workspace?.schemaVersion === 4 || workspace?.schemaVersion === 5
      ? workspace.placeAssignments.find((candidate) => candidate.placeId === placeId)
      : undefined;
  };

  const canRenamePlace = (place: RockdevPlaceV2) => {
    if (place.management.renameMode === "NONE") return false;
    if (place.management.renameMode === "DIRECT") {
      return offline.online || (
        offline.snapshot?.workspace.schemaVersion === 5 &&
        assignedMerginPlace(place.placeId) !== undefined
      );
    }
    return offline.unlocked && assignedMerginPlace(place.placeId) !== undefined;
  };

  const submitPlaceRename = async () => {
    const place = renamePlaceRecord;
    const mutationId = renameMutationId;
    const name = renameName.trim();
    if (!place || !mutationId || !name || name === place.name) return;
    setPlaceCorrectionBusy(true);
    setRenameError(undefined);
    try {
      let renamed: RockdevPlaceV2;
      if (place.management.renameMode === "MERGIN_SYNC" || !offline.online) {
        const assignment = assignedMerginPlace(place.placeId);
        if (!offline.unlocked || !assignment) {
          throw new Error("Unlock an offline workspace containing this Mergin assignment before renaming");
        }
        if (offline.snapshot?.workspace.schemaVersion === 5) {
          await offline.queueOperations([{
            kind: "PLACE_RENAME",
            operationId: mutationId,
            target: {
              referenceKind: "ASSIGNED_PLACE",
              placeId: place.placeId,
              sourceFeatureId: assignment.sourceFeatureId,
              expectedAggregateRevision: place.aggregateRevision,
              expectedGeometryRevision: place.geometryRevision,
            },
            expectedName: place.name,
            name,
            observedAt: new Date().toISOString(),
          }]);
        } else {
          await offline.queueOperations([{
            kind: "PLACE_RENAME",
            operationId: mutationId,
            target: {
              referenceKind: "ASSIGNED_PLACE",
              placeId: place.placeId,
              sourceFeatureId: assignment.sourceFeatureId,
              expectedAggregateRevision: place.aggregateRevision,
              expectedName: place.name,
            },
            name,
            observedAt: new Date().toISOString(),
          }]);
        }
        renamed = { ...place, name, aggregateRevision: place.aggregateRevision + 1,
          updatedAt: new Date().toISOString() };
        if (offline.online) await offline.sync();
      } else if (offline.online) {
        renamed = (await renamePlace(place.placeId, {
          mutationId,
          expectedAggregateRevision: place.aggregateRevision,
          name,
        })).place;
      } else {
        throw new Error("Direct places can be renamed only while online");
      }
      setPlaceFeed((current) => current ? {
        ...current,
        places: current.places.map((candidate) =>
          candidate.placeId === renamed.placeId ? renamed : candidate),
      } : current);
      setRenamePlaceRecord(undefined);
      setRenameMutationId(undefined);
      setRenameName("");
      if (offline.online && place.management.renameMode === "DIRECT") {
        setPlaceReloadVersion((current) => current + 1);
      }
    } catch (caught) {
      // Deliberately retain the modal, name, and mutation ID so conflicts can be
      // reviewed or the exact idempotent request retried.
      setRenameError(caught instanceof Error ? caught.message : "Could not rename place");
    } finally { setPlaceCorrectionBusy(false); }
  };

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
      setPlaceReloadVersion((current) => current + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not delete place");
      setDeletePlaceRecord(undefined);
      setDeleteMutationId(undefined);
    } finally { setPlaceCorrectionBusy(false); }
  };

  const selectedCreateParent = parentCandidates?.candidates.find((candidate) =>
    candidate.placeId === createParentPlaceId);

  return (
    <>
      <Card size="small" className="rockdev-command-bar">
        <div className="rockdev-command-context">
          <Typography.Text strong>Development locations</Typography.Text>
          <Typography.Text type="secondary">Choose one basemap · overlays remain independent</Typography.Text>
        </div>
        <Input
          allowClear
          prefix={<Search size={17} />}
          aria-label="Search development locations"
          placeholder="Search locations"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setOffset(0);
          }}
        />
        <Select<RockdevSiteState>
          allowClear
          aria-label="Filter by development state"
          placeholder="All states"
          value={state ?? null}
          options={stateOptions}
          onChange={(value) => {
            setState(value);
            setOffset(0);
          }}
        />
        <Segmented<WorkspaceView>
          aria-label="Choose map or list view"
          value={view}
          onChange={setView}
          options={[
            { value: "MAP", label: "Map", icon: <MapIcon size={15} /> },
            { value: "HIERARCHY", label: "Hierarchy", icon: <ListTree size={15} /> },
          ]}
        />
        <Button
          aria-label="Refresh locations"
          icon={<RefreshCw size={16} />}
          loading={loading}
          onClick={() => setReloadVersion((current) => current + 1)}
        />
        <Space wrap size="small" className="rockdev-command-actions">
          {merginUrl ? (
            <Button
              size="small"
              icon={<ExternalLink size={16} />}
              href="/api/v1/rockdev/mergin-browser-session"
              target="_blank"
              rel="noopener noreferrer"
            >
              Open Mergin field project
            </Button>
          ) : (
            <Popover content={merginError ?? "The Mergin project URL is not configured for this build."}>
              <Button size="small" icon={<Info size={16} />} disabled>Mergin unavailable</Button>
            </Popover>
          )}
          {page?.capabilities.canCreate ? (
            <Button
              size="small"
              type="primary"
              icon={<MapPinPlus size={17} />}
              onClick={() => openCreate()}
            >
              Propose
            </Button>
          ) : null}
        </Space>
      </Card>

      {error ? <Alert className="rockdev-alert" type="error" showIcon message="Rockdev request failed" description={error} /> : null}
      {mapCatalogError && view === "MAP" ? (
        <Alert className="rockdev-alert" type="warning" showIcon message="Map catalog is unavailable" description={mapCatalogError} />
      ) : null}
      {placeFeedError && view === "MAP" ? (
        <Alert className="rockdev-alert" type="warning" showIcon
          message="Place hierarchy feed is unavailable" description={placeFeedError} />
      ) : null}
      <div className="rockdev-map-workspace">
        <section className="rockdev-results" aria-label="Development locations">
          {loading && !page ? <Skeleton active /> : null}
          {!loading && page?.sites.length === 0 ? <Empty description="No development locations match these filters." /> : null}
          {page && view === "MAP" ? (
            <>
              <div className="rockdev-map-frame">
                <SiteMap
                  sites={page.sites}
                  {...(placeFeed ? { hierarchyPlaces: placeFeed.places } : {})}
                  detectorCandidates={detectorCandidates}
                  showDetectorCandidates={detectorEnabled}
                  {...(selectedDetectorCandidate
                    ? { selectedDetectorCandidateId: selectedDetectorCandidate.candidateId }
                    : {})}
                  {...(selectedMapItemId ? { selectedSiteId: selectedMapItemId } : {})}
                  {...(mapCatalog ? { mapCatalog } : {})}
                  {...(baseSourceId ? { baseSourceId } : {})}
                  overlaySourceIds={overlaySourceIds}
                  {...(mountedPortableImagery && mountedPortableImagery.sourceId === baseSourceId
                    ? { imageryArchiveRevision: mountedPortableImagery.sha256 }
                    : {})}
                  {...(mountedPortableGeology
                    ? { geologyArchiveRevision: mountedPortableGeology.sha256 }
                    : {})}
                  terrainEnabled={terrainEnabled}
                  terrainTool={terrainTool}
                  coordinatePicking={createOpen}
                  online={offline.online}
                  markerPlacementEnabled={canvasTool === "PLACE_MARKER"}
                  packSelectionEnabled={canvasTool === "PACK_SELECT"}
                  {...(draftMarker ? { draftMarker } : {})}
                  {...(portablePackBounds ? { packBounds: portablePackBounds } : {})}
                  {...(navigationOverlay ? { navigation: navigationOverlay } : {})}
                  onSelect={selectMapPlace}
                  onDetectorCandidateSelect={(candidateId) => {
                    const candidate = detectorCandidates.find((item) => item.candidateId === candidateId);
                    if (!candidate) return;
                    setSelectedSiteId(undefined);
                    setSelectedPlaceId(undefined);
                    setSelectedDetectorCandidate(candidate);
                    setDetailsOpen(false);
                    setDetectorDetailsOpen(true);
                  }}
                  onCoordinatePick={(longitude, latitude) => {
                    createForm.setFieldsValue({
                      longitude: Number(longitude.toFixed(6)),
                      latitude: Number(latitude.toFixed(6)),
                    });
                  }}
                  onDraftMarkerChange={updateDraftMarker}
                  onPackBoundsChange={updatePortablePackBounds}
                  onTrailSegment={setTrailFacts}
                  onTerrainMeasurement={setTerrainMeasurement}
                  onViewportChange={updateViewport}
                />
                {mapAttributions.length > 0 ? (
                  <div className="map-edge-attribution"><MapAttribution attributions={mapAttributions} /></div>
                ) : null}
                <MapLegend />
              </div>
              {terrainMeasurement ? (
                <Alert
                  className="terrain-measurement"
                  type="info"
                  showIcon
                  message={terrainMeasurementText(terrainMeasurement)}
                />
              ) : null}
            </>
          ) : null}
          {page && view === "HIERARCHY" ? (
            <RockdevHierarchyView
              sites={page.sites}
              {...(placeFeed ? { places: placeFeed.places } : {})}
              {...(selectedMapItemId ? { selectedSiteId: selectedMapItemId } : {})}
              onSelectSite={selectMapPlace}
            />
          ) : null}
          {page && page.total > 0 ? (
            <Pagination
              className="rockdev-pagination"
              current={Math.floor(offset / limit) + 1}
              pageSize={limit}
              total={page.total}
              showSizeChanger={false}
              showTotal={(total, range) => `${range[0]}–${range[1]} of ${total}`}
              onChange={(nextPage) => setOffset((nextPage - 1) * limit)}
            />
          ) : null}
        </section>

        <aside className="rockdev-tool-rail" aria-label="Map and location tools">
          {view === "MAP" && mapCatalog ? (
            <section className="rockdev-tool-section" aria-labelledby="map-tools-title">
              <Typography.Title id="map-tools-title" level={5}>Map tools</Typography.Title>
              <MapLayerControl
                catalog={mapCatalog}
                {...(baseSourceId ? { baseSourceId } : {})}
                overlaySourceIds={overlaySourceIds}
                terrainEnabled={terrainEnabled}
                terrainTool={terrainTool}
                detectorAvailable={detectorStatus?.bootstrapRunId !== undefined}
                detectorEnabled={detectorEnabled}
                onBaseSourceChange={setBaseSourceId}
                onOverlaySourceIdsChange={setOverlaySourceIds}
                onTerrainEnabledChange={setTerrainEnabled}
                onDetectorEnabledChange={setDetectorEnabled}
                onTerrainToolChange={(tool) => {
                  setTerrainTool(tool);
                  setCanvasTool(tool === "NONE" ? "BROWSE" : tool);
                  if (tool === "NONE") setTerrainMeasurement(undefined);
                }}
              />
              <Space wrap size="small" className="map-tool-buttons">
                <Button
                  size="small"
                  icon={<Crosshair size={15} />}
                  type={canvasTool === "PLACE_MARKER" ? "primary" : "default"}
                  onClick={() => {
                    setTerrainTool("NONE");
                    setCanvasTool(canvasTool === "PLACE_MARKER" ? "BROWSE" : "PLACE_MARKER");
                  }}
                >Place marker</Button>
                {canvasTool === "NAVIGATING" ? (
                  <Button size="small" danger icon={<Square size={14} />}
                    onClick={() => stopNavigation("Navigation stopped.")}>Stop navigation</Button>
                ) : null}
                <Tag color={routingReady ? "green" : "default"}>
                  {routingReady ? "Trail routing ready" : "Routing unavailable"}
                </Tag>
              </Space>
              {draftMarker ? (
                <div className="draft-marker-sheet">
                  <Typography.Text strong>Draft marker</Typography.Text>
                  <Typography.Text type="secondary">
                    {draftMarker[1].toFixed(6)}, {draftMarker[0].toFixed(6)}
                  </Typography.Text>
                  {nearbyDraftSite ? (
                    <Alert type="warning" showIcon
                      message={`Existing location within ${Math.round(nearbyDraftSite.distance)} m`}
                      description="Open it instead of creating a duplicate." />
                  ) : null}
                  <Space wrap size="small">
                    <Button size="small" type="primary" icon={<Navigation size={15} />}
                      disabled={!routingReady} onClick={() => beginNavigation(draftMarker)}>
                      Navigate
                    </Button>
                    <Button size="small" onClick={() => {
                      setNavigationStart(draftMarker);
                      setNavigationStatus("Manual navigation start set from the draft marker.");
                    }}>Set start</Button>
                    {nearbyDraftSite ? (
                      <Button size="small" onClick={() => selectSite(nearbyDraftSite.site.id)}>Open nearby</Button>
                    ) : page?.capabilities.canCreate ? (
                      <Button size="small" icon={<MapPinPlus size={15} />}
                        onClick={() => openCreate()}>Add place</Button>
                    ) : null}
                    <Button size="small" onClick={() => setCanvasTool("PLACE_MARKER")}>Move</Button>
                    <Button size="small" danger onClick={() => {
                      setDraftMarker(undefined);
                      setCanvasTool("BROWSE");
                    }}>Remove</Button>
                  </Space>
                </div>
              ) : null}
              {navigationStart && canvasTool !== "NAVIGATING" ? (
                <Typography.Text type="secondary">
                  Start · {navigationStart[1].toFixed(6)}, {navigationStart[0].toFixed(6)}
                </Typography.Text>
              ) : null}
              {navigationStatus && (draftMarker || navigationStart || canvasTool === "NAVIGATING") ? (
                <Alert type="info" showIcon message={navigationStatus} />
              ) : null}
              {trailFacts ? (
                <Alert
                  type="info"
                  closable
                  onClose={() => setTrailFacts(undefined)}
                  message={trailFacts.name ?? trailFacts.ref ?? "Mapped trail segment"}
                  description={[
                    trailFacts.trailClass?.toLocaleLowerCase().replaceAll("_", " "),
                    trailFacts.surface,
                    trailFacts.accessClass ? `access: ${trailFacts.accessClass.toLocaleLowerCase()}` : undefined,
                    "Mapped trail segment—not a route recommendation. Unknown access does not imply permission.",
                  ].filter(Boolean).join(" · ")}
                />
              ) : null}
            </section>
          ) : null}

          {selectedSite ? (
            <section className="rockdev-tool-section selected-site-summary" aria-label="Selected location summary">
              <div className="selected-site-summary-heading">
                <Typography.Text strong>{selectedSite.name}</Typography.Text>
                <StateTag site={selectedSite} />
              </div>
              <Typography.Text type="secondary">
                {selectedSite.location.coordinates[1].toFixed(6)}, {selectedSite.location.coordinates[0].toFixed(6)}
              </Typography.Text>
              <Space wrap size="small">
                <Button size="small" type="primary" onClick={() => setDetailsOpen(true)}>Open details</Button>
                <Button size="small" icon={<Navigation size={14} />} disabled={!routingReady}
                  onClick={() => beginNavigation(selectedSite.location.coordinates)}>Navigate</Button>
              </Space>
            </section>
          ) : null}

          {selectedPlace ? (
            <section className="rockdev-tool-section selected-site-summary" aria-label="Selected place summary">
              <div className="selected-site-summary-heading">
                <Typography.Text strong>{selectedPlace.name}</Typography.Text>
                <Tag>{selectedPlace.kind[0]} · {selectedPlace.lifecycle.toLowerCase().replaceAll("_", " ")}</Tag>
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
            <section className="rockdev-tool-section selected-site-summary" aria-label="Selected LiDAR candidate summary">
              <div className="selected-site-summary-heading">
                <Typography.Text strong>LiDAR candidate</Typography.Text>
                <Tag color="blue">{(selectedDetectorCandidate.ensembleScore * 100).toFixed(1)}%</Tag>
              </div>
              <Typography.Text type="secondary">
                {selectedDetectorCandidate.candidateKind.toLowerCase().replaceAll("_", " ")} · {selectedDetectorCandidate.status.toLowerCase().replaceAll("_", " ")}
              </Typography.Text>
              <Typography.Text type="secondary">
                {selectedDetectorCandidate.location.coordinates[1].toFixed(6)}, {selectedDetectorCandidate.location.coordinates[0].toFixed(6)}
              </Typography.Text>
              <Space wrap size="small">
                <Button size="small" type="primary" onClick={() => setDetectorDetailsOpen(true)}>Open field review</Button>
                <Button size="small" icon={<Navigation size={14} />} disabled={!routingReady}
                  onClick={() => beginNavigation(selectedDetectorCandidate.location.coordinates)}>Navigate</Button>
              </Space>
            </section>
          ) : null}

          {createOpen ? (
            <section className="rockdev-tool-section create-location-card" aria-labelledby="create-location-title">
              <Typography.Title id="create-location-title" level={5}>
                Add {createKind?.toLocaleLowerCase() ?? "place"}
              </Typography.Title>
              <Typography.Paragraph type="secondary">
                Click the map or enter coordinates. Containers receive a provisional 5 m footprint;
                Boulder coordinates update their ancestor footprints automatically.
              </Typography.Paragraph>
              <Form<CreateFields> form={createForm} layout="vertical" onFinish={() => void submitCreate()}>
                <div className="create-location-grid">
                  <Form.Item name="kind" label="Place kind" rules={[{ required: true }]}>
                    <Select options={(["REGION", "AREA", "SECTOR", "BOULDER"] as const).map((kind) => ({
                      value: kind,
                      label: kind[0] + kind.slice(1).toLocaleLowerCase(),
                    }))} />
                  </Form.Item>
                  <Form.Item name="name" label="Location name" rules={[{ required: true, max: 240, whitespace: true }]}>
                    <Input autoFocus placeholder="Working location name" />
                  </Form.Item>
                  <Form.Item name="longitude" label="Longitude" rules={[{ required: true, type: "number", min: -180, max: 180 }]}>
                    <InputNumber className="coordinate-input" precision={6} />
                  </Form.Item>
                  <Form.Item name="latitude" label="Latitude" rules={[{ required: true, type: "number", min: -90, max: 90 }]}>
                    <InputNumber className="coordinate-input" precision={6} />
                  </Form.Item>
                </div>
                {createKind !== "REGION" ? (
                  <Form.Item name="parentPlaceId" label="Parent place" rules={[{ required: true }]}>
                    <Select
                      showSearch
                      loading={parentCandidatesLoading}
                      optionFilterProp="label"
                      placeholder="Choose an active parent"
                      options={parentCandidates?.candidates.map((candidate) => ({
                        value: candidate.placeId,
                        label: `${candidate.breadcrumbs.map((part) => part.name).join(" › ")} · ${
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
                {selectedCreateParent?.containmentStatus === "OUTSIDE" ? (
                  <Alert
                    type="warning"
                    showIcon
                    message="Point is outside the selected parent footprint"
                    description="Creation remains allowed. Confirm that the active parent and coordinates are intentional."
                  />
                ) : null}
                {parentCandidatesError ? (
                  <Alert type="error" showIcon message="A valid parent is required"
                    description={parentCandidatesError} />
                ) : null}
                <Space wrap size="small">
                  <Button size="small" type="primary" htmlType="submit" loading={submitting}
                    disabled={createKind !== "REGION" &&
                      (parentCandidatesLoading || selectedCreateParent === undefined)}>
                    Create
                  </Button>
                  <Button size="small" onClick={() => {
                    setCreateOpen(false);
                    setCreateMutationId(undefined);
                    setCreateParentContextId(undefined);
                    setParentCandidates(undefined);
                    setParentCandidatesError(undefined);
                    createForm.resetFields();
                  }}>Cancel</Button>
                </Space>
              </Form>
            </section>
          ) : null}

          {view === "MAP" ? (
            <Collapse
              size="small"
              className="rockdev-advanced-tools"
              items={[
                {
                  key: "offline",
                  label: "Offline workspace",
                  children: (
                    <RockdevOfflinePanel
                      {...(mapCatalog ? { mapCatalog } : {})}
                      activeSourceIds={activeMapSources.map((source) => source.sourceId)}
                      {...(viewport ? { viewport } : {})}
                      {...(portablePackBounds ? { portablePackBounds } : {})}
                      onSelectPortablePackBounds={() => {
                        setTerrainTool("NONE");
                        setCanvasTool("PACK_SELECT");
                      }}
                      onPortablePackMounted={(pack) => {
                        if ("schemaVersion" in pack) {
                          setMountedPortableImagery(pack.imagery);
                          setMountedPortableGeology(pack.geology);
                        } else {
                          setMountedPortableImagery(pack);
                          setMountedPortableGeology(undefined);
                        }
                      }}
                    />
                  ),
                },
                ...(offline.online ? [{
                  key: "terrain-review",
                  label: detectorStatus
                    ? `Terrain review · ${detectorStatus.state.toLowerCase().replaceAll("_", " ")}`
                    : "Terrain review",
                  children: (
                    <Space direction="vertical" className="site-detail-stack" size="small">
                      <DetectorReviewPanel
                        embedded
                        online={offline.online}
                        {...(detectorStatus ? { status: detectorStatus } : {})}
                        onReviewed={() => {
                          setDetectorReloadVersion((current) => current + 1);
                        }}
                      />
                      <Typography.Text strong>Candidate map filters</Typography.Text>
                      <Select<RockdevDetectorMapCandidateKind>
                        allowClear
                        aria-label="Filter detector candidate kind"
                        placeholder="All terrain kinds"
                        value={detectorKind ?? null}
                        options={(["BOULDER_CLUSTER", "CLIFF_OUTCROP", "TALUS", "CLIFF_TOE"] as const).map((value) => ({
                          value,
                          label: value.toLowerCase().replaceAll("_", " "),
                        }))}
                        onChange={setDetectorKind}
                      />
                      <Select<RockdevDetectorCandidateStatus>
                        allowClear
                        aria-label="Filter detector candidate status"
                        placeholder="All candidate states"
                        value={detectorCandidateStatus ?? null}
                        options={(["UNREVIEWED", "CONFIRMED", "NEGATIVE", "MODEL_PREDICTED", "CLIFF_CONTEXT", "TALUS_CONTEXT"] as const).map((value) => ({
                          value,
                          label: value.toLowerCase().replaceAll("_", " "),
                        }))}
                        onChange={setDetectorCandidateStatus}
                      />
                      <label className="detector-field-label">
                        <Typography.Text>Minimum confidence</Typography.Text>
                        <InputNumber
                          aria-label="Minimum detector confidence"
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
                          ? `${detectorCandidates.length.toLocaleString()} candidates in this viewport.`
                          : "Enable LiDAR boulder candidates in Map tools to load the clustered layer."}
                      </Typography.Text>
                      {detectorError ? <Alert type="warning" showIcon message={detectorError} /> : null}
                    </Space>
                  ),
                }] : []),
              ]}
            />
          ) : null}
        </aside>
      </div>

      <Drawer
        className="rockdev-details-drawer"
        title={selectedPlace?.name ?? selectedSite?.name ?? "Location details"}
        width={720}
        open={detailsOpen && (selectedPlace !== undefined || selectedSite !== undefined)}
        onClose={() => setDetailsOpen(false)}
      >
        {selectedPlace ? (
          <Space direction="vertical" size="middle" className="site-detail-stack">
            <Space wrap>
              <Tag color={lifecyclePresentation[selectedPlace.lifecycle].color}>
                {lifecyclePresentation[selectedPlace.lifecycle].label}
              </Tag>
              <Tag>{selectedPlace.kind}</Tag>
              <Tag>{selectedPlace.source === "DIRECT" ? "Web entry" :
                selectedPlace.source === "MERGIN" ? "Mergin synchronized" : "Detector created"}</Tag>
            </Space>
            <Typography.Text type="secondary">
              Aggregate revision {selectedPlace.aggregateRevision} · geometry revision {selectedPlace.geometryRevision}
            </Typography.Text>
            {selectedPlace.kind === "BOULDER" && selectedPlace.notes ? (
              <Typography.Paragraph>{selectedPlace.notes}</Typography.Paragraph>
            ) : null}
            {selectedPlace.kind === "BOULDER" && !selectedPlace.location ? (
              <Alert type="info" showIcon message="This Boulder has not been positioned yet. It can still receive protected photos." />
            ) : null}
            {contextualChildKinds(selectedPlace.kind).length > 0 ? (
              <Space wrap>
                {contextualChildKinds(selectedPlace.kind).map((childKind) => (
                  <Button key={childKind} type="primary" ghost icon={<MapPinPlus size={15} />}
                    onClick={() => {
                      setDetailsOpen(false);
                      openCreate(childKind, selectedPlace);
                    }}>
                    Add {childKind[0] + childKind.slice(1).toLocaleLowerCase()}
                  </Button>
                ))}
                {selectedPlace.kind === "REGION" ? (
                  <RockdevOfflineHierarchyBatch
                    region={selectedPlace}
                    onQueued={() => setDetailsOpen(false)}
                  />
                ) : null}
              </Space>
            ) : null}
            {selectedPlace.kind === "REGION" || selectedPlace.kind === "AREA" ? (
              <Alert
                type="info"
                showIcon
                message={selectedPlace.kind === "REGION"
                  ? "Create an Area, then a Sector, before adding Boulder photos."
                  : "Create a Sector before adding Boulders and protected photos."}
              />
            ) : null}
            <Space wrap>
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
                  .map((blocker) => blocker.toLowerCase().replaceAll("_", " ")).join(" · ")} />
            ) : null}
            <Typography.Text type="secondary">
              Deletion is permanent and available only for empty direct places. Mergin-owned,
              assigned, promoted, and media-bearing records remain immutable evidence.
            </Typography.Text>
            <RockdevFieldProjectionPanel placeId={selectedPlace.placeId} online={offline.online} />
            {selectedPlace.kind === "SECTOR" || selectedPlace.kind === "BOULDER" ? (
              <RockdevMediaPanel
                placeId={selectedPlace.placeId}
                {...(drawpileClientOrigin ? { drawpileClientOrigin } : {})}
                {...(drawpileConfigurationError ? { drawpileConfigurationError } : {})}
              />
            ) : null}
          </Space>
        ) : null}
        {selectedSite ? (
          <Space direction="vertical" size="middle" className="site-detail-stack">
            <Space wrap><StateTag site={selectedSite} /><Tag>{selectedSite.source === "DIRECT" ? "Web entry" : "Mergin intake"}</Tag></Space>
            <Typography.Text>
              {selectedSite.location.coordinates[1].toFixed(6)}, {selectedSite.location.coordinates[0].toFixed(6)}
            </Typography.Text>
            <Button type="primary" icon={<Navigation size={15} />}
              disabled={!routingReady}
              onClick={() => beginNavigation(selectedSite.location.coordinates)}>
              Navigate here
            </Button>
            {detectionProvenance?.siteId === selectedSite.id ? (
              <Alert
                type="info"
                showIcon
                message={`Terrain detector · ${(detectionProvenance.confidence * 100).toFixed(1)}% confidence`}
                description={`${detectionProvenance.candidateKind.toLowerCase().replaceAll("_", " ")} · ${detectionProvenance.reasonCodes.join(", ")} · model ${detectionProvenance.modelVersion}`}
              />
            ) : null}
            {!selectedSite.acceptsNewBoulderMedia ? (
              <Alert type="warning" showIcon message="Busted locations cannot accept new boulders, photos, or topo work." />
            ) : null}
            {legacySiteOfflineReadOnly ? (
              <Alert type="info" showIcon
                message="Legacy location is read-only in this offline workspace"
                description="Reconnect to edit it, or use the retained field-v1 project. New field-v2 work uses Region → Area → Sector → Boulder." />
            ) : null}
            {page?.capabilities.canTransition ? (
              <Button type="primary" ghost icon={<Replace size={16} />}
                disabled={legacySiteOfflineReadOnly}
                onClick={() => openTransition(selectedSite)}>
                Change state
              </Button>
            ) : null}
            <RockdevMediaPanel
              siteId={selectedSite.id}
              {...(drawpileClientOrigin ? { drawpileClientOrigin } : {})}
              {...(drawpileConfigurationError ? { drawpileConfigurationError } : {})}
            />
            {page?.capabilities.canCurate ? (
              <RockdevPromotionPanel
                siteId={selectedSite.id}
                {...(catalogReviewUrlTemplate ? { catalogReviewUrlTemplate } : {})}
                {...(catalogReviewConfigurationError
                  ? { catalogReviewConfigurationError }
                  : {})}
              />
            ) : null}
          </Space>
        ) : null}
      </Drawer>

      <Drawer
        className="rockdev-details-drawer"
        title="LiDAR terrain candidate"
        width={720}
        open={detectorDetailsOpen && selectedDetectorCandidate !== undefined}
        onClose={() => setDetectorDetailsOpen(false)}
      >
        {selectedDetectorCandidate ? (
          <DetectorReviewPanel
            online={offline.online}
            candidate={selectedDetectorCandidate}
            {...(detectorStatus ? { status: detectorStatus } : {})}
            onInspect={() => {
              setView("MAP");
              setDetectorDetailsOpen(false);
            }}
            onNavigate={(coordinate) => beginNavigation(coordinate)}
            onReviewed={() => {
              setDetectorDetailsOpen(false);
              setSelectedDetectorCandidate(undefined);
              setDetectorReloadVersion((current) => current + 1);
              setReloadVersion((current) => current + 1);
            }}
          />
        ) : null}
      </Drawer>

      <Modal
        title={renamePlaceRecord ? `Rename ${renamePlaceRecord.kind.toLowerCase()}` : "Rename place"}
        open={renamePlaceRecord !== undefined}
        okText="Save name"
        confirmLoading={placeCorrectionBusy}
        okButtonProps={{ disabled: !renameName.trim() || renameName.trim() === renamePlaceRecord?.name }}
        onOk={() => void submitPlaceRename()}
        onCancel={() => {
          setRenamePlaceRecord(undefined);
          setRenameMutationId(undefined);
          setRenameName("");
          setRenameError(undefined);
        }}
        destroyOnHidden
      >
        <Space direction="vertical" className="site-detail-stack">
          <Typography.Text type="secondary">
            {renamePlaceRecord?.kind === "BOULDER"
              ? "Use the name climbers use for this individual Boulder."
              : "Use a geographic container name; do not use an individual Boulder name."}
          </Typography.Text>
          {renamePlaceRecord?.management.renameMode === "MERGIN_SYNC" ? (
            <Alert type="info" showIcon message="This name is synchronized through Mergin"
              description="The assigned sync-v2 change is queued locally and published through the protected Mergin workflow when a connection is available." />
          ) : null}
          <Input autoFocus maxLength={240} value={renameName}
            {...(renameError ? { status: "error" as const } : {})}
            onChange={(event) => { setRenameName(event.target.value); setRenameError(undefined); }}
            onPressEnter={() => void submitPlaceRename()} />
          {renameError ? <Alert type="error" showIcon message="Rename was not applied"
            description={renameError} /> : null}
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
        title={transitionSiteRecord ? `Change state · ${transitionSiteRecord.name}` : "Change location state"}
        open={transitionSiteRecord !== undefined}
        okText="Apply transition"
        confirmLoading={submitting}
        onOk={() => void submitTransition()}
        onCancel={() => {
          setTransitionSiteRecord(undefined);
          setTransitionMutationId(undefined);
          transitionForm.resetFields();
        }}
        destroyOnHidden
      >
        <Form<TransitionFields> form={transitionForm} layout="vertical">
          <Form.Item name="state" label="New state" rules={[{ required: true }]}>
            <Select options={stateOptions.filter((option) => option.value !== transitionSiteRecord?.state)} />
          </Form.Item>
          {transitionState === "SCOUTED" ? (
            <Form.Item name="potential" label="Potential" rules={[{ required: true, type: "number", min: 1, max: 3 }]}>
              <Select options={[1, 2, 3].map((value) => ({ value, label: `${value} / 3` }))} />
            </Form.Item>
          ) : null}
          <Form.Item name="reason" label="Reason" rules={[{ required: true, max: 2000, whitespace: true }]}>
            <Input.TextArea rows={4} placeholder="Why is this state changing?" />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
