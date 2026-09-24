import type { PlacePromotionHistory,PlacePromotionReadiness,RockdevPlaceV4, RockdevPlacePromotionSnapshotV4, RockdevPlacePromotionSubmissionResponse } from "@topomare/rockdev-contracts";
import { Alert, Button, Card, Checkbox, Collapse, Descriptions, Input, Select, Space, Typography } from "antd";
import { ExternalLink, FileCheck2, Send } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { configuredCatalogReviewUrl } from "./config.js";
import { loadPromotionHistory,loadPromotionReadiness,createPromotionSnapshot, loadPromotionSnapshot, submitPromotionSnapshot } from "./promotion-api.js";
import {PromotionMediaPreview} from './PromotionMediaPreview.js';

export function RockdevPromotionPanel({ place, catalogReviewUrlTemplate, catalogReviewConfigurationError }: {
  place: RockdevPlaceV4;
  catalogReviewUrlTemplate?: string;
  catalogReviewConfigurationError?: string;
}) {
  const [visibility, setVisibility] = useState<"PRIVATE" | "MEMBERS" | "PUBLIC">("MEMBERS");
  const [snapshot, setSnapshot] = useState<RockdevPlacePromotionSnapshotV4>();
  const [receipt, setReceipt] = useState<RockdevPlacePromotionSubmissionResponse>();
  const [history,setHistory]=useState<PlacePromotionHistory>();
  const [readiness,setReadiness]=useState<PlacePromotionReadiness>();
  const [historyRevision,setHistoryRevision]=useState(0);
  useEffect(()=>{let alive=true;void Promise.all([loadPromotionReadiness(place.placeId),loadPromotionHistory(place.placeId)])
    .then(([ready,items])=>{if(alive){setReadiness(ready);setHistory(items);}})
    .catch(e=>{if(alive)setError(e instanceof Error?e.message:'Catalog review information unavailable');});
    return()=>{alive=false;};},[place.placeId,place.aggregateRevision,historyRevision]);
  const [reviewed, setReviewed] = useState(false);
  const [freezeId, setFreezeId] = useState(() => crypto.randomUUID());
  const [submissionId, setSubmissionId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    setSnapshot(undefined); setReceipt(undefined); setReviewed(false);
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
      setSnapshot(next); setReviewed(false); setReceipt(undefined);
      setFreezeId(crypto.randomUUID());setHistoryRevision(n=>n+1);
    } catch (error) { setError(error instanceof Error ? error.message : "Could not freeze this place"); }
    finally { setBusy(false); }
  };
  const resume = async (snapshotId:string) => {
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
    if (!snapshot?.media || snapshot.envelope.schemaVersion !== 4 || !reviewed || stale || selectedRevision === undefined) return;
    setBusy(true); setError(undefined);
    try {
      setReceipt(await submitPromotionSnapshot(snapshot.snapshotId, { mutationId: submissionId,
        expectedSnapshotSha256: snapshot.snapshotSha256, expectedAggregateRevision: selectedRevision }));setHistoryRevision(n=>n+1);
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
        <Button icon={<FileCheck2 size={16} />} loading={busy} disabled={!readiness?.ready} onClick={() => void freeze()}>Freeze review snapshot</Button>
      </Space>
      {readiness?<Alert type={readiness.ready?'success':'warning'} message={readiness.ready?'Ready to freeze for review':'Resolve before Catalog review'}
        description={`${readiness.includedBoulders} Advanced Boulders included · ${readiness.excludedBoulders} excluded · ${readiness.places} places · ${readiness.photos} photos · ${readiness.verifiedTopos} verified topos${readiness.ready?'':` · ${readiness.blockers.map(b=>b.message).join(' ')}`}`}/>:null}
      {history?.snapshots.length?<Collapse items={[{key:'history',label:`Review history (${history.snapshots.length}${history.truncated?'+':''})`,children:
        history.snapshots.map(item=><div className="discovery-work-row" key={item.snapshotId}><strong>{new Date(item.sealedAt).toLocaleString()}</strong><br/>
          Revision {item.revision} · {item.visibility.toLowerCase()} · {item.catalogProposalId?'Submitted to Catalog':item.historical?'Historical evidence':'Awaiting review'}<br/>
          {item.places} places · {item.photos} photos · {item.verifiedTopos} verified topos<br/>
          {item.canResume?<Button size="small" disabled={busy} onClick={()=>void resume(item.snapshotId)}>Resume review</Button>:null}
          {item.catalogProposalId&&catalogReviewUrlTemplate?<a target="_blank" rel="noreferrer" href={configuredCatalogReviewUrl(catalogReviewUrlTemplate,item.catalogProposalId)}>Open Catalog review</a>:null}
        </div>)}]}/>:null}
      {snapshot ? <>
        <Descriptions size="small" column={1} items={[
          { key: "snapshot", label: "Snapshot", children: <Typography.Text copyable>{snapshot.snapshotId}</Typography.Text> },
          { key: "revision", label: "Selected place revision", children: selectedRevision },
          { key: "changes", label: "Proposed changes", children: snapshot.envelope.changes.length },
          { key: "boulders", label: "Boulders", children: `${snapshot.includedBoulders ?? snapshot.subtree.filter(item=>item.kind==='BOULDER').length} Advanced included · ${snapshot.excludedBoulders ?? 0} excluded` },
          ...(snapshot.media ? [{key:"media",label:"Protected media",children:`${snapshot.media.photos.length} photos · ${snapshot.media.exports.length} verified topos`}] : []),
          { key: "ancestors", label: "Hierarchy", children: snapshot.ancestorChain.map((item) => item.name).join(" / ") },
        ]} />
        <Typography.Title level={5}>Proposed places</Typography.Title>
        {[...snapshot.ancestorChain,...snapshot.subtree].map(item=><div key={item.placeId}><strong>{item.name}</strong> · {item.kind.toLowerCase()}<br/>
          {'location' in item&&item.location?`${item.location.coordinates[1].toFixed(6)}, ${item.location.coordinates[0].toFixed(6)}`:'Container boundary retained as source evidence'}
        </div>)}
        <Typography.Title level={5}>Photos and verified topos</Typography.Title>
        <Typography.Paragraph>{snapshot.media.photos.length} protected photos and {snapshot.media.exports.length} verified topo exports are bound to this snapshot.</Typography.Paragraph>
        <PromotionMediaPreview key={snapshot.snapshotId} snapshot={snapshot}/>
        <Collapse items={[{key:'details',label:'Technical snapshot details',children:<pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(snapshot.envelope.changes,null,2)}</pre>}]}/>
        {stale ? <Alert type="warning" showIcon message="This place changed after the snapshot. Freeze and review its current revision." /> : null}
        {snapshot.envelope.schemaVersion !== 4 ? <Alert type="info" showIcon message="Historical proposal: create and review a new snapshot to submit current changes." /> : null}
        {!snapshot.media ? <Alert type="info" showIcon message="Create a new snapshot to include and review its protected media." /> : null}
        <Checkbox checked={reviewed} disabled={busy || stale || !snapshot.media || snapshot.envelope.schemaVersion !== 4 || receipt !== undefined}
          onChange={(event) => setReviewed(event.target.checked)}>I have reviewed this snapshot for Catalog submission.</Checkbox>
        <Button type="primary" icon={<Send size={16} />} loading={busy} disabled={!reviewed || stale || !snapshot.media || snapshot.envelope.schemaVersion !== 4 || receipt !== undefined}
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
