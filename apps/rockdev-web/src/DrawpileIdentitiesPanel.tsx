import {useLanguage} from './language.js';
import { UuidSchema, type RockdevDrawpileIdentityAdminView } from "@topomare/rockdev-contracts";
import { Alert, Button, Card, Collapse, Descriptions, Input, List, Space, Typography } from "antd";
import { RefreshCw, UserPlus, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { listDrawpileIdentities, provisionDrawpileIdentity } from "./drawpile-identities-api.js";

const message = (error: unknown) => error instanceof Error ? error.message : "Drawpile identities are unavailable.";

function IdentityAdministration() {
  const {t,dateLocale,tm}=useLanguage();
  const [rows, setRows] = useState<RockdevDrawpileIdentityAdminView[]>([]);
  const [filter, setFilter] = useState("");
  const [pages, setPages] = useState<(string | undefined)[]>([undefined]);
  const cursor = pages.at(-1);
  const [next, setNext] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [input, setInput] = useState("");
  const [reviewed, setReviewed] = useState<string>();
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const refresh = () => { setPages([undefined]); setRevision(value => value + 1); };
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError(undefined); setRows([]); setNext(null);
    void listDrawpileIdentities({ q: filter, ...(cursor ? { beforeUserId: cursor } : {}) }, controller.signal)
      .then(result => { if (!controller.signal.aborted) { setRows(result.identities); setNext(result.nextUserId); } })
      .catch(error => { if (!controller.signal.aborted) setError(message(error)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filter, cursor, revision]);

  const review = () => {
    try { setReviewed(UuidSchema.parse(input.trim().toLowerCase())); setAttempted(false); setActionError(undefined); setNotice(undefined); }
    catch { setActionError("Enter a valid Platform user UUID."); }
  };
  const provision = async () => {
    if (!reviewed || busy) return;
    setBusy(true); setAttempted(true); setActionError(undefined);
    try {
      const result = await provisionDrawpileIdentity(reviewed);
      setNotice(t(result.replayed ? "Existing alias recovered: {alias} for {userId}." :
        "Alias provisioned: {alias} for {userId}.",{alias:result.alias,userId:result.userId}));
      setReviewed(undefined); setInput(""); refresh();
    } catch (error) { setActionError(message(error)); }
    finally { setBusy(false); }
  };
  return <Space direction="vertical" size="middle" style={{ width: "100%" }}>
    <Typography.Paragraph>{t("Provision a permanent Drawpile alias using a Platform user UUID. Platform controls that user’s access to Drawpile.")}</Typography.Paragraph>
    <Space wrap><Input aria-label={t("Platform user UUID for Drawpile")} placeholder={t("Platform user UUID")} value={input} maxLength={36}
      disabled={reviewed !== undefined} onChange={event => setInput(event.target.value)} style={{ width: 340 }} />
      <Button icon={<UserPlus size={16} />} disabled={!input.trim() || reviewed !== undefined} onClick={review}>{t("Review identity")}</Button></Space>
    {reviewed ? <Card size="small" title={t("Provision Drawpile alias")}>
      <Typography.Paragraph>{t("Platform user: ")}<Typography.Text code>{reviewed}</Typography.Text></Typography.Paragraph>
      <Typography.Paragraph>{t("A new alias is permanent. If this user already has an alias, the existing alias is returned.")}</Typography.Paragraph>
      <Space><Button type="primary" loading={busy} onClick={() => { void provision(); }}>{attempted ? t("Retry provisioning") : t("Provision alias")}</Button>
        <Button disabled={busy} onClick={() => setReviewed(undefined)}>{attempted ? t("Close") : t("Cancel")}</Button></Space>
    </Card> : null}
    {actionError ? <Alert type="error" message={tm(actionError)} description={reviewed && attempted ? t("Retry keeps the reviewed user and recovers any alias already created.") : undefined} /> : null}
    {notice ? <Alert type="success" message={tm(notice)} /> : null}
    <Space wrap><Input.Search aria-label={t("Filter Drawpile identities")} placeholder={t("Platform UUID or Drawpile alias")} maxLength={36} allowClear
      onSearch={value => { setFilter(value.trim().toLowerCase()); setPages([undefined]); }} style={{ width: 340 }} />
      <Button icon={<RefreshCw size={16} />} onClick={refresh}>{t("Refresh identities")}</Button></Space>
    {error ? <Alert type="error" message={tm(error)} /> : null}
    <List loading={loading} dataSource={rows} locale={{ emptyText: t("No provisioned identities match this filter.") }} renderItem={row =>
      <List.Item key={row.userId} style={{ display: "block" }}><Descriptions title={row.alias} column={{ xs: 1, md: 2 }} size="small" items={[
        { key: "user", label: t("Platform user"), children: <Typography.Text copyable>{row.userId}</Typography.Text> },
        { key: "actor", label: t("Provisioned by"), children: row.provisionedByUserId },
        { key: "time", label: t("Provisioned at"), children: new Date(row.provisionedAt).toLocaleString(dateLocale) },
        { key: "audit", label: t("Audit record"), children: row.provisioningAuditEventId },
      ]} /></List.Item>} />
    <Space><Button disabled={loading || pages.length === 1} onClick={() => setPages(values => values.slice(0, -1))}>{t("Previous identities")}</Button>
      <Button disabled={loading || !next} onClick={() => { if (next) setPages(values => [...values, next]); }}>{t("Next identities")}</Button></Space>
  </Space>;
}

export function DrawpileIdentitiesPanel() {
  const {t,tm}=useLanguage();
  return <Collapse style={{ marginTop: 16 }} items={[{ key: "identities", label: <Space><Users size={18} />{t("Drawpile identities")}</Space>, children: <IdentityAdministration /> }]} />;
}
