import { useState } from "react";
import { Alert, Button, Collapse, Descriptions, Empty, Popconfirm, Space, Tag, Typography } from "antd";
import { ListChecks, RefreshCw, Trash2 } from "lucide-react";
import { isTerminalOfflineReceipt } from "./offline-storage.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";
import {SavedPhotoDrafts} from "./SavedPhotoDrafts.js";
import {WorkspacePanel} from './WorkspacePanel.js';

function valueText(value:unknown):string{
  if(value===null)return "Cleared";
  if(typeof value==="string"||typeof value==="number"||typeof value==="boolean")return String(value);
  if(value&&typeof value==="object"&&"key" in value&&typeof value.key==="string")return value.key.replaceAll("_"," ").toLowerCase();
  if(value&&typeof value==="object"){
    const draft=value as {location?:{coordinates?:unknown};lifecycle?:unknown;archiveState?:unknown;positionSource?:unknown};
    const coordinates=draft.location?.coordinates;
    if(Array.isArray(coordinates)&&coordinates.length===2&&coordinates.every(number=>typeof number==="number"&&Number.isFinite(number)))
      return `${coordinates[1].toFixed(6)}, ${coordinates[0].toFixed(6)}${typeof draft.positionSource==="string"?` (${draft.positionSource.toLowerCase()})`:""}`;
    if(typeof draft.lifecycle==="string")return draft.lifecycle.replaceAll("_"," ").toLowerCase();
    if(typeof draft.archiveState==="string")return draft.archiveState==="ARCHIVED"?"Archived":"Active";
  }
  return "Structured draft value";
}
function recovery(status:string):string{
  if(status==="STALE")return "Compare both values. Retry the saved value against the current revision, or edit the record online.";
  if(status==="REVOKED")return "Restore your Rockdev grant before retrying. This draft remains on the device.";
  if(status==="REJECTED")return "Open the record online and correct this draft. Its saved copy is retained.";
  return "The field is being edited. Rockdev will retry when it is available.";
}

