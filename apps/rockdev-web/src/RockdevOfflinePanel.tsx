import { NationalMapPackPanel } from "./NationalMapPackPanel.js";
import { Alert, Button, Card, Form, Input, Modal, Progress, Space, Switch, Tag, Typography } from "antd";
import { Cloud, CloudOff, Download, LockKeyhole, RefreshCw, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  RockdevCurrentMapCatalog,
  RockdevMapSourceV3,
  RockdevPortableMapPackV2,
  RockdevPortableMapPackCreateV2Request,
} from "@topomare/rockdev-contracts";
import {
  saveMapCatalogRegion,
  verifyAndMountPortableMapPackV2,
  type MountedPortableMapPackV2,
  type MountedNationalMapPack,
} from "./offline-pmtiles.js";
import { RockdevOfflineQueue } from "./RockdevOfflineQueue.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";
import {
  createPortableMapPackV2,
  loadPortableMapPackV2,
  portableMapPackV2DownloadUrl,
} from "./map-pack-api.js";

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
  onPortablePackMounted,
}: {
  mapCatalog?: RockdevCurrentMapCatalog;
  activeSourceIds: string[];
  viewport?: RockdevMapViewport;
  onPortablePackMounted: (pack: MountedPortableMapPackV2 | MountedNationalMapPack) => void;
}) {
  const offline = useRockdevOffline();
  const [modal, setModal] = useState<"SETUP" | "UNLOCK">();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [mapProgress, setMapProgress] = useState<number>();
  const [portablePackV2, setPortablePackV2] = useState<RockdevPortableMapPackV2>();
  const [portableVerificationPhase, setPortableVerificationPhase] = useState<string>();
  const [portableVerificationProgress, setPortableVerificationProgress] = useState<number>();
  const [mountedPortable, setMountedPortable] = useState<MountedPortableMapPackV2>();
  const fileInput = useRef<HTMLInputElement>(null);
  const portableRequest = useRef<RockdevPortableMapPackCreateV2Request | undefined>(undefined);
  const [form] = Form.useForm<{ pin: string; confirmation?: string }>();
  const imagery = mapCatalog
    ? mapCatalog.sources.find((source): source is Extract<
      RockdevMapSourceV3,
      { kind: "COMPOSITE_IMAGERY" }
    > => source.role === "IMAGERY_BASEMAP" && source.kind === "COMPOSITE_IMAGERY")
    : undefined;
  const geology = mapCatalog?.schemaVersion === 3
    ? mapCatalog.sources.find((source) => source.kind === "GEOLOGY_RASTER_PMTILES" &&
      source.role === "GEOLOGY_OVERLAY")
    : undefined;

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

  const requestPortableBundle = async () => {
    if (!imagery || mapCatalog?.schemaVersion !== 3) return;
    setBusy(true);
    setError(undefined);
    try {
      const previous = portableRequest.current;
      if (!previous || previous.catalogVersion !== mapCatalog.catalogVersion ||
          previous.imagerySourceId !== imagery.sourceId || previous.geologySourceId !== geology?.sourceId) {
        portableRequest.current = { requestId: crypto.randomUUID(), catalogVersion: mapCatalog.catalogVersion,
          imagerySourceId: imagery.sourceId, ...(geology ? { geologySourceId: geology.sourceId } : {}) };
      }
      setPortablePackV2(await createPortableMapPackV2(portableRequest.current!));
      portableRequest.current = undefined;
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
      if (!mapCatalog) throw new Error("Load the current map catalog before importing a bundle");
      const mounted = await verifyAndMountPortableMapPackV2(file, mapCatalog, (phase, completed, total) => {
        setPortableVerificationPhase(phase === "OUTER" ? "Verifying bundle"
          : phase === "IMAGERY" ? "Verifying imagery" : "Verifying geology");
        setPortableVerificationProgress(Math.round(completed / total * 100));
      });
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
        {mapCatalog?.schemaVersion === 4 ? <NationalMapPackPanel catalog={mapCatalog} sourceIds={activeSourceIds}
          viewport={viewport} online={offline.online} onMounted={onPortablePackMounted}/> : null}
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
              {mapCatalog?.schemaVersion !== 4 ? <Button icon={<Download size={16} />}
                disabled={!mapCatalog || activeSourceIds.length === 0 || !viewport || !offline.online}
                onClick={() => void saveMap()}>
                Save visible map offline
              </Button> : null}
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
            {imagery && mapCatalog?.schemaVersion === 3 ? (
              <Card size="small" title={geology ? "Portable Arrábida imagery + geology" : "Portable Arrábida imagery"}>
                <Space direction="vertical" className="site-detail-stack">
                  <Typography.Text type="secondary">
                    Download reviewed Arrábida imagery{geology ? " and LNEG 38-B geology" : ""} for use offline.
                    Rockdev verifies each map layer before displaying it.
                  </Typography.Text>
                  {geology ? <Alert type="warning" showIcon message="LNEG geology is restricted to non-commercial use." /> : null}
                  <Space wrap>
                    <Button type="primary" loading={busy} disabled={!offline.online || portablePackV2?.state === "QUEUED" || portablePackV2?.state === "BUILDING"}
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
                  <input
                    ref={fileInput}
                    type="file"
                    accept=".rockdev-map-pack,application/vnd.topomare.rockdev-map-pack"
                    hidden
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      if (file) void mountPortablePack(file);
                    }}
                  />
                  <Space wrap>
                    <Button icon={<Upload size={15} />} loading={busy}
                      onClick={() => fileInput.current?.click()}>
                      Mount verified bundle
                    </Button>
                    {mountedPortable ? (
                      <Tag color="green">Verified map bundle</Tag>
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
