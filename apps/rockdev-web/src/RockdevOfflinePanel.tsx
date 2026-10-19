import {WorkflowHeading,WorkflowSection} from './WorkflowSurface.js';
import { NationalMapPackPanel } from "./NationalMapPackPanel.js";
import { Alert, Button, Card, Form, Input, Modal, Space, Switch, Tag, Typography } from "antd";
import { Cloud, CloudOff, LockKeyhole, RefreshCw } from "lucide-react";
import { useState } from "react";
import type { MapLayerDescriptor, RockdevCurrentMapCatalog } from "@topomare/rockdev-contracts";
import type { MountedNationalMapPack } from "./offline-pmtiles.js";
import { RockdevOfflineQueue } from "./RockdevOfflineQueue.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";
import {useLanguage} from "./language.js";

export interface RockdevMapViewport {
  west: number;
  south: number;
  east: number;
  north: number;
  zoom: number;
}

export function RockdevOfflinePanel({
  mapCatalog,
  activeSourceIds,layerIds,layers,mapRevision,sourceSha256,basemap='PLAIN',
  viewport,
  onPortablePackMounted,
}: {
  mapCatalog?: RockdevCurrentMapCatalog;
  activeSourceIds: string[];layerIds:string[];layers:MapLayerDescriptor[];
  mapRevision?:string|undefined;sourceSha256?:string|undefined;
  basemap?:'TOPOGRAPHIC'|'PLAIN';
  viewport?: RockdevMapViewport;
  onPortablePackMounted: (pack: MountedNationalMapPack) => void;
}) {
  const offline = useRockdevOffline();
  const {t,tm}=useLanguage();
  const [modal, setModal] = useState<"SETUP" | "UNLOCK">();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [form] = Form.useForm<{ pin: string; confirmation?: string }>();
  const submit = async () => {
    const values = await form.validateFields();
    if (modal === "SETUP" && values.pin !== values.confirmation) {
      setError(t("PIN confirmation does not match"));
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
      setError(caught instanceof Error ? caught.message : t("Offline workspace operation failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card size="small" className="offline-panel">
      <WorkflowHeading title={t("Your field workspace")} description={t("Prepare downloads, protect this device and reconcile saved work.")}/>
      <WorkflowSection title={t("Saved work and sync")} description={t("A local draft, a server save and publication are separate steps.")}>
        <div className="workflow-summary" role="status">
          {offline.online ? <Tag icon={<Cloud size={13}/>} color="green">{t("Online")}</Tag>:<Tag icon={<CloudOff size={13}/>} color="orange">{t("Offline")}</Tag>}
          <Tag>{offline.pendingCount} {t("queued")}</Tag>
          {offline.unlocked ? <Tag color="blue">{t("Encrypted workspace unlocked")}</Tag>:null}
        </div>
        {offline.unlocked?<Space wrap style={{marginTop:12}}>
          <Button type="primary" icon={<RefreshCw size={16}/>} loading={offline.syncing} disabled={!offline.online} onClick={()=>void offline.sync()}>{t("Sync Rockdev drafts")}</Button>
          <RockdevOfflineQueue/>
          <Button disabled={!offline.online} onClick={()=>void offline.cacheWorkspace().catch((error:unknown)=>setError(error instanceof Error?error.message:t("Could not refresh saved places")))}>{t("Refresh saved places")}</Button>
        </Space>:null}
        {offline.status?<Typography.Paragraph type="secondary" role="status">{tm(offline.status)}</Typography.Paragraph>:null}
        {error?<Alert type="error" showIcon message={tm(error)}/>:null}
      </WorkflowSection>
      <WorkflowSection title={t("Device protection")}>
        {offline.checkingSupport?<Alert type="info" showIcon message={t("Checking protected offline storage…")}/>:
          !offline.supported?<Alert type="warning" showIcon message={t("This browser cannot provide protected offline storage.")}/>:
          !offline.configured?<Button icon={<LockKeyhole size={16}/>} onClick={()=>setModal("SETUP")}>{t("Enable offline access")}</Button>:
          !offline.unlocked?<Button icon={<LockKeyhole size={16}/>} onClick={()=>setModal("UNLOCK")}>{t("Unlock offline workspace")}</Button>:<Space direction="vertical" className="site-detail-stack">
            <Button onClick={offline.lock}>{t("Lock")}</Button>
            <Space><Switch aria-label={t("Allow large media sync on mobile data")} checked={offline.mobileDataAllowed===true} loading={offline.unlocked&&offline.mobileDataAllowed===undefined} onChange={checked=>void offline.setMobileDataAllowed(checked)}/><Typography.Text>{t("Allow large media sync on mobile data")}</Typography.Text></Space>
            {offline.persistence==="BEST_EFFORT"?<Alert type="warning" showIcon message={t("Browser storage is best-effort")} description={t("Keep RockDev installed or regularly active and synchronize queued work promptly; the browser may evict local data under storage pressure.")}/>:null}
          </Space>}
      </WorkflowSection>
      <WorkflowSection title={t("Downloaded maps")} description={t("Check coverage and storage before going into the field.")}>
        {(mapCatalog?.schemaVersion===4||mapCatalog?.schemaVersion===5||mapCatalog?.schemaVersion===6)?<NationalMapPackPanel key={offline.actorId} catalog={mapCatalog} sourceIds={activeSourceIds} layerIds={layerIds} layers={layers} mapRevision={mapRevision} sourceSha256={sourceSha256} basemap={basemap}
          viewport={viewport} online={offline.online} actorId={offline.actorId} onMounted={onPortablePackMounted}
          {...(offline.unlocked?{onSavePhotos:offline.cacheAreaPhotos,onSaveWorkspace:offline.cacheWorkspace}:{})}/>:null}
      </WorkflowSection>
      <Modal title={t(modal === "SETUP" ? "Enable RockDev offline access" : "Unlock offline workspace")}
        open={modal !== undefined} confirmLoading={busy} onOk={() => void submit()}
        onCancel={() => { setModal(undefined); setError(undefined); form.resetFields(); }}
        okText={t(modal === "SETUP" ? "Encrypt workspace" : "Unlock")} destroyOnHidden>
        <Alert type="info" showIcon message={t("The PIN encrypts field records and protected media stored on this device.")} />
        {error ? <Alert className="rockdev-alert" type="error" showIcon message={tm(error)} /> : null}
        <Form form={form} layout="vertical" className="line-form">
          <Form.Item name="pin" label={t("6–12 digit PIN")} rules={[{ required: true, pattern: /^[0-9]{6,12}$/u }]}>
            <Input.Password inputMode="numeric" autoComplete="new-password" />
          </Form.Item>
          {modal === "SETUP" ? (
            <Form.Item name="confirmation" label={t("Confirm PIN")} rules={[{ required: true }]}>
              <Input.Password inputMode="numeric" autoComplete="new-password" />
            </Form.Item>
          ) : null}
        </Form>
      </Modal>
    </Card>
  );
}