export function RockdevOfflineQueue() {
  const offline = useRockdevOffline();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  return <>
    <Button icon={<ListChecks size={16} />} onClick={() => setOpen(true)}>Queue and receipts</Button>
    <WorkspacePanel title="Offline queue and receipts" open={open} onClose={() => setOpen(false)}>
      <Typography.Paragraph>Offline field drafts become saved Rockdev values only after current grants and field revisions pass the reconnection checks.</Typography.Paragraph>
      {error ? <Alert type="error" showIcon message={error} /> : null}
      <Button icon={<RefreshCw size={16} />} disabled={!offline.online || !offline.unlocked}
        loading={offline.syncing} onClick={() => void offline.sync()}>Retry pending work</Button>
      {offline.queue.length === 0 ? <Empty description="No local batches or receipts." /> : <Collapse items={offline.queue.map((entry) => {
        const terminal = isTerminalOfflineReceipt(entry.receipt);
        const canDiscard = entry.submissionState === "NEVER_ATTEMPTED";
        const first=entry.batch.operations[0];
        const target=first&&"recordId" in first?first.recordId:undefined;
        const place=offline.snapshot?.workspace.placeHierarchy.places.find(item=>item.placeId===target);
        const title=place?.name??(first&&"kind" in first&&first.kind==="BOULDER_CREATE"?
          first.name:target?`Record ${target.slice(0,8)}`:"Retained field batch");
        const results=entry.receipt&&"results" in entry.receipt?entry.receipt.results:[];
        const needsReview=results.some(result=>["STALE","REVOKED","REJECTED"].includes(result.status));
        const label=needsReview?"Needs review":results.length&&results.every(result=>result.status==="APPLIED")?
          "Saved in Rockdev":results.some(result=>result.status==="DEFERRED")?"Sending later":
          entry.receipt?"Review receipt":canDiscard?"Saved on device":"Sending";
        return {
          key: entry.batch.batchId,
          label: <Space wrap><Typography.Text>{title}</Typography.Text><Tag color={needsReview?"orange":label==="Saved in Rockdev"?"green":"blue"}>{label}</Tag>
            <Typography.Text type="secondary">{new Date(entry.batch.createdAt).toLocaleString()}</Typography.Text></Space>,
          children: <Space direction="vertical" style={{ width: "100%" }}>
            {entry.batch.schemaVersion!==8&&entry.batch.schemaVersion!==9?<Alert type="warning" message="Retained work from a retired field project" description="This old batch will not be resubmitted. Its original evidence remains visible."/>:null}
            {entry.receipt&&"results" in entry.receipt?entry.receipt.results.filter(result=>
              ["STALE","REVOKED","REJECTED"].includes(result.status)).map(result=><Alert key={"mutationId" in result?result.mutationId:result.operationId}
              type="warning" showIcon message={`${title}: ${result.reason?.replaceAll("_"," ")??"Review this draft"}`}
              description={<><div>Current: {valueText(result.currentValue)}</div>
                <div>Device draft: {valueText(result.draftValue)}</div><div>{recovery(result.status)}</div>
                {result.status==="STALE"&&
                  (result.fieldRevision&&((entry.batch.schemaVersion===8&&"mutationId" in result)||
                    (entry.batch.schemaVersion===9&&"operationId" in result))||
                    entry.batch.schemaVersion===9&&"operationId" in result&&entry.batch.operations.some(operation=>
                      operation.operationId===result.operationId&&["BOULDER_POSITION","PLACE_TRANSITION","ARCHIVE_STATE"].includes(operation.kind)))?
                  <Popconfirm title="Apply this saved change over the current value?"
                    description="Rockdev will refresh the compared revision and check your current grants again. The earlier draft and receipt are retained."
                    onConfirm={async()=>{try{if("mutationId" in result)await offline.retryStaleField(entry.batch.batchId,result.mutationId);
                      else await offline.retryStaleOperation(entry.batch.batchId,result.operationId);setError(undefined);}
                      catch(caught){setError(caught instanceof Error?caught.message:"Could not recover field draft");}}}>
                    <Button size="small" disabled={!offline.online||!offline.unlocked}>Retry my saved value</Button>
                  </Popconfirm>:null}</>}/>):null}
            <Descriptions size="small" column={1} items={[
              { key: "id", label: "Batch", children: entry.batch.batchId },
              { key: "attempts", label: "Submission attempts", children: `${entry.attempts}${entry.earlierAttemptsUnknown ? " recorded; earlier attempts unknown" : ""}` },
              { key: "last", label: "Last attempt", children: entry.lastAttemptAt ? new Date(entry.lastAttemptAt).toLocaleString() : "None recorded" },
              { key: "retry", label: "Retry", children: terminal ? "Review result above" :
                entry.batch.schemaVersion!==8&&entry.batch.schemaVersion!==9?"Retired batch":"Waiting for a connection or field lease" },
            ]} />
            {entry.error ? <Alert type="error" showIcon message={entry.error} /> : null}
            {entry.receipt&&"failureCode" in entry.receipt&&entry.receipt.failureCode?
              <Alert type="warning" showIcon message={entry.receipt.failureCode} /> : null}
            {entry.batch.operations.map((operation,index)=><Descriptions key={index} size="small" column={1} items={[
              {key:"record",label:"Record",children:"recordId" in operation?(offline.snapshot?.workspace.placeHierarchy.places.find(item=>item.placeId===operation.recordId)?.name??operation.recordId):
                "name" in operation?operation.name:"Retained operation"},
              {key:"field",label:"Field",children:"fieldKey" in operation?String(operation.fieldKey).replaceAll("_"," ").toLowerCase():
                "kind" in operation&&operation.kind==="BOULDER_CREATE"?"Geotagged Boulder":"Field action"},
              {key:"draft",label:"Device draft",children:"value" in operation?valueText(operation.value):
                "location" in operation?`${operation.location.coordinates[1].toFixed(6)}, ${operation.location.coordinates[0].toFixed(6)}`:"Saved on device"},
              {key:"result",label:"Rockdev",children:results[index]?.status?.replaceAll("_"," ")??"Waiting to send"},
            ]}/>) }
            <SavedPhotoDrafts batchId={entry.batch.batchId}/>
            {entry.batch.objects.length?<Typography.Text type="secondary">{entry.batch.objects.length} protected media objects retained on this device</Typography.Text>:null}
            {canDiscard ? <Popconfirm title="Discard this unsubmitted local batch?" onConfirm={async () => {
              try { await offline.discardBatch(entry.batch.batchId); setError(undefined); }
              catch (error) { setError(error instanceof Error ? error.message : "Could not discard local work"); }
            }}><Button danger icon={<Trash2 size={15} />}>Discard local batch</Button></Popconfirm> : null}
          </Space>,
        };
      })} />}
    </WorkspacePanel>
  </>;
}
