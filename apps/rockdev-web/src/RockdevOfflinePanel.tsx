import { Alert, Button, Card, Form, Input, Modal, Progress, Space, Switch, Tag, Typography } from "antd";
import { Cloud, CloudOff, Download, LockKeyhole, RefreshCw } from "lucide-react";
import { useState } from "react";
import type { RockdevMapCatalogV1 } from "@topomare/rockdev-contracts";
import { saveMapCatalogRegion } from "./offline-pmtiles.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";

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
}: {
  mapCatalog?: RockdevMapCatalogV1;
  activeSourceIds: string[];
  viewport?: RockdevMapViewport;
}) {
  const offline = useRockdevOffline();
  const [modal, setModal] = useState<"SETUP" | "UNLOCK">();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [mapProgress, setMapProgress] = useState<number>();
  const [form] = Form.useForm<{ pin: string; confirmation?: string }>();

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
