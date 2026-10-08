import {useLanguage} from './language.js';
import {
  RockdevDgtAcquisitionPolygonSchema,
  type RockdevDgtAcquisitionJob,
  type RockdevDgtCollectionKey,
  type RockdevDgtPreview,
} from "@topomare/rockdev-contracts";
import {
  Alert, Button, Card, Checkbox, Collapse, Descriptions, Form, Input, List,
  Modal, Space, Tag, Typography,
} from "antd";
import { Database, Download, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import {
  confirmDgtPreview, createDgtPreview, downloadDgtReceipt,
  loadDgtConfiguration,
  loadDgtHistory, loadDgtPreview,
  mutateDgtJob,
} from "./dgt-acquisition-api.js";

import {providerAccounts,PROVIDER_ACCOUNTS_CHANGED} from './provider-accounts-api.js';

const DEFAULT_POLYGON = JSON.stringify({
  type: "Polygon",
  coordinates: [[[-9.05, 38.42], [-8.87, 38.42], [-8.87, 38.57], [-9.05, 38.57], [-9.05, 38.42]]],
}, null, 2);

function bytes(value: number): string {
  return new Intl.NumberFormat(undefined, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 })
    .format(value / 1_048_576);
}

export function DgtAcquisitionPanel() {
  const {t,dateLocale,tm}=useLanguage();
  const [configuration, setConfiguration] = useState<Awaited<ReturnType<typeof loadDgtConfiguration>>>();
  const [credential, setCredential] = useState<{configured:boolean}>();
  const [jobs, setJobs] = useState<RockdevDgtAcquisitionJob[]>([]);
  const [preview, setPreview] = useState<RockdevDgtPreview>();
  const [previewOpen, setPreviewOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [unavailable, setUnavailable] = useState(false);
  const [previewForm] = Form.useForm<{ polygon: string; collections: RockdevDgtCollectionKey[] }>();

  const refresh = useCallback(async () => {
    const controller = new AbortController();
    try {
      const [nextConfiguration, nextCredential, history] = await Promise.all([
        loadDgtConfiguration(controller.signal),
        providerAccounts('dgt-cdd'),
        loadDgtHistory(controller.signal),
      ]);
      setConfiguration(nextConfiguration);
      setCredential({configured:nextCredential.accounts.some(a=>a.enabled)});
      setJobs(history.jobs);
      setUnavailable(false);
      setError(undefined);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "DGT administration is unavailable";
      if (/\((401|403)\)|permission|forbidden/iu.test(message)) setUnavailable(true);
      else setError(message);
    }
    return () => controller.abort();
  }, []);

  useEffect(() => {const reload=()=>void refresh();reload();window.addEventListener(PROVIDER_ACCOUNTS_CHANGED,reload);
    return()=>window.removeEventListener(PROVIDER_ACCOUNTS_CHANGED,reload);}, [refresh]);
  if (unavailable) return null;

  const policyKeyById = new Map(configuration?.policies.map((policy) =>
    [policy.policyId, policy.collectionKey] as const));
  const downloadableCollections = [...new Set((configuration?.collections ?? []).flatMap((collection) =>
    collection.reviewStatus === "DOWNLOADABLE" && collection.matchedPolicyId
      ? [policyKeyById.get(collection.matchedPolicyId)].filter((value): value is RockdevDgtCollectionKey => value !== undefined)
      : []))];
  const previewConfigured = (configuration?.mainlandBoundaries.length ?? 0) > 0 &&
    downloadableCollections.length > 0;

  const perform = async (work: () => Promise<void>) => {
    setBusy(true); setError(undefined);
    try { await work(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "DGT request failed"); }
    finally { setBusy(false); }
  };

  const submitPreview = () => perform(async () => {
    const values = await previewForm.validateFields();
    const geometry = RockdevDgtAcquisitionPolygonSchema.parse(JSON.parse(values.polygon));
    const accepted = await createDgtPreview({
      mutationId: crypto.randomUUID(), geometry, collections: values.collections,
    });
    setPreview(await loadDgtPreview(accepted.previewId));
    setPreviewOpen(false);
  });

  const control = (job: RockdevDgtAcquisitionJob, operation: "cancel" | "resume") =>
    perform(async () => {
      await mutateDgtJob(job.jobId, operation,
        operation === "cancel" ? "Cancelled by administrator" : "Resumed by administrator");
      setJobs((await loadDgtHistory()).jobs);
    });

  return (
    <>
    <Collapse className="dgt-acquisition" items={[{
      key: "dgt", label: <Space><Database size={16} />{t("Secure DGT acquisition")}</Space>, children: (
        <Space direction="vertical" className="site-detail-stack">
          {error ? <Alert type="error" showIcon message={t("DGT request failed")} description={tm(error)} /> : null}
          {!configuration?.enabled ? <Alert type="info" showIcon message={t("New DGT work is feature-flagged off")} /> : null}
          {configuration && !previewConfigured ? <Alert type="warning" showIcon
            message={t("Reviewed DGT configuration is incomplete")}
            description={t("Install a digest-bound mainland boundary and a policy matching the latest provider index before creating a preview.")} /> : null}
          {configuration?.policies.length ? <Card size="small" title={t("Reviewed acquisition policies")}>
            <List size="small" dataSource={configuration.policies} renderItem={policy=><List.Item>
              <Space direction="vertical" size={2}>
                <Space><Typography.Text>{policy.collectionKey}</Typography.Text>
                  <Tag>{policy.approvalEvidence ? t("Release operator approval") : t("Human approval")}</Tag></Space>
                <Typography.Text type="secondary">{policy.approvalEvidence ? t("{value1} · source {value2}", {value1: policy.approvalEvidence.releaseId, value2: policy.approvalEvidence.sourceCommit.slice(0,12)}) : t("Approved by {value1}", {value1: policy.approvedBy??t("Unknown")})} · {new Date(policy.approvedAt).toLocaleString(dateLocale)}</Typography.Text>
                {policy.approvalEvidence ? <Typography.Paragraph className="mb-0">{policy.approvalEvidence.reviewSummary}</Typography.Paragraph> : null}
              </Space>
            </List.Item>} />
          </Card> : null}
          <Alert type="info" message={t("Manage DGT credentials in Administration → Provider accounts.")}/>
          <Space wrap>
            <Button type="primary" disabled={!configuration?.enabled || !credential?.configured || !previewConfigured}
              onClick={() => { previewForm.setFieldsValue({ polygon: DEFAULT_POLYGON,
                collections: downloadableCollections }); setPreviewOpen(true); }}>{t("New bounded preview")}</Button>
            <Button icon={<RefreshCw size={14} />} loading={busy} onClick={() => void refresh()}>{t("Refresh")}</Button>
          </Space>
          {preview ? <Card size="small" title={t("Preview · {value1}", {value1: preview.state})}>
            <Descriptions size="small" column={2} items={[
              { key: "items", label: t("Frozen items"), children: preview.inventory.length.toLocaleString(dateLocale) },
              { key: "size", label: t("Conservative size"), children: bytes(preview.estimatedBytes) },
              { key: "sha", label: t("Inventory SHA-256"), span: 2,
                children: <Typography.Text code copyable>{preview.inventorySha256}</Typography.Text> },
              { key: "expiry", label: t("Expires"), children: new Date(preview.expiresAt).toLocaleString(dateLocale) },
            ]} />
            <Space>
              <Button onClick={() => void perform(async () => setPreview(await loadDgtPreview(preview.previewId)))}>{t("Refresh preview")}</Button>
              <Button type="primary" disabled={preview.state !== "READY" || preview.inventory.length === 0}
                onClick={() => void perform(async () => {
                  await confirmDgtPreview(preview.previewId, preview.inventorySha256);
                  setJobs((await loadDgtHistory()).jobs);
                })}>{t("Confirm exact inventory")}</Button>
            </Space>
          </Card> : null}
          <List size="small" header={<Typography.Text strong>{t("Acquisition history")}</Typography.Text>}
            dataSource={jobs} locale={{ emptyText: "No acquisition jobs" }} renderItem={(job) => (
              <List.Item actions={[
                ...(["QUEUED", "DOWNLOADING", "VALIDATING", "PUBLISHING", "CANCEL_REQUESTED"].includes(job.state)
                  ? [<Button key="cancel" size="small" danger disabled={job.state === "CANCEL_REQUESTED"}
                      onClick={() => void control(job, "cancel")}>{t("Cancel")}</Button>] : []),
                ...(["FAILED", "CANCELLED", "QUARANTINED"].includes(job.state)
                  ? [<Button key="resume" size="small" disabled={!configuration?.enabled}
                      onClick={() => void control(job, "resume")}>{t("Resume")}</Button>] : []),
                ...(job.state === "COMPLETED"
                  ? [<Button key="receipt" size="small" icon={<Download size={14} />}
                      onClick={() => void perform(() => downloadDgtReceipt(job.jobId))}>{t("Receipt")}</Button>] : []),
              ]}>
                <List.Item.Meta title={<Space><Tag>{job.state}</Tag>{job.completedItemCount}/{job.itemCount}{t(" items")}</Space>}
                  description={<Typography.Text code>{job.jobId}</Typography.Text>} />
              </List.Item>
            )} />
        </Space>
      ),
    }]} />
    <Modal title={t("Create bounded DGT preview")} open={previewOpen} width={720} confirmLoading={busy}
      onCancel={() => setPreviewOpen(false)} onOk={() => void submitPreview()}>
      <Form form={previewForm} layout="vertical" requiredMark={false}>
        <Form.Item name="collections" label={t("Reviewed collections")} rules={[{ required: true }] }>
          <Checkbox.Group options={downloadableCollections.map((value) => ({ value, label: value }))} />
        </Form.Item>
        <Form.Item name="polygon" label={t("WGS84 exterior Polygon GeoJSON")} rules={[{ required: true }] }>
          <Input.TextArea rows={10} spellCheck={false} />
        </Form.Item>
      </Form>
    </Modal>
    </>
  );
}
