import {ReviewedFactsPanel} from './ReviewedFactsPanel.js';
import {useLanguage} from './language.js';
import type {PlacePromotionHistory,PlacePromotionReadiness,RockdevCurrentPlacePromotionSnapshot,RockdevPlacePromotionSubmissionResponse} from '@topomare/rockdev-contracts';
import type {RockdevPlaceV4} from './current-places.js';
import { Alert, Button, Card, Checkbox, Collapse, Descriptions, Input, Select, Space, Tag, Typography } from "antd";
import { ExternalLink, FileCheck2, Send } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { configuredCatalogReviewUrl } from "./config.js";
import { loadPromotionHistory,loadPromotionReadiness,createPromotionSnapshot, loadPromotionSnapshot, submitPromotionSnapshot,refreshAcceptedCatalogBindings } from "./promotion-api.js";
import {sharedApproachesEnabled} from './combined-features.js';
import {PromotionMediaPreview} from './PromotionMediaPreview.js';

function LegacyPromotionPanel({ place, catalogReviewUrlTemplate, catalogReviewConfigurationError }: {
  place: RockdevPlaceV4;
  catalogReviewUrlTemplate?: string;
  catalogReviewConfigurationError?: string;
}) {
  const {t,tm}=useLanguage();
  const [visibility, setVisibility] = useState<"PRIVATE" | "MEMBERS" | "PUBLIC">("MEMBERS");
  const [scope,setScope]=useState<"ALL"|"APPROACHES">("ALL");
  const [snapshot, setSnapshot] = useState<RockdevCurrentPlacePromotionSnapshot>();
  const [receipt, setReceipt] = useState<RockdevPlacePromotionSubmissionResponse>();
  const [history,setHistory]=useState<PlacePromotionHistory>();
  const [readiness,setReadiness]=useState<PlacePromotionReadiness>();
  const [historyRevision,setHistoryRevision]=useState(0);
  useEffect(()=>{let alive=true;void Promise.all([loadPromotionReadiness(place.placeId,scope),loadPromotionHistory(place.placeId)])
    .then(([ready,items])=>{if(alive){setReadiness(ready);setHistory(items);}})
    .catch(e=>{if(alive)setError(e instanceof Error?e.message:'RockDB review information unavailable');});
    return()=>{alive=false;};},[place.placeId,place.aggregateRevision,historyRevision,scope]);
  const [reviewed, setReviewed] = useState(false);
  const [freezeId, setFreezeId] = useState(() => crypto.randomUUID());
  const [submissionId, setSubmissionId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [identityMessage,setIdentityMessage]=useState<string>();
  useEffect(() => {
    setSnapshot(undefined); setReceipt(undefined); setReviewed(false);setIdentityMessage(undefined);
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
        expectedAggregateRevision: place.aggregateRevision, visibility, ...(sharedApproachesEnabled?{scope}:{}) });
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
      setSnapshot(next);setVisibility(next.visibility);if(next.schemaVersion===6)setScope(next.scope);setReviewed(false);setReceipt(undefined);
      setFreezeId(crypto.randomUUID());
      setSubmissionId(crypto.randomUUID());
    } catch (error) { setError(error instanceof Error ? error.message : "Could not load the retained snapshot"); }
    finally { setBusy(false); }
  };
  const submit = async () => {
    if(!snapshot?.media||![4,6].includes(snapshot.envelope.schemaVersion)||!reviewed||stale||selectedRevision===undefined)return;
    setBusy(true); setError(undefined);
    try {
      setReceipt(await submitPromotionSnapshot(snapshot.snapshotId, { mutationId: submissionId,
        expectedSnapshotSha256: snapshot.snapshotSha256, expectedAggregateRevision: selectedRevision }));setHistoryRevision(n=>n+1);
    } catch (error) { setError(error instanceof Error ? error.message : "Could not submit this snapshot"); }
    finally { setBusy(false); }
  };
  const refreshIdentities=async(snapshotId:string)=>{
    setBusy(true);setError(undefined);setIdentityMessage(undefined);
    try {
      const retained=await loadPromotionSnapshot(snapshotId);
      if(retained.selectedPlaceId!==place.placeId)throw new Error('This publication belongs to another place');
      const imported=await refreshAcceptedCatalogBindings(snapshotId,{mutationId:crypto.randomUUID(),expectedSnapshotSha256:retained.snapshotSha256});
      setIdentityMessage(`Accepted RockDB identities saved for ${imported.bindings.length} records.`);
      setHistoryRevision(n=>n+1);
    }catch(error){setError(error instanceof Error?error.message:'Could not refresh accepted RockDB identities');}
    finally{setBusy(false);}
  };
  return <Card size="small" title={t("RockDB promotion")}>
    <Space direction="vertical" style={{ width: "100%" }}>
      <Typography.Paragraph>{t("Freeze this place and its descendants, review the proposed content, then submit that snapshot to RockDB review.")}</Typography.Paragraph>
      {error ? <Alert type="error" showIcon message={tm(error)} /> : null}
      {identityMessage?<Alert type="success" showIcon message={identityMessage}/>:null}
      <Space wrap>
        {sharedApproachesEnabled?<Select aria-label={t("Publication content")} value={scope} disabled={busy || receipt!==undefined}
          options={[{value:'ALL',label:t("Places, approaches and completed topos")},{value:'APPROACHES',label:t("Shared approaches only")}]}
          onChange={value=>{setScope(value);setReadiness(undefined);setSnapshot(undefined);setReviewed(false);setReceipt(undefined);setFreezeId(crypto.randomUUID());setSubmissionId(crypto.randomUUID());}}/>:null}
        <Select aria-label={t("RockDB visibility")} value={visibility} disabled={busy}
          options={["PRIVATE", "MEMBERS", "PUBLIC"].map((value) => ({ value, label: value.toLowerCase() }))}
          onChange={(value) => { setVisibility(value); setFreezeId(crypto.randomUUID()); setSnapshot(undefined); setReviewed(false); setReceipt(undefined); setSubmissionId(crypto.randomUUID()); }} />
        <Button icon={<FileCheck2 size={16} />} loading={busy} disabled={!readiness?.ready} onClick={() => void freeze()}>{t("Freeze review snapshot")}</Button>
      </Space>
      {readiness?<Alert type={readiness.ready?'success':'warning'} message={readiness.ready ? t("Ready to freeze for review") : t("Resolve before RockDB review")}
        description={t("{value1} Advanced Boulders included · {value2} excluded · {value3} places · {value4} photos · {value5} verified topos{value6}", {value1: readiness.includedBoulders, value2: readiness.excludedBoulders, value3: readiness.places, value4: readiness.photos, value5: readiness.verifiedTopos, value6: readiness.ready?'':` · ${readiness.blockers.map(b=>b.message).join(' ')}`})}/>:null}
      {history?.snapshots.length?<Collapse items={[{key:'history',label:t("Review history ({value1}{value2})", {value1: history.snapshots.length, value2: history.truncated?'+':''}),children:
        history.snapshots.map(item=><div className="discovery-work-row" key={item.snapshotId}><strong>{new Date(item.sealedAt).toLocaleString()}</strong><br/>{t("Revision ")}{item.revision} · {item.visibility.toLowerCase()} · {item.catalogProposalId ? t("Submitted to RockDB") : item.historical ? t("Historical evidence") : t("Awaiting review")}<br/>
          {item.places}{t(" places · ")}{item.photos}{t(" photos · ")}{item.verifiedTopos}{t(" verified topos")}<br/>
          {item.canResume?<Button size="small" disabled={busy} onClick={()=>void resume(item.snapshotId)}>{t("Resume review")}</Button>:null}
          {sharedApproachesEnabled&&item.catalogProposalId&&!item.historical?<Button size="small" disabled={busy}
            onClick={()=>void refreshIdentities(item.snapshotId)}>{t("Refresh accepted RockDB identities")}</Button>:null}
          {item.catalogProposalId&&catalogReviewUrlTemplate?<a target="_blank" rel="noreferrer" href={configuredCatalogReviewUrl(catalogReviewUrlTemplate,item.catalogProposalId)}>{t("Open RockDB review")}</a>:null}
        </div>)}]}/>:null}
      {snapshot ? <>
        <Descriptions size="small" column={1} items={[
          { key: "snapshot", label: t("Snapshot"), children: <Typography.Text copyable>{snapshot.snapshotId}</Typography.Text> },
          { key: "revision", label: t("Selected place revision"), children: selectedRevision },
          { key: "changes", label: t("Proposed changes"), children: snapshot.envelope.changes.length },
          { key: "boulders", label: t("Boulders"), children: `${snapshot.includedBoulders ?? snapshot.subtree.filter(item=>item.kind==='BOULDER').length} Advanced included · ${snapshot.excludedBoulders ?? 0} excluded` },
          ...(snapshot.media ? [{key:"media",label:t("Protected media"),children:`${snapshot.media.photos.length} photos · ${snapshot.media.exports.length} verified topos`}] : []),
          { key: "ancestors", label: t("Hierarchy"), children: snapshot.ancestorChain.map((item) => item.name).join(" / ") },
        ]} />
        <Typography.Title level={5}>{t("Proposed places")}</Typography.Title>
        {[...snapshot.ancestorChain,...snapshot.subtree].map(item=><div key={item.placeId}><strong>{item.name}</strong> · {item.kind.toLowerCase()}<br/>
          {'location' in item&&item.location ? `${item.location.coordinates[1].toFixed(6)}, ${item.location.coordinates[0].toFixed(6)}` : t("Container boundary retained as source evidence")}
        </div>)}
        {snapshot.schemaVersion===6?<><Typography.Title level={5}>{t("Shared approaches")}</Typography.Title>
          {snapshot.access.approaches.map(a=><div key={a.approachId}><strong>{a.name}</strong> · {a.owners.length}{t(" Sector/path options")}{a.retiredAt?<Tag color="orange">{t("Retire for every owning Sector")}</Tag>:null}
            {a.owners.map(o=><p key={`${o.sectorId}:${o.pathId}`}>{t("{value1} · {value2} m · {value3}", {value1: [...snapshot.ancestorChain,...snapshot.subtree].find(p=>p.placeId===o.sectorId)?.name??o.sectorId, value2: Math.round(a.paths.find(p=>p.pathId===o.pathId)!.distanceMetres), value3: o.preferenceTier===null ? t("Unranked") : t("Tier {value1}", {value1: o.preferenceTier})})}</p>)}</div>)}
          {snapshot.scope==='APPROACHES'?<Typography.Paragraph>{t("This snapshot contains shared approach context and its place hierarchy.")}</Typography.Paragraph>:null}</>:null}
        <Typography.Title level={5}>{t("Photos and verified topos")}</Typography.Title>
        <Typography.Paragraph>{t("{value1} protected photos and {value2} verified topo exports are bound to this snapshot.", {value1: snapshot.media.photos.length, value2: snapshot.media.exports.length})}</Typography.Paragraph>
        <PromotionMediaPreview key={snapshot.snapshotId} snapshot={snapshot}/>
        <Collapse items={[{key:'details',label:t("Technical snapshot details"),children:<pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(snapshot.envelope.changes,null,2)}</pre>}]}/>
        {stale ? <Alert type="warning" showIcon message={t("This place changed after the snapshot. Freeze and review its current revision.")} /> : null}
        {![4,6].includes(snapshot.envelope.schemaVersion) ? <Alert type="info" showIcon message={t("Historical proposal: create and review a new snapshot to submit current changes.")} /> : null}
        {!snapshot.media ? <Alert type="info" showIcon message={t("Create a new snapshot to include and review its protected media.")} /> : null}
        <Checkbox checked={reviewed} disabled={busy||stale||!snapshot.media||![4,6].includes(snapshot.envelope.schemaVersion)||receipt!==undefined}
          onChange={(event) => setReviewed(event.target.checked)}>{t("I have reviewed this snapshot for RockDB submission.")}</Checkbox>
        <Button type="primary" icon={<Send size={16} />} loading={busy} disabled={!reviewed||stale||!snapshot.media||![4,6].includes(snapshot.envelope.schemaVersion)||receipt!==undefined}
          onClick={() => void submit()}>{t("Submit reviewed snapshot")}</Button>
      </> : null}
      {receipt ? <Alert type="success" showIcon message={t("Snapshot submitted to RockDB review")}
        description={<Space direction="vertical"><Typography.Text copyable>{receipt.catalogProposalId}</Typography.Text>
          {reviewUrl ? <Button icon={<ExternalLink size={15} />} href={reviewUrl} target="_blank" rel="noopener noreferrer">{t("Open RockDB review")}</Button>
            : <Typography.Text>{catalogReviewConfigurationError ?? "The RockDB review link is not configured."}</Typography.Text>}
        </Space>} /> : null}
    </Space>
  </Card>;
}

export function RockdevPromotionPanel(props:Parameters<typeof LegacyPromotionPanel>[0]){
  return <Space direction="vertical" style={{width:'100%'}}><ReviewedFactsPanel place={props.place}/>
    <Collapse items={[{key:'legacy',label:'Previous catalog publications and topo transfers',children:<LegacyPromotionPanel {...props}/>}]} />
  </Space>;
}
