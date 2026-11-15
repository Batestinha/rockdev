import {developmentStageLabel} from './presentation-registry.js';
import { useState } from "react";
import { Alert, Button, Collapse, Descriptions, Empty, Popconfirm, Space, Tag, Typography } from "antd";
import { ListChecks, RefreshCw, Trash2 } from "lucide-react";
import { isTerminalOfflineReceipt } from "./offline-storage.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";
import {SavedPhotoDrafts} from "./SavedPhotoDrafts.js";
import {WorkspacePanel} from './WorkspacePanel.js';
import {useLanguage} from './language.js';
import {isRockdevOfflineApproachOperation} from '@topomare/rockdev-contracts';
import {ApproachRecoveryReview} from './ApproachRecoveryReview.js';

function valueText(value:unknown,t:(english:string)=>string):string{
  if(value===null)return t("Cleared");
  if(typeof value==="string"||typeof value==="number"||typeof value==="boolean")return String(value);
  if(value&&typeof value==="object"&&"key" in value&&typeof value.key==="string")return value.key.replaceAll("_"," ").toLowerCase();
  if(value&&typeof value==="object"){
    const draft=value as {location?:{coordinates?:unknown};lifecycle?:unknown;archiveState?:unknown;positionSource?:unknown};
    const coordinates=draft.location?.coordinates;
    if(Array.isArray(coordinates)&&coordinates.length===2&&coordinates.every(number=>typeof number==="number"&&Number.isFinite(number)))
      return `${coordinates[1].toFixed(6)}, ${coordinates[0].toFixed(6)}${typeof draft.positionSource==="string"?` (${draft.positionSource.toLowerCase()})`:""}`;
    if(typeof draft.lifecycle==="string")return t(developmentStageLabel(draft.lifecycle));
    if(typeof draft.archiveState==="string")return t(draft.archiveState==="ARCHIVED"?"Archived":"Active");
  }
  return t("Structured draft value");
}
function recovery(status:string,t:(english:string)=>string):string{
  if(status==="STALE")return t("Compare both values. Retry the saved value against the current revision, or edit the record online.");
  if(status==="REVOKED")return t("Restore your Rockdev grant before retrying. This draft remains on the device.");
  if(status==="REJECTED")return t("Open the record online and correct this draft. Its saved copy is retained.");
  return t("The field is being edited. Rockdev will retry when it is available.");
}

/** Opens the queue as its own panel; Back returns to Offline. */
export function RockdevOfflineQueueButton({onOpen}:{onOpen:()=>void}) {
  const {t}=useLanguage();
  return <Button icon={<ListChecks size={16} />} onClick={onOpen}>{t("Queue and receipts")}</Button>;
}

