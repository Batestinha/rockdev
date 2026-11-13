import {WorkflowHeading,WorkflowSection} from './WorkflowSurface.js';
import { NationalMapPackPanel } from "./NationalMapPackPanel.js";
import { Alert, Button, Card, Form, Input, Modal, Space, Tag, Typography } from "antd";
import { Cloud, CloudOff, LockKeyhole, RefreshCw } from "lucide-react";
import { useState } from "react";
import type { MapLayerDescriptor, RockdevCurrentMapCatalog } from "@topomare/rockdev-contracts";
import type { MountedNationalMapPack } from "./offline-pmtiles.js";
import { RockdevOfflineQueueButton } from "./RockdevOfflineQueue.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";
import { offlineEntryNeedsAttention } from "./offline-attention.js";
import {useLanguage} from "./language.js";

export interface RockdevMapViewport {
  west: number;
  south: number;
  east: number;
  north: number;
  zoom: number;
  containerScreen?:{width:number;height:number;bearing?:number|undefined}|undefined;
}

export function RockdevOfflinePanel({
  mapCatalog,
  activeSourceIds,layerIds,layers,mapRevision,sourceSha256,basemap='PLAIN',
  viewport,
  onPortablePackMounted,onOpenQueue,
}: {
  mapCatalog?: RockdevCurrentMapCatalog;
  activeSourceIds: string[];layerIds:string[];layers:MapLayerDescriptor[];
  mapRevision?:string|undefined;sourceSha256?:string|undefined;
  basemap?:'TOPOGRAPHIC'|'PLAIN';
  viewport?: RockdevMapViewport;
  onPortablePackMounted: (pack: MountedNationalMapPack) => void;
  onOpenQueue: () => void;
}) {
  const offline = useRockdevOffline();
  const {t,tm}=useLanguage();
  const [modal, setModal] = useState<"SETUP" | "UNLOCK" | "REMOVE">();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [form] = Form.useForm<{ pin: string; confirmation?: string }>();
  const attention=offline.queue.filter(offlineEntryNeedsAttention).length;
  const submit = async () => {
    const values = await form.validateFields();
    if (modal === "SETUP" && values.pin !== values.confirmation) {
      setError(t("PIN confirmation does not match"));
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      if (modal === "SETUP") await offline.requirePin(values.pin);
      else if (modal === "REMOVE") await offline.removePin(values.pin);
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
      <WorkflowHeading description={t("Save areas for use without a connection and see whether your work has reached Rockdev.")}/>
      <WorkflowSection title={t("Areas")}>
        {(mapCatalog?.schemaVersion===4||mapCatalog?.schemaVersion===5||mapCatalog?.schemaVersion===6)?<NationalMapPackPanel key={offline.actorId} catalog={mapCatalog} sourceIds={activeSourceIds} layerIds={layerIds} layers={layers} mapRevision={mapRevision} sourceSha256={sourceSha256} basemap={basemap}
          viewport={viewport} online={offline.online} actorId={offline.actorId} onMounted={onPortablePackMounted}
          onRequestUnlock={()=>{if(offline.configured)setModal("UNLOCK");else void offline.setup().catch((caught:unknown)=>setError(caught instanceof Error?caught.message:t("Offline workspace operation failed")));}}
          {...(offline.unlocked?{onSavePhotos:offline.cacheAreaPhotos,onSaveWorkspace:offline.cacheWorkspace}:{})}/>:
          <Typography.Text type="secondary">{t("Offline areas are unavailable until the map catalogue loads.")}</Typography.Text>}
      </WorkflowSection>
      <WorkflowSection title={t("Your saved work")} description={t("Changes are saved on this device first, then wait to sync until Rockdev confirms them.")}>
        <div className="workflow-summary" role="status">
          {offline.online ? <Tag icon={<Cloud size={13}/>} color="green">{t("Online")}</Tag>:<Tag icon={<CloudOff size={13}/>} color="orange">{t("Offline")}</Tag>}
          <Tag color={offline.pendingCount?"orange":"green"}>{offline.pendingCount?t("{count} waiting to sync",{count:offline.pendingCount}):t("Everything saved in Rockdev")}</Tag>
          {attention?<Tag color="red">{t("{count} need attention",{count:attention})}</Tag>:null}
        </div>
        {offline.unlocked?<Space wrap style={{marginTop:12}}>
          <Button type="primary" icon={<RefreshCw size={16}/>} loading={offline.syncing} disabled={!offline.online||!offline.pendingCount} onClick={()=>void offline.sync()}>{t("Sync now")}</Button>
          <RockdevOfflineQueueButton onOpen={onOpenQueue}/>
        </Space>:null}
        {offline.status?<Typography.Paragraph type="secondary" role="status">{tm(offline.status)}</Typography.Paragraph>:null}
        {error?<Alert type="error" showIcon message={tm(error)}/>:null}
      </WorkflowSection>
      <WorkflowSection title={t("Device protection")} description={t(offline.keyMode==="PIN"?"A PIN protects drafts, saved places and media on this device.":"Drafts, saved places and media are encrypted by this browser and open by themselves. Anyone using this browser profile can open them, so add a PIN on shared devices.")}>
        {offline.checkingSupport?<Alert type="info" showIcon message={t("Checking protected offline storage…")}/>:
          !offline.supported?<Alert type="warning" showIcon message={t("This browser cannot provide protected offline storage.")}/>:
          !offline.configured?<Button loading={busy} onClick={()=>{setBusy(true);void offline.setup().catch((caught:unknown)=>setError(caught instanceof Error?caught.message:t("Offline workspace operation failed"))).finally(()=>setBusy(false));}}>{t("Prepare offline storage")}</Button>:
          !offline.unlocked?<Button icon={<LockKeyhole size={16}/>} onClick={()=>setModal("UNLOCK")}>{t("Unlock offline workspace")}</Button>:<Space direction="vertical" className="site-detail-stack">
            <Space wrap>{offline.keyMode==="PIN"?<><Button onClick={offline.lock}>{t("Lock")}</Button><Button onClick={()=>setModal("REMOVE")}>{t("Remove PIN")}</Button></>:<Button icon={<LockKeyhole size={16}/>} onClick={()=>setModal("SETUP")}>{t("Add a PIN")}</Button>}
              <Button disabled={!offline.online} onClick={()=>void offline.cacheWorkspace().catch((error:unknown)=>setError(error instanceof Error?error.message:t("Could not refresh saved places")))}>{t("Refresh saved places")}</Button></Space>
            <Typography.Text type="secondary">{t("Mobile data use is set in Preferences.")}</Typography.Text>
            {offline.persistence==="BEST_EFFORT"?<Alert type="warning" showIcon message={t("Browser storage is best-effort")} description={t("Keep RockDev installed or regularly active and synchronize queued work promptly; the browser may evict local data under storage pressure.")}/>:null}
          </Space>}
      </WorkflowSection>
      <Modal title={t(modal === "SETUP" ? "Add a PIN" : modal === "REMOVE" ? "Remove PIN" : "Unlock offline workspace")}
        open={modal !== undefined} confirmLoading={busy} onOk={() => void submit()}
        onCancel={() => { setModal(undefined); setError(undefined); form.resetFields(); }}
        okText={t(modal === "SETUP" ? "Add a PIN" : modal === "REMOVE" ? "Remove PIN" : "Unlock")} destroyOnHidden>
        <Alert type="info" showIcon message={t(modal === "UNLOCK" ? "Enter your PIN once. Unless you add a PIN again, you won't be asked for it after this." : "With a PIN, this device asks for it before opening saved work.")} />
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
