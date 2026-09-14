import type { RockdevPlaceV3, RockdevRetainedPlacePromotionSnapshot, RockdevPlacePromotionSubmissionResponse } from "@topomare/rockdev-contracts";
import { Alert, Button, Card, Checkbox, Collapse, Descriptions, Input, Select, Space, Typography } from "antd";
import { ExternalLink, FileCheck2, Send } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { configuredCatalogReviewUrl } from "./config.js";
import { createPromotionSnapshot, loadPromotionSnapshot, submitPromotionSnapshot } from "./promotion-api.js";

export function RockdevPromotionPanel({ place, catalogReviewUrlTemplate, catalogReviewConfigurationError }: {
  place: RockdevPlaceV3;
  catalogReviewUrlTemplate?: string;
  catalogReviewConfigurationError?: string;
}) {
  const [visibility, setVisibility] = useState<"PRIVATE" | "MEMBERS" | "PUBLIC">("MEMBERS");
  const [snapshot, setSnapshot] = useState<RockdevRetainedPlacePromotionSnapshot>();
  const [receipt, setReceipt] = useState<RockdevPlacePromotionSubmissionResponse>();
  const [snapshotId, setSnapshotId] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [freezeId, setFreezeId] = useState(() => crypto.randomUUID());
  const [submissionId, setSubmissionId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    setSnapshot(undefined); setReceipt(undefined); setSnapshotId(""); setReviewed(false);
    setFreezeId(crypto.randomUUID()); setSubmissionId(crypto.randomUUID()); setError(undefined);
  }, [place.placeId]);
  useEffect(() => { setFreezeId(crypto.randomUUID()); }, [place.aggregateRevision]);
  const selectedRevision = snapshot?.subtree.find((item) => item.placeId === place.placeId)?.aggregateRevision;
  const stale = snapshot !== undefined && selectedRevision !== place.aggregateRevision;
  const reviewUrl = useMemo(() => {
    if (!receipt || !catalogReviewUrlTemplate) return undefined;
    try { return configuredCatalogReviewUrl(catalogReviewUrlTemplate, receipt.catalogProposalId); }
    catch { return undefined; }
  }, [receipt, catalogReviewUrlTemplate]);
  const freeze = async () => {
    setBusy(true); setError(undefined);
    try {
      const next = await createPromotionSnapshot({ mutationId: freezeId, selectedPlaceId: place.placeId,
        expectedAggregateRevision: place.aggregateRevision, visibility });
      if (snapshot?.snapshotId !== next.snapshotId) setSubmissionId(crypto.randomUUID());
      setSnapshot(next); setSnapshotId(next.snapshotId); setReviewed(false); setReceipt(undefined);
      setFreezeId(crypto.randomUUID());
    } catch (error) { setError(error instanceof Error ? error.message : "Could not freeze this place"); }
    finally { setBusy(false); }
  };
  const resume = async () => {
    setBusy(true); setError(undefined);
    try {
      const next = await loadPromotionSnapshot(snapshotId);
      if (next.selectedPlaceId !== place.placeId) throw new Error("This snapshot belongs to another place");
      setSnapshot(next); setVisibility(next.visibility); setReviewed(false); setReceipt(undefined);
      setFreezeId(crypto.randomUUID());
      setSubmissionId(crypto.randomUUID());
    } catch (error) { setError(error instanceof Error ? error.message : "Could not load the retained snapshot"); }
    finally { setBusy(false); }
  };
  const submit = async () => {
    if (!snapshot?.media || snapshot.envelope.schemaVersion !== 2 || !reviewed || stale || selectedRevision === undefined) return;
    setBusy(true); setError(undefined);
    try {
      setReceipt(await submitPromotionSnapshot(snapshot.snapshotId, { mutationId: submissionId,
        expectedSnapshotSha256: snapshot.snapshotSha256, expectedAggregateRevision: selectedRevision }));
    } catch (error) { setError(error instanceof Error ? error.message : "Could not submit this snapshot"); }
    finally { setBusy(false); }
  };
  return <Card size="small" title="Catalog promotion">
    <Space direction="vertical" style={{ width: "100%" }}>
      <Typography.Paragraph>Freeze this place and its descendants, review the proposed content, then submit that snapshot to Catalog review.</Typography.Paragraph>
      {error ? <Alert type="error" showIcon message={error} /> : null}
      <Space wrap>
        <Select aria-label="Catalog visibility" value={visibility} disabled={busy}
          options={["PRIVATE", "MEMBERS", "PUBLIC"].map((value) => ({ value, label: value.toLowerCase() }))}
          onChange={(value) => { setVisibility(value); setFreezeId(crypto.randomUUID()); setSnapshot(undefined); setReviewed(false); setReceipt(undefined); setSubmissionId(crypto.randomUUID()); }} />
        <Button icon={<FileCheck2 size={16} />} loading={busy} onClick={() => void freeze()}>Freeze review snapshot</Button>
      </Space>
      <Space.Compact style={{ width: "100%" }}>
        <Input aria-label="Retained promotion snapshot ID" placeholder="Resume a retained snapshot by ID" value={snapshotId}
          onChange={(event) => setSnapshotId(event.target.value)} />
        <Button disabled={!snapshotId.trim() || busy} onClick={() => void resume()}>Load</Button>
      </Space.Compact>
      {snapshot ? <>
        <Descriptions size="small" column={1} items={[
          { key: "snapshot", label: "Snapshot", children: <Typography.Text copyable>{snapshot.snapshotId}</Typography.Text> },
          { key: "revision", label: "Selected place revision", children: selectedRevision },
          { key: "changes", label: "Proposed changes", children: snapshot.envelope.changes.length },
          ...(snapshot.media ? [{key:"media",label:"Protected media",children:`${snapshot.media.photos.length} photos · ${snapshot.media.exports.length} verified topos`}] : []),
          { key: "ancestors", label: "Hierarchy", children: snapshot.ancestorChain.map((item) => item.name).join(" / ") },
        ]} />
        <Collapse items={snapshot.envelope.changes.map((change, index) => ({
          key: String(index), label: `${index + 1}. ${change.entityKind.toLowerCase()}`,
          children: <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify(change, null, 2)}</pre>,
        }))} />
        {stale ? <Alert type="warning" showIcon message="This place changed after the snapshot. Freeze and review its current revision." /> : null}
        {snapshot.envelope.schemaVersion !== 2 ? <Alert type="info" showIcon message="Historical proposal: create and review a new snapshot to submit current changes." /> : null}
        {!snapshot.media ? <Alert type="info" showIcon message="Create a new snapshot to include and review its protected media." /> : null}
        <Checkbox checked={reviewed} disabled={busy || stale || !snapshot.media || snapshot.envelope.schemaVersion !== 2 || receipt !== undefined}
          onChange={(event) => setReviewed(event.target.checked)}>I have reviewed this snapshot for Catalog submission.</Checkbox>
        <Button type="primary" icon={<Send size={16} />} loading={busy} disabled={!reviewed || stale || !snapshot.media || snapshot.envelope.schemaVersion !== 2 || receipt !== undefined}
          onClick={() => void submit()}>Submit reviewed snapshot</Button>
      </> : null}
      {receipt ? <Alert type="success" showIcon message="Snapshot submitted to Catalog review"
        description={<Space direction="vertical"><Typography.Text copyable>{receipt.catalogProposalId}</Typography.Text>
          {reviewUrl ? <Button icon={<ExternalLink size={15} />} href={reviewUrl} target="_blank" rel="noopener noreferrer">Open Catalog review</Button>
            : <Typography.Text>{catalogReviewConfigurationError ?? "The Catalog review link is not configured."}</Typography.Text>}
        </Space>} /> : null}
    </Space>
  </Card>;
}
