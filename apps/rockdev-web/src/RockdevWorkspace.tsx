import type {
  RockdevMapCatalogV1,
  RockdevDetectionProvenanceV1,
  RockdevSiteRecord,
  RockdevSiteState,
} from "@topomare/rockdev-contracts";
import {
  Alert,
  Button,
  Card,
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
  Info,
  ListTree,
  Map as MapIcon,
  MapPinPlus,
  RefreshCw,
  Replace,
  Search,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { MapAttribution } from "./MapAttribution.js";
import { MapLayerControl, type TerrainTool } from "./MapLayerControl.js";
import {
  loadMapCatalog,
  mapSourceCoversPoint,
  selectDefaultBaseSource,
} from "./map-catalog-api.js";
import { createSite, loadDetectionProvenance, loadSites, transitionSite } from "./site-api.js";
import { SiteMap, type TerrainMeasurement } from "./SiteMap.js";
import { RockdevMediaPanel } from "./RockdevMediaPanel.js";
import { RockdevHierarchyView } from "./RockdevHierarchyView.js";
import { RockdevPromotionPanel } from "./RockdevPromotionPanel.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";
import { RockdevOfflinePanel, type RockdevMapViewport } from "./RockdevOfflinePanel.js";

const states: RockdevSiteState[] = [
  "POTENTIAL_UNVISITED",
  "SCOUTED",
  "BUSTED",
  "DEVELOPMENT_STARTED",
  "DEVELOPMENT_ADVANCED",
];

const statePresentation: Record<RockdevSiteState, { label: string; color: string }> = {
  POTENTIAL_UNVISITED: { label: "Potential · unvisited", color: "blue" },
  SCOUTED: { label: "Scouted potential", color: "purple" },
  BUSTED: { label: "Busted", color: "default" },
  DEVELOPMENT_STARTED: { label: "Development begun", color: "orange" },
  DEVELOPMENT_ADVANCED: { label: "Development advanced", color: "green" },
};

type WorkspaceView = "MAP" | "HIERARCHY";

interface CreateFields {
  name: string;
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
  if (measurement.kind === "ELEVATION") {
    const location = `${measurement.coordinate[1].toFixed(6)}, ${measurement.coordinate[0].toFixed(6)}`;
    return measurement.elevationMetres === undefined
      ? `LiDAR elevation is not cached at ${location}.`
      : `LiDAR elevation · ${measurement.elevationMetres.toFixed(1)} m (Cascais height datum) · ${location}`;
  }
  const measured = measurement.samples.flatMap((sample) =>
    sample.elevationMetres === undefined ? [] : [sample.elevationMetres]);
  const distance = measurement.samples.at(-1)?.distanceMetres ?? 0;
  return measured.length === 0
    ? `LiDAR profile · ${distance.toFixed(0)} m · elevation tiles are not cached along this line.`
    : `LiDAR profile · ${distance.toFixed(0)} m · ${Math.min(...measured).toFixed(1)}–${Math.max(...measured).toFixed(1)} m.`;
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [reloadVersion, setReloadVersion] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [createMutationId, setCreateMutationId] = useState<string>();
  const [transitionSiteRecord, setTransitionSiteRecord] = useState<RockdevSiteRecord>();
  const [transitionMutationId, setTransitionMutationId] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [createForm] = Form.useForm<CreateFields>();
  const [transitionForm] = Form.useForm<TransitionFields>();
  const [viewport, setViewport] = useState<RockdevMapViewport>();
  const [mapCatalog, setMapCatalog] = useState<RockdevMapCatalogV1>();
  const [mapCatalogError, setMapCatalogError] = useState<string>();
  const [baseSourceId, setBaseSourceId] = useState<string>();
  const [overlaySourceIds, setOverlaySourceIds] = useState<string[]>([]);
  const [terrainEnabled, setTerrainEnabled] = useState(false);
  const [terrainTool, setTerrainTool] = useState<TerrainTool>("NONE");
  const [terrainMeasurement, setTerrainMeasurement] = useState<TerrainMeasurement>();
  const [detectionProvenance, setDetectionProvenance] = useState<RockdevDetectionProvenanceV1>();
  const offline = useRockdevOffline();
  const transitionState = Form.useWatch("state", transitionForm);
  const limit = 100;

  useEffect(() => {
    if (!offline.online && offline.snapshot?.workspace.schemaVersion === 2) {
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
        if (offline.snapshot?.workspace.schemaVersion === 2) {
          setMapCatalog(offline.snapshot.workspace.mapCatalog);
          setMapCatalogError("Network unavailable; using the encrypted offline map catalog.");
        } else {
          setMapCatalogError(caught instanceof Error ? caught.message : "Could not load map catalog");
        }
      });
    return () => controller.abort();
  }, [offline.online, offline.snapshot?.workspace.schemaVersion === 2
    ? offline.snapshot.workspace.mapCatalog.catalogVersion : undefined]);

  useEffect(() => {
    if (!mapCatalog) return;
    const current = mapCatalog.sources.find((source) => source.sourceId === baseSourceId);
    const center: [number, number] | undefined = viewport
      ? [(viewport.west + viewport.east) / 2, (viewport.south + viewport.north) / 2]
      : undefined;
    if (
      !current ||
      (!offline.online && current.role !== "VECTOR_BASEMAP") ||
      (current.role === "SATELLITE_BASEMAP" && center && !mapSourceCoversPoint(current, center))
    ) {
      setBaseSourceId(selectDefaultBaseSource(mapCatalog, offline.online, center)?.sourceId);
    }
  }, [baseSourceId, mapCatalog, offline.online, viewport]);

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

  const selectedSite = page?.sites.find((site) => site.id === selectedSiteId);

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
    const identities = new Set([baseSourceId, ...overlaySourceIds].filter(Boolean));
    if (terrainEnabled || terrainTool !== "NONE") {
      const dem = mapCatalog.sources.find((source) => source.role === "LIDAR_DEM");
      if (dem) identities.add(dem.sourceId);
    }
    return mapCatalog.sources.filter((source) => identities.has(source.sourceId));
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

  const submitCreate = async () => {
    if (!createMutationId) return;
    const values = await createForm.validateFields();
    setSubmitting(true);
    setError(undefined);
    try {
      const mutation = {
        mutationId: createMutationId,
        name: values.name,
        location: { type: "Point" as const, coordinates: [values.longitude, values.latitude] as [number, number] },
      };
      const result = offline.online ? await createSite(mutation) : undefined;
      if (!offline.online) {
        await offline.queueOperations([{
          kind: "SITE_CREATE",
          operationId: mutation.mutationId,
          featureId: mutation.mutationId,
          name: mutation.name,
          location: mutation.location,
          observedAt: new Date().toISOString(),
        }]);
        const now = new Date().toISOString();
        setPage((current) => current ? {
          ...current,
          sites: [{
            id: mutation.mutationId,
            name: mutation.name,
            location: mutation.location,
            state: "POTENTIAL_UNVISITED",
            stateVersion: 1,
            aggregateRevision: 1,
            source: "MERGIN",
            acceptsNewBoulderMedia: true,
            updatedAt: now,
          }, ...current.sites],
          total: current.total + 1,
        } : current);
      }
      setCreateOpen(false);
      setCreateMutationId(undefined);
      createForm.resetFields();
      setQuery("");
      setState(undefined);
      setOffset(0);
      setSelectedSiteId(result?.site.id ?? mutation.mutationId);
      if (offline.online) setReloadVersion((current) => current + 1);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create location");
    } finally {
      setSubmitting(false);
    }
  };

  const submitTransition = async () => {
    if (!transitionSiteRecord || !transitionMutationId) return;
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

  return (
    <>
      <div className="rockdev-heading">
        <div>
          <Typography.Title level={2}>Development locations</Typography.Title>
          <Typography.Paragraph type="secondary">
            The online Rockdev ledger is canonical. Mergin remains the offline field-sync satellite.
          </Typography.Paragraph>
        </div>
        <Space wrap>
          {merginUrl ? (
            <Button
              icon={<ExternalLink size={16} />}
              href="/api/v1/rockdev/mergin-browser-session"
              target="_blank"
              rel="noopener noreferrer"
            >
              Open Mergin field project
            </Button>
          ) : (
            <Popover content={merginError ?? "The Mergin project URL is not configured for this build."}>
              <Button icon={<Info size={16} />} disabled>Field project unavailable</Button>
            </Popover>
          )}
          {page?.capabilities.canCreate ? (
            <Button
              type="primary"
              icon={<MapPinPlus size={17} />}
              onClick={() => {
                setCreateMutationId(crypto.randomUUID());
                setCreateOpen(true);
              }}
            >
              Propose location
            </Button>
          ) : null}
        </Space>
      </div>

      <Card className="rockdev-toolbar">
        <Input
          allowClear
          prefix={<Search size={17} />}
          aria-label="Search development locations"
          placeholder="Search location names"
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
      </Card>

      <RockdevOfflinePanel
        {...(mapCatalog ? { mapCatalog } : {})}
        activeSourceIds={activeMapSources.map((source) => source.sourceId)}
        {...(viewport ? { viewport } : {})}
      />

      {error ? <Alert className="rockdev-alert" type="error" showIcon message="Rockdev request failed" description={error} /> : null}
      {mapCatalogError && view === "MAP" ? (
        <Alert className="rockdev-alert" type="warning" showIcon message="Map catalog is unavailable" description={mapCatalogError} />
      ) : null}
      {view === "MAP" && mapCatalog ? (
        <MapLayerControl
          catalog={mapCatalog}
          {...(baseSourceId ? { baseSourceId } : {})}
          overlaySourceIds={overlaySourceIds}
          terrainEnabled={terrainEnabled}
          terrainTool={terrainTool}
          onBaseSourceChange={setBaseSourceId}
          onOverlaySourceIdsChange={setOverlaySourceIds}
          onTerrainEnabledChange={setTerrainEnabled}
          onTerrainToolChange={(tool) => {
            setTerrainTool(tool);
            if (tool === "NONE") setTerrainMeasurement(undefined);
          }}
        />
      ) : null}
      {createOpen ? (
        <Card className="create-location-card" title="Propose an unvisited potential location">
          <Typography.Paragraph type="secondary">
            Click the map to choose coordinates or enter longitude and latitude. New proposals always begin as unvisited potential locations.
          </Typography.Paragraph>
          <Form<CreateFields> form={createForm} layout="vertical" onFinish={() => void submitCreate()}>
            <div className="create-location-grid">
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
            <Space>
              <Button type="primary" htmlType="submit" loading={submitting}>Create proposal</Button>
              <Button onClick={() => {
                setCreateOpen(false);
                setCreateMutationId(undefined);
                createForm.resetFields();
              }}>Cancel</Button>
            </Space>
          </Form>
        </Card>
      ) : null}

      <div className="rockdev-content-grid">
        <section className="rockdev-results" aria-label="Development locations">
          {loading && !page ? <Skeleton active /> : null}
          {!loading && page?.sites.length === 0 ? <Empty description="No development locations match these filters." /> : null}
          {page && view === "MAP" ? (
            <>
              <SiteMap
                sites={page.sites}
                {...(selectedSiteId ? { selectedSiteId } : {})}
                {...(mapCatalog ? { mapCatalog } : {})}
                {...(baseSourceId ? { baseSourceId } : {})}
                overlaySourceIds={overlaySourceIds}
                terrainEnabled={terrainEnabled}
                terrainTool={terrainTool}
                coordinatePicking={createOpen}
                onSelect={setSelectedSiteId}
                onCoordinatePick={(longitude, latitude) => {
                  createForm.setFieldsValue({
                    longitude: Number(longitude.toFixed(6)),
                    latitude: Number(latitude.toFixed(6)),
                  });
                }}
                onTerrainMeasurement={setTerrainMeasurement}
                onViewportChange={setViewport}
              />
              {terrainMeasurement ? (
                <Alert
                  className="terrain-measurement"
                  type="info"
                  showIcon
                  message={terrainMeasurementText(terrainMeasurement)}
                />
              ) : null}
              {mapAttributions.length > 0 ? <MapAttribution attributions={mapAttributions} /> : null}
            </>
          ) : null}
          {page && view === "HIERARCHY" ? (
            <RockdevHierarchyView
              sites={page.sites}
              {...(selectedSiteId ? { selectedSiteId } : {})}
              onSelectSite={setSelectedSiteId}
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

        <aside className="site-detail-panel" aria-label="Selected location details">
          {selectedSite ? (
            <Card title={selectedSite.name}>
              <Space direction="vertical" size="middle" className="site-detail-stack">
                <Space wrap><StateTag site={selectedSite} /><Tag>{selectedSite.source === "DIRECT" ? "Web entry" : "Mergin intake"}</Tag></Space>
                <Typography.Text>
                  {selectedSite.location.coordinates[1].toFixed(6)}, {selectedSite.location.coordinates[0].toFixed(6)}
                </Typography.Text>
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
                {page?.capabilities.canTransition ? (
                  <Button type="primary" ghost icon={<Replace size={16} />} onClick={() => openTransition(selectedSite)}>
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
            </Card>
          ) : (
            <Card><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Select a pin or list item for details." /></Card>
          )}
        </aside>
      </div>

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