export function RockdevOfflineQueue({open,onClose}:{open:boolean;onClose:()=>void}) {
  const offline = useRockdevOffline();
  const {t,dateLocale,tm}=useLanguage();
  const [error, setError] = useState<string>();
  const [approachReview,setApproachReview]=useState<{batchId:string;operationId:string}>();
  return <>
    <WorkspacePanel title={t("Offline queue and receipts")} open={open} onClose={onClose}>
      <Typography.Paragraph>{t("Offline field drafts become saved Rockdev values only after current grants and field revisions pass the reconnection checks.")}</Typography.Paragraph>
      {error ? <Alert type="error" showIcon message={tm(error)} /> : null}
      <Button icon={<RefreshCw size={16} />} disabled={!offline.online || !offline.unlocked}
        loading={offline.syncing} onClick={() => void offline.sync()}>{t("Retry pending work")}</Button>
      {offline.queue.length === 0 ? <Empty description={t("No local batches or receipts.")} /> : <Collapse items={offline.queue.map((entry) => {
        const terminal = isTerminalOfflineReceipt(entry.receipt);
        const canDiscard = entry.submissionState === "NEVER_ATTEMPTED";
        const first=entry.batch.operations[0];
        const target=first&&"recordId" in first?first.recordId:undefined;
        const place=offline.snapshot?.workspace.placeHierarchy.places.find(item=>item.placeId===target);
        const title=entry.batch.schemaVersion===12?(first&&'name' in first?first.name:t('Rockdev trails')):place?.name??(first&&"kind" in first&&first.kind==="BOULDER_CREATE"?
          first.name:target?t("Record {id}",{id:target.slice(0,8)}):t("Retained field batch"));
        const results=entry.receipt&&"results" in entry.receipt?entry.receipt.results:[];
        const needsReview=results.some(result=>["STALE","REVOKED","REJECTED"].includes(result.status));
        const label=needsReview?"Needs review":results.length&&results.every(result=>result.status==="APPLIED")?
          "Saved in Rockdev":results.some(result=>result.status==="DEFERRED")?"Sending later":
          entry.receipt?"Review receipt":canDiscard?"Saved on device":"Sending";
        return {
          key: entry.batch.batchId,
          label: <Space wrap><Typography.Text>{title}</Typography.Text><Tag color={needsReview?"orange":label==="Saved in Rockdev"?"green":"blue"}>{t(label)}</Tag>
          <Typography.Text type="secondary">{new Date(entry.batch.createdAt).toLocaleString(dateLocale)}</Typography.Text></Space>,
          children: <Space direction="vertical" style={{ width: "100%" }}>
            {entry.batch.schemaVersion!==8&&entry.batch.schemaVersion!==9&&entry.batch.schemaVersion!==10&&entry.batch.schemaVersion!==11&&entry.batch.schemaVersion!==12?<Alert type="warning" message={t("Retained work from a retired field project")} description={t("This old batch will not be resubmitted. Its original evidence remains visible.")}/>:null}
            {entry.batch.schemaVersion===12?<Typography.Paragraph>{t('Open Rockdev trails to inspect or review these saved changes.')}</Typography.Paragraph>:null}
            {entry.receipt&&"results" in entry.receipt?entry.receipt.results.filter(result=>
              ["STALE","REVOKED","REJECTED"].includes(result.status)).map(result=><Alert key={"mutationId" in result?result.mutationId:result.operationId}
              type="warning" showIcon message={`${title}: ${result.reason?.replaceAll("_"," ")??t("Review this draft")}`}
              description={<><div>{t("Current")}: {valueText(result.currentValue,t)}</div>
                <div>{t("Device draft")}: {valueText(result.draftValue,t)}</div><div>{recovery(result.status,t)}</div>
                {entry.batch.schemaVersion===10&&'operationId' in result&&entry.batch.operations.some(op=>
                  op.operationId===result.operationId&&isRockdevOfflineApproachOperation(op))?
                  <Button size="small" disabled={!offline.online||!offline.unlocked} onClick={()=>setApproachReview({
                    batchId:entry.batch.batchId,operationId:result.operationId,
                  })}>{t('Compare approach draft')}</Button>:null}
                {result.status==="STALE"&&
                  ("fieldRevision" in result&&result.fieldRevision&&((entry.batch.schemaVersion===8&&"mutationId" in result)||
                    ((entry.batch.schemaVersion===9||entry.batch.schemaVersion===10)&&"operationId" in result))||
                    (entry.batch.schemaVersion===9||entry.batch.schemaVersion===10)&&"operationId" in result&&entry.batch.operations.some(operation=>
                      operation.operationId===result.operationId&&["BOULDER_POSITION","PLACE_TRANSITION","ARCHIVE_STATE"].includes(operation.kind)))?
                  <Popconfirm title={t("Apply this saved change over the current value?")}
                    description={t("Rockdev will refresh the compared revision and check your current grants again. The earlier draft and receipt are retained.")}
                    onConfirm={async()=>{try{if("mutationId" in result)await offline.retryStaleField(entry.batch.batchId,result.mutationId);
                      else await offline.retryStaleOperation(entry.batch.batchId,result.operationId);setError(undefined);}
                      catch(caught){setError(caught instanceof Error?caught.message:"Could not recover field draft");}}}>
                    <Button size="small" disabled={!offline.online||!offline.unlocked}>{t("Retry my saved value")}</Button>
                  </Popconfirm>:null}</>}/>):null}
            {entry.batch.schemaVersion===10?entry.batch.operations.filter(operation=>isRockdevOfflineApproachOperation(operation)&&
              !results.some(result=>'operationId' in result&&result.operationId===operation.operationId&&
                (result.status==='APPLIED'||['STALE','REVOKED','REJECTED'].includes(result.status)))).map(operation=><Alert
                key={`legacy:${operation.operationId}`} type="info" showIcon message={t('Legacy approach draft retained')}
                description={<><div>{t('This saved v10 draft will not be submitted through the retired entry-point contract.')}</div>
                  <Button size="small" disabled={!offline.online||!offline.unlocked} onClick={()=>setApproachReview({
                    batchId:entry.batch.batchId,operationId:operation.operationId,
                  })}>{t('Compare approach draft')}</Button></>}/>):null}
            <Descriptions size="small" column={1} items={[
              { key: "id", label: t("Batch"), children: entry.batch.batchId },
              { key: "attempts", label: t("Submission attempts"), children: `${entry.attempts}${entry.earlierAttemptsUnknown ? t(" recorded; earlier attempts unknown") : ""}` },
              { key: "last", label: t("Last attempt"), children: entry.lastAttemptAt ? new Date(entry.lastAttemptAt).toLocaleString(dateLocale) : t("None recorded") },
              { key: "retry", label: t("Retry"), children: t(terminal ? "Review result above" :
                entry.batch.schemaVersion!==8&&entry.batch.schemaVersion!==9&&entry.batch.schemaVersion!==10&&entry.batch.schemaVersion!==11&&entry.batch.schemaVersion!==12?"Retired batch":"Waiting for a connection or field lease") },
            ]} />
            {entry.error ? <Alert type="error" showIcon message={entry.error} /> : null}
            {entry.receipt&&"failureCode" in entry.receipt&&entry.receipt.failureCode?
              <Alert type="warning" showIcon message={entry.receipt.failureCode} /> : null}
            {entry.batch.operations.map((operation,index)=><Descriptions key={index} size="small" column={1} items={[
              {key:"record",label:t("Record"),children:"recordId" in operation?(offline.snapshot?.workspace.placeHierarchy.places.find(item=>item.placeId===operation.recordId)?.name??operation.recordId):
                "name" in operation?operation.name:t("Retained operation")},
              {key:"field",label:t("Field"),children:"fieldKey" in operation?t(String(operation.fieldKey).replaceAll("_"," ").toLowerCase()):
                t(("kind" in operation&&operation.kind==="BOULDER_CREATE")?"Geotagged Boulder":"Field action")},
              {key:"draft",label:t("Device draft"),children:"value" in operation?valueText(operation.value,t):
                "location" in operation?`${operation.location.coordinates[1].toFixed(6)}, ${operation.location.coordinates[0].toFixed(6)}`:t("Saved on device")},
              {key:"result",label:t("Rockdev"),children:t(results[index]?.status?.replaceAll("_"," ")??"Waiting to send")},
            ]}/>) }
            <SavedPhotoDrafts batchId={entry.batch.batchId}/>
            {entry.batch.objects.length?<Typography.Text type="secondary">{t("{count} protected media objects retained on this device",{count:entry.batch.objects.length})}</Typography.Text>:null}
            {canDiscard ? <Popconfirm title={t("Discard this unsubmitted local batch?")} onConfirm={async () => {
              try { await offline.discardBatch(entry.batch.batchId); setError(undefined); }
              catch (error) { setError(error instanceof Error ? error.message : "Could not discard local work"); }
            }}><Button danger icon={<Trash2 size={15} />}>{t("Discard local batch")}</Button></Popconfirm> : null}
          </Space>,
        };
      })} />}
    </WorkspacePanel>
    {approachReview?<ApproachRecoveryReview {...approachReview} onClose={()=>setApproachReview(undefined)}/>:null}
  </>;
}
