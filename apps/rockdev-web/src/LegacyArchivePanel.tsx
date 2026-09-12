import {
  RockdevLegacyArchiveCategorySchema,
  type RockdevLegacyArchiveEvidence, type RockdevLegacyArchiveQuery, type RockdevLegacyRetirement,
} from "@topomare/rockdev-contracts";
import { Alert, Button, Card, Collapse, Descriptions, Empty, Image, Input, List, Select, Space, Spin, Tag, Typography } from "antd";
import { Archive, ImageIcon, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { archiveEvidence, archiveOverview, archivePhoto, archiveRetirements } from "./legacy-archive-api.js";

const date = (value: string) => new Date(value).toLocaleString();
const message = (error: unknown) => error instanceof Error ? error.message : "The archive is unavailable.";
const title = (value: string) => value.toLowerCase().replaceAll("_", " ").replace(/^./u, text => text.toUpperCase());
const digest = (value: string) => <Typography.Text code copyable style={{ overflowWrap: "anywhere" }}>{value}</Typography.Text>;

function Snapshot({ row }: { row: RockdevLegacyRetirement }) {
  return <Card size="small" title={<Space><Tag>{row.kind}</Tag>{row.snapshot.name}</Space>}>
    <Descriptions column={{ xs: 1, md: 2 }} size="small" items={[
      { key: "retirement", label: "Retirement", children: row.retirementId },
      { key: "retired", label: "Retired at", children: date(row.retiredAt) },
      { key: "digest", label: "Snapshot digest", children: digest(row.aggregateSha256), span: 2 },
      { key: "site", label: "Historic Site", children: row.siteId },
      ...(row.boulderId ? [{ key: "boulder", label: "Historic Boulder", children: row.boulderId }] : []),
      { key: "state", label: "Retained state", children: row.snapshot.state ? title(row.snapshot.state) : "—" },
      { key: "potential", label: "Retained potential", children: row.snapshot.potential ?? "—" },
      { key: "revision", label: "Aggregate revision", children: row.snapshot.aggregateRevision },
      { key: "location", label: "Location (longitude, latitude)", children: row.snapshot.location?.coordinates.join(", ") ?? "—" },
      { key: "created", label: "Created at", children: date(row.snapshot.createdAt) },
      { key: "actor", label: "Created by", children: row.snapshot.createdBy ?? "—" },
      { key: "archived", label: "Archived at", children: row.snapshot.archivedAt ? date(row.snapshot.archivedAt) : "—" },
      { key: "source", label: "Source", children: row.snapshot.sourceKind },
      { key: "project", label: "Source project", children: row.snapshot.sourceProjectId ?? "—" },
      { key: "feature", label: "Source feature", children: row.snapshot.sourceFeatureId ?? "—" },
      { key: "version", label: "Source version", children: row.snapshot.sourceVersion ?? "—" },
      { key: "cutover", label: "Hierarchy cutover", children: row.cutoverId },
    ]} />
  </Card>;
}

function Evidence({ retirementId, refresh }: { retirementId?: string; refresh: number }) {
  const [category, setCategory] = useState<(typeof RockdevLegacyArchiveCategorySchema.options)[number]>("TIMELINE");
  const [pages, setPages] = useState<(string | undefined)[]>([undefined]);
  const cursor = pages.at(-1);
  const [next, setNext] = useState<string | null>(null);
  const [records, setRecords] = useState<RockdevLegacyArchiveEvidence[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [photoError, setPhotoError] = useState<string>();
  const [preview, setPreview] = useState<{ url: string; expiresAt: string }>();
  const [photoBusy, setPhotoBusy] = useState<string>();
  const photoRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    photoRequest.current?.abort(); setPreview(undefined); setPhotoError(undefined); setPhotoBusy(undefined);
    setLoading(true); setError(undefined); setRecords([]); setNext(null);
    void archiveEvidence({ category, ...(retirementId ? { retirementId } : {}), ...(cursor ? { beforeKey: cursor } : {}) }, controller.signal)
      .then(result => { if (!controller.signal.aborted) { setRecords(result.records); setNext(result.nextKey); } })
      .catch(error => { if (!controller.signal.aborted) setError(message(error)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); photoRequest.current?.abort(); };
  }, [category, retirementId, cursor, refresh]);
  useEffect(() => {
    if (!preview) return;
    const timer = window.setTimeout(() => setPreview(undefined), Math.max(0, Date.parse(preview.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [preview]);
  async function viewPhoto(record: RockdevLegacyArchiveEvidence) {
    const sha = record.fields.find(field => field.label === "Blob digest")?.value;
    if (!record.photoId || !record.retirementId || typeof sha !== "string") return;
    photoRequest.current?.abort(); const controller = new AbortController(); photoRequest.current = controller;
    setPhotoBusy(record.key); setPhotoError(undefined); setPreview(undefined);
    try {
      const value = await archivePhoto(record.retirementId, record.photoId, sha, controller.signal);
      if (!controller.signal.aborted) setPreview(value);
    } catch (error) { if (!controller.signal.aborted) setPhotoError(message(error)); }
    finally { if (!controller.signal.aborted) setPhotoBusy(undefined); }
  }
  return <Space direction="vertical" style={{ width: "100%" }}>
    <Select aria-label="Archive evidence category" value={category} style={{ width: 230 }} onChange={value => { setCategory(value); setPages([undefined]); }}
      options={RockdevLegacyArchiveCategorySchema.options.map(value => ({ value, label: value === "MERGIN" ? "Mergin" : value === "DRAWPILE" ? "Drawpile" : title(value) }))} />
    {error ? <Alert type="error" message={error} /> : null}
    {photoError ? <Alert type="error" message={photoError} /> : null}
    {preview ? <Card size="small" title="Protected archive photo" extra={<Button onClick={() => setPreview(undefined)}>Close</Button>}>
      <Image src={preview.url} alt="Protected photo from the retired place" referrerPolicy="no-referrer" preview={false} style={{ maxHeight: 480, objectFit: "contain" }} />
      <Typography.Paragraph type="secondary">Authorization expires {date(preview.expiresAt)}.</Typography.Paragraph>
    </Card> : null}
    <List loading={loading} dataSource={records} locale={{ emptyText: <Empty description="No retained records in this category." /> }}
      renderItem={record => <List.Item key={record.key} style={{ display: "block" }}>
        <Card size="small" title={title(record.kind)} extra={date(record.occurredAt)}>
          <Typography.Paragraph type="secondary" style={{ overflowWrap: "anywhere" }}>Record {record.id}{record.actorUserId ? ` · Actor ${record.actorUserId}` : ""}</Typography.Paragraph>
          <Descriptions column={{ xs: 1, md: 2 }} size="small" items={record.fields.map((field, index) => ({ key: index, label: field.label,
            children: <span style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{field.value === null ? "—" : typeof field.value === "boolean" ? field.value ? "Yes" : "No" : String(field.value)}</span> }))} />
          {record.photoId ? <Button icon={<ImageIcon size={16} />} loading={photoBusy === record.key} disabled={photoBusy !== undefined}
            onClick={() => { void viewPhoto(record); }}>View protected photo</Button> : null}
        </Card>
      </List.Item>} />
    <Space><Button disabled={loading || pages.length === 1} onClick={() => setPages(values => values.slice(0, -1))}>Previous evidence</Button>
      <Button disabled={loading || next === null} onClick={() => { if (next) setPages(values => [...values, next]); }}>Next evidence</Button></Space>
  </Space>;
}

function ArchiveBrowser() {
  const [overview, setOverview] = useState<Awaited<ReturnType<typeof archiveOverview>>>();
  const [overviewError, setOverviewError] = useState<string>();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<RockdevLegacyArchiveQuery["kind"]>("ALL");
  const [pages, setPages] = useState<(string | undefined)[]>([undefined]);
  const cursor = pages.at(-1);
  const [next, setNext] = useState<string | null>(null);
  const [rows, setRows] = useState<RockdevLegacyRetirement[]>([]);
  const [selected, setSelected] = useState<RockdevLegacyRetirement>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); setOverviewError(undefined);
    void archiveOverview(controller.signal)
      .then(value => { if (!controller.signal.aborted) setOverview(value); })
      .catch(error => { if (!controller.signal.aborted) setOverviewError(message(error)); });
    return () => controller.abort();
  }, [revision]);
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError(undefined); setRows([]); setNext(null);
    void archiveRetirements({ q: query, kind, ...(cursor ? { beforeRetirementId: cursor } : {}) }, controller.signal)
      .then(value => { if (!controller.signal.aborted) { setRows(value.retirements); setNext(value.nextRetirementId); } })
      .catch(error => { if (!controller.signal.aborted) setError(message(error)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [query, kind, cursor, revision]);
  return <Space direction="vertical" size="middle" style={{ width: "100%" }}>
    <Typography.Paragraph>Retained history of retired Sites, Boulders and detector reviews. Select a place to inspect its snapshot and evidence. All records are read-only.</Typography.Paragraph>
    <Button icon={<RefreshCw size={16} />} onClick={() => { setPages([undefined]); setRevision(value => value + 1); }}>Refresh archive</Button>
    {overviewError ? <Alert type="error" message={overviewError} /> : !overview ? <Spin /> :
      <Collapse items={[{ key: "retirements", label: "Retirement records and digests", children:
        <Descriptions column={1} size="small" items={[
          { key: "cutover", label: "Hierarchy cutover", children: overview.cutover ? <>
            <p>{overview.cutover.id} · {date(overview.cutover.activatedAt)} · Actor {overview.cutover.activatedBy}</p>
            <p>{overview.cutover.siteCount} Sites · {overview.cutover.boulderCount} Boulders</p>
            <p>Protected backup {digest(overview.cutover.protectedBackupSha256)}</p>
            <p>Offline drain {digest(overview.cutover.drainedOfflineSha256)}</p><p>Mergin drain {digest(overview.cutover.drainedMerginSha256)}</p>
          </> : "No hierarchy cutover recorded." },
          { key: "detector", label: "Detector retirement", children: overview.detectorRetirement ? <>
            <p>{overview.detectorRetirement.id} · {date(overview.detectorRetirement.retiredAt)} · Actor {overview.detectorRetirement.retiredBy}</p>
            <p>{overview.detectorRetirement.runCount} runs · {overview.detectorRetirement.candidateCount} candidates</p>
            <p>Manifest {digest(overview.detectorRetirement.manifestSha256)}</p><p>Candidate identities {digest(overview.detectorRetirement.candidateIdsSha256)}</p>
            <p>Features {digest(overview.detectorRetirement.featuresSha256)}</p>
          </> : "No detector retirement recorded." },
          { key: "clients", label: "Client retirement", children: overview.clientRetirement ? <>
            <p>{overview.clientRetirement.id} · {date(overview.clientRetirement.activatedAt)} · Actor {overview.clientRetirement.activatedBy}</p>
            <p>Evidence {digest(overview.clientRetirement.evidenceSha256)}</p>
          </> : "No client retirement recorded." },
        ]} /> }]} />}
    <Space wrap><Input.Search aria-label="Find archived places" placeholder="Search retired names or IDs" allowClear maxLength={200}
      onSearch={value => { setQuery(value.trim()); setPages([undefined]); }} style={{ width: 320 }} />
      <Select aria-label="Retired place kind" value={kind} onChange={value => { setKind(value); setPages([undefined]); }}
        options={[{ value: "ALL", label: "Sites and Boulders" }, { value: "SITE", label: "Sites" }, { value: "BOULDER", label: "Boulders" }]} /></Space>
    {error ? <Alert type="error" message={error} /> : null}
    <List loading={loading} dataSource={rows} locale={{ emptyText: "No retired places match this search." }} renderItem={row => <List.Item key={row.retirementId}
      actions={[<Button key="open" type={selected?.retirementId === row.retirementId ? "primary" : "default"} onClick={() => setSelected(row)}>Inspect</Button>]}>
      <List.Item.Meta title={<Space><Tag>{row.kind}</Tag>{row.snapshot.name}</Space>} description={`${date(row.retiredAt)} · ${row.retirementId}`} />
    </List.Item>} />
    <Space><Button disabled={loading || pages.length === 1} onClick={() => setPages(values => values.slice(0, -1))}>Previous places</Button>
      <Button disabled={loading || next === null} onClick={() => { if (next) setPages(values => [...values, next]); }}>Next places</Button>
      <Button disabled={!selected} onClick={() => setSelected(undefined)}>Show all archive evidence</Button></Space>
    {selected ? <Snapshot row={selected} /> : <Typography.Text type="secondary">Showing all archive evidence, including detector history without a retired place.</Typography.Text>}
    <Evidence key={selected?.retirementId ?? "all"} {...(selected ? { retirementId: selected.retirementId } : {})} refresh={revision} />
  </Space>;
}

export function LegacyArchivePanel() {
  return <Collapse style={{ marginTop: 16 }} items={[{ key: "archive", label: <Space><Archive size={18} />Legacy archive</Space>, children: <ArchiveBrowser /> }]} />;
}
