import { Alert, Button, Card, Form, Input, Modal, Progress, Select, Space, Switch, Tag, Typography } from "antd";
import { Cloud, CloudOff, Download, LockKeyhole, RefreshCw, Scan, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  RockdevMapCatalog,
  RockdevMapSourceV2,
  RockdevMapSourceV3,
  RockdevPortableMapPack,
  RockdevPortableMapPackV2,
} from "@topomare/rockdev-contracts";
import {
  saveMapCatalogRegion,
  verifyAndMountPortableImagery,
  verifyAndMountPortableMapPackV2,
  type MountedPortableImagery,
  type MountedPortableMapPackV2,
} from "./offline-pmtiles.js";
import { RockdevOfflineQueue } from "./RockdevOfflineQueue.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";
import {
  createPortableMapPack,
  createPortableMapPackV2,
  loadPortableMapPack,
  loadPortableMapPackV2,
  portableMapPackDownloadUrl,
  portableMapPackV2DownloadUrl,
} from "./map-pack-api.js";
import type { MapSelectionBounds } from "./PlaceMap.js";

export interface RockdevMapViewport {
  west: number;
  south: number;
  east: number;
  north: number;
  zoom: number;
}

export function RockdevOfflinePanel({
  mapCatalog,
  activeSourceIds,
  viewport,
  portablePackBounds,
  onSelectPortablePackBounds,
  onPortablePackMounted,
}: {
  mapCatalog?: RockdevMapCatalog;
  activeSourceIds: string[];
  viewport?: RockdevMapViewport;
  portablePackBounds?: MapSelectionBounds;
  onSelectPortablePackBounds: () => void;
  onPortablePackMounted: (pack: MountedPortableImagery | MountedPortableMapPackV2) => void;
}) {
  const offline = useRockdevOffline();
  const [modal, setModal] = useState<"SETUP" | "UNLOCK">();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [mapProgress, setMapProgress] = useState<number>();
  const [portableMaximumZoom, setPortableMaximumZoom] = useState(19);
  const [portablePack, setPortablePack] = useState<RockdevPortableMapPack>();
  const [portablePackV2, setPortablePackV2] = useState<RockdevPortableMapPackV2>();
  const [portableVerificationPhase, setPortableVerificationPhase] = useState<string>();
  const [portableVerificationProgress, setPortableVerificationProgress] = useState<number>();
  const [mountedPortable, setMountedPortable] = useState<MountedPortableImagery | MountedPortableMapPackV2>();
  const fileInput = useRef<HTMLInputElement>(null);
  const [form] = Form.useForm<{ pin: string; confirmation?: string }>();
  const imagery = mapCatalog && mapCatalog.schemaVersion !== 1
    ? mapCatalog.sources.find((source): source is Extract<
      RockdevMapSourceV2 | RockdevMapSourceV3,
      { kind: "COMPOSITE_IMAGERY" }
    > => source.role === "IMAGERY_BASEMAP" && source.kind === "COMPOSITE_IMAGERY")
    : undefined;
  const geology = mapCatalog?.schemaVersion === 3
    ? mapCatalog.sources.find((source) => source.kind === "GEOLOGY_RASTER_PMTILES" &&
      source.role === "GEOLOGY_OVERLAY")
    : undefined;

  useEffect(() => {
    if (!portablePack || !["QUEUED", "BUILDING"].includes(portablePack.state)) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void loadPortableMapPack(portablePack.packId, controller.signal)
        .then(setPortablePack)
        .catch((caught) => {
          if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Map pack status failed");
        });
    }, 2_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [portablePack?.packId, portablePack?.state]);

  useEffect(() => {
    if (!portablePackV2 || !["QUEUED", "BUILDING"].includes(portablePackV2.state)) return;
    const controller = new AbortController();
    const timer = window.setInterval(() => {
      void loadPortableMapPackV2(portablePackV2.packId, controller.signal)
        .then(setPortablePackV2)
        .catch((caught) => {
          if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Map bundle status failed");
        });
    }, 2_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [portablePackV2?.packId, portablePackV2?.state]);

  const submit = async () => {
    const values = await form.validateFields();
    if (modal === "SETUP" && values.pin !== values.confirmation) {
      setError("PIN confirmation does not match");
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      if (modal === "SETUP") await offline.setup(values.pin);
      else await offline.unlock(values.pin);
      setModal(undefined);
      form.resetFields();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Offline workspace operation failed");
    } finally {
      setBusy(false);
    }
  };

  const saveMap = async () => {
    if (!mapCatalog || !viewport) return;
    setError(undefined);
    setMapProgress(0);
    try {
      const maximumZoom = Math.min(19, Math.max(8, Math.ceil(viewport.zoom) + 2));
      const result = await saveMapCatalogRegion({
        catalog: mapCatalog,
        sourceIds: activeSourceIds,
        bounds: viewport,
        maximumZoom,
        onProgress: (completed, total) => setMapProgress(Math.round(completed / total * 100)),
      });
      setMapProgress(undefined);
      setError(undefined);
      Modal.success({
        title: "Visible map saved",
        content: `${result.tiles} tiles from ${result.sources} active source${result.sources === 1 ? "" : "s"} are available offline through zoom ${maximumZoom}.`,
      });
    } catch (caught) {
      setMapProgress(undefined);
      setError(caught instanceof Error ? caught.message : "Could not save map region");
    }
  };

  const requestPortablePack = async () => {
    if (!imagery || !portablePackBounds) return;
    setBusy(true);
    setError(undefined);
    try {
      setPortablePack(await createPortableMapPack({
        requestId: crypto.randomUUID(),
        imagerySourceId: imagery.sourceId,
        bounds: portablePackBounds,
        maximumZoom: portableMaximumZoom,
      }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Portable imagery pack request failed");
    } finally { setBusy(false); }
  };

  const requestPortableBundle = async () => {
    if (!imagery || !geology || mapCatalog?.schemaVersion !== 3) return;
    setBusy(true);
    setError(undefined);
    try {
      setPortablePackV2(await createPortableMapPackV2({
        requestId: crypto.randomUUID(),
        catalogVersion: mapCatalog.catalogVersion,
        imagerySourceId: imagery.sourceId,
        geologySourceId: geology.sourceId,
      }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Portable map bundle request failed");
    } finally { setBusy(false); }
  };

  const mountPortablePack = async (file: File) => {
    if (!imagery) return;
    setBusy(true);
    setError(undefined);
    setPortableVerificationProgress(0);
    try {
      const mounted = file.name.endsWith(".rockdev-map-pack") && mapCatalog?.schemaVersion === 3
        ? await verifyAndMountPortableMapPackV2(file, mapCatalog, (phase, completed, total) => {
          setPortableVerificationPhase(phase === "OUTER" ? "Verifying bundle"
            : phase === "IMAGERY" ? "Verifying imagery" : "Verifying geology");
          setPortableVerificationProgress(Math.round(completed / total * 100));
        })
        : await verifyAndMountPortableImagery(
          file,
          imagery,
          (completed, total) => {
            setPortableVerificationPhase("Verifying imagery");
            setPortableVerificationProgress(Math.round(completed / total * 100));
          },
        );
      setMountedPortable(mounted);
      onPortablePackMounted(mounted);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Portable file verification failed");
    } finally {
      setBusy(false);
      setPortableVerificationPhase(undefined);
      setPortableVerificationProgress(undefined);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  return (
    <Card size="small" className="offline-panel">
      <Space direction="vertical" className="site-detail-stack">
        <Space wrap>
          {offline.online ? <Tag icon={<Cloud size={13} />} color="green">Online</Tag>
            : <Tag icon={<CloudOff size={13} />} color="orange">Offline</Tag>}
          <Tag>{offline.pendingCount} queued</Tag>
          {offline.unlocked ? <Tag color="blue">Encrypted workspace unlocked</Tag> : null}
        </Space>
        {offline.checkingSupport ? (
          <Alert type="info" showIcon message="Checking protected offline storage…" />
        ) : !offline.supported ? (
          <Alert type="warning" showIcon message="This browser cannot provide protected offline storage." />
        ) : !offline.configured ? (
          <Button icon={<LockKeyhole size={16} />} onClick={() => setModal("SETUP")}>
            Enable offline access
          </Button>
        ) : !offline.unlocked ? (
          <Button icon={<LockKeyhole size={16} />} onClick={() => setModal("UNLOCK")}>
            Unlock offline workspace
          </Button>
        ) : (
          <>
            <Space wrap>
              <Button icon={<RefreshCw size={16} />} loading={offline.syncing}
                disabled={!offline.online} onClick={() => void offline.sync()}>
                Sync through Mergin
              </Button>
              <Button icon={<Download size={16} />}
                disabled={!mapCatalog || activeSourceIds.length === 0 || !viewport || !offline.online}
                onClick={() => void saveMap()}>
                Save visible map offline
              </Button>
              <Button disabled={!offline.online} onClick={() => void offline.cacheWorkspace().catch((error: unknown) =>
                setError(error instanceof Error ? error.message : "Could not refresh saved places"))}>Refresh saved places</Button>
              <RockdevOfflineQueue />
              <Button onClick={offline.lock}>Lock</Button>
            </Space>
            <Space>
              <Switch onChange={(checked) => void offline.setMobileDataAllowed(checked)} />
              <Typography.Text>Allow large media sync on mobile data</Typography.Text>
            </Space>
            {offline.persistence === "BEST_EFFORT" ? (
              <Alert type="warning" showIcon
                message="Browser storage is best-effort"
                description="Keep RockDev installed or regularly active and synchronize queued work promptly; the browser may evict local data under storage pressure." />
            ) : null}
            {imagery ? (
              <Card size="small" title={mapCatalog?.schemaVersion === 3
                ? "Portable Arrábida imagery + geology" : "Portable Ortofotos 2025"}>
                <Space direction="vertical" className="site-detail-stack">
                  {mapCatalog?.schemaVersion === 3 && geology ? (
                    <>
                      <Typography.Text type="secondary">
                        Build one immutable three-entry bundle containing its canonical manifest,
                        reviewed Arrábida imagery, and the non-commercial LNEG 38-B geology overlay.
                        Import verifies the outer digest, both source digests, exact USTAR layout,
                        and PMTiles headers before either map source is mounted.
                      </Typography.Text>
                      <Alert type="warning" showIcon message="LNEG geology is restricted to non-commercial use." />
                      <Space wrap>
                        <Button type="primary" loading={busy} disabled={!offline.online}
                          onClick={() => void requestPortableBundle()}>
                          Build verified bundle
                        </Button>
                        {portablePackV2 ? (
                          <>
                            <Tag color={portablePackV2.state === "READY" ? "green"
                              : portablePackV2.state === "FAILED" ? "red" : "blue"}>
                              {portablePackV2.state}
                            </Tag>
                            {portablePackV2.state === "READY" ? (
                              <Button icon={<Download size={15} />}
                                href={portableMapPackV2DownloadUrl(portablePackV2.packId)}>
                                Download bundle
                              </Button>
                            ) : null}
                          </>
                        ) : null}
                      </Space>
                    </>
                  ) : (
                    <>
                      <Typography.Text type="secondary">
                        Draw a regional rectangle. Rockdev extracts a verified portable file from its
                        reviewed original-derived 25 cm Arrábida master. Normal connected and offline-
                        capable viewing use the same range-served hosted PMTiles archive.
                      </Typography.Text>
                      <Space wrap>
                    <Button icon={<Scan size={15} />} onClick={() => {
                      if (viewport) setPortableMaximumZoom(Math.min(19, Math.ceil(viewport.zoom) + 2));
                      onSelectPortablePackBounds();
                    }}>
                      {portablePackBounds ? "Redraw rectangle" : "Draw rectangle"}
                    </Button>
                    <Select
                      aria-label="Portable imagery maximum zoom"
                      value={portableMaximumZoom}
                      options={[14, 15, 16, 17, 18, 19].map((zoom) => ({ value: zoom, label: `Through zoom ${zoom}` }))}
                      onChange={setPortableMaximumZoom}
                    />
                    <Button type="primary" loading={busy} disabled={!portablePackBounds || !offline.online}
                      onClick={() => void requestPortablePack()}>
                      Build portable file
                    </Button>
                      </Space>
                  {portablePackBounds ? (
                    <Typography.Text type="secondary">
                      {portablePackBounds.west.toFixed(5)}, {portablePackBounds.south.toFixed(5)} → {portablePackBounds.east.toFixed(5)}, {portablePackBounds.north.toFixed(5)}
                    </Typography.Text>
                  ) : null}
                  {portablePack ? (
                    <Space wrap>
                      <Tag color={portablePack.state === "READY" ? "green"
                        : portablePack.state === "FAILED" ? "red" : "blue"}>{portablePack.state}</Tag>
                      {portablePack.state === "READY" ? (
                        <Button icon={<Download size={15} />}
                          href={portableMapPackDownloadUrl(portablePack.packId)}>
                          Download verified PMTiles
                        </Button>
                      ) : null}
                    </Space>
                  ) : null}
                    </>
                  )}
                  <input
                    ref={fileInput}
                    type="file"
                    accept=".pmtiles,.rockdev-map-pack,application/vnd.pmtiles,application/vnd.topomare.rockdev-map-pack"
                    hidden
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      if (file) void mountPortablePack(file);
                    }}
                  />
                  <Space wrap>
                    <Button icon={<Upload size={15} />} loading={busy}
                      onClick={() => fileInput.current?.click()}>
                      Mount portable file
                    </Button>
                    {mountedPortable ? (
                      <Tag color="green">Verified · {"schemaVersion" in mountedPortable
                        ? mountedPortable.outerSha256.slice(0, 12)
                        : mountedPortable.sha256.slice(0, 12)}…</Tag>
                    ) : null}
                  </Space>
                  {portableVerificationProgress !== undefined ? (
                    <Space direction="vertical" className="site-detail-stack" size={2}>
                      {portableVerificationPhase ? <Typography.Text type="secondary">{portableVerificationPhase}</Typography.Text> : null}
                      <Progress percent={portableVerificationProgress} size="small" />
                    </Space>
                  ) : null}
                </Space>
              </Card>
            ) : null}
          </>
        )}
        {mapProgress !== undefined ? <Progress percent={mapProgress} size="small" /> : null}
        {offline.status ? <Typography.Text type="secondary">{offline.status}</Typography.Text> : null}
        {error ? <Alert type="error" showIcon message={error} /> : null}
      </Space>
      <Modal title={modal === "SETUP" ? "Enable RockDev offline access" : "Unlock offline workspace"}
        open={modal !== undefined} confirmLoading={busy} onOk={() => void submit()}
        onCancel={() => { setModal(undefined); setError(undefined); form.resetFields(); }}
        okText={modal === "SETUP" ? "Encrypt workspace" : "Unlock"} destroyOnHidden>
        <Alert type="info" showIcon message="The PIN encrypts field records and protected media stored on this device." />
        {error ? <Alert className="rockdev-alert" type="error" showIcon message={error} /> : null}
        <Form form={form} layout="vertical" className="line-form">
          <Form.Item name="pin" label="6–12 digit PIN" rules={[{ required: true, pattern: /^[0-9]{6,12}$/u }]}>
            <Input.Password inputMode="numeric" autoComplete="new-password" />
          </Form.Item>
          {modal === "SETUP" ? (
            <Form.Item name="confirmation" label="Confirm PIN" rules={[{ required: true }]}>
              <Input.Password inputMode="numeric" autoComplete="new-password" />
            </Form.Item>
          ) : null}
        </Form>
      </Modal>
    </Card>
  );
}
