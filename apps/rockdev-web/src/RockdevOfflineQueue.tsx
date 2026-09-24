import { useState } from "react";
import { Alert, Button, Collapse, Descriptions, Drawer, Empty, Popconfirm, Space, Tag, Typography } from "antd";
import { ListChecks, RefreshCw, Trash2 } from "lucide-react";
import { isTerminalOfflineReceipt } from "./offline-storage.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";
import {WorkspacePanel} from './WorkspacePanel.js';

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
        return {
          key: entry.batch.batchId,
          label: <Space wrap><Typography.Text>{new Date(entry.batch.createdAt).toLocaleString()}</Typography.Text>
            <Tag>{entry.receipt?("results" in entry.receipt?
              entry.receipt.results.map(result=>result.status).join(", "):entry.receipt.stage):
              (canDiscard?"LOCAL":"AWAITING RECEIPT")}</Tag>
            <span>{entry.batch.operations.length} operations</span></Space>,
          children: <Space direction="vertical" style={{ width: "100%" }}>
            {entry.batch.schemaVersion!==8?<Alert type="warning" message="Retained work from a retired field project" description="This old batch will not be resubmitted. Its original evidence remains visible."/>:null}
            {entry.receipt&&"results" in entry.receipt?entry.receipt.results.filter(result=>
              ["STALE","REVOKED","REJECTED"].includes(result.status)).map(result=><Alert key={result.mutationId}
              type="warning" showIcon message={`${result.status}: ${result.reason??"Review this draft"}`}
              description={<><div>Current: {JSON.stringify(result.currentValue)}</div>
                <div>Your draft: {JSON.stringify(result.draftValue)}</div></>}/>):null}
            <Descriptions size="small" column={1} items={[
              { key: "id", label: "Batch", children: entry.batch.batchId },
              { key: "attempts", label: "Submission attempts", children: `${entry.attempts}${entry.earlierAttemptsUnknown ? " recorded; earlier attempts unknown" : ""}` },
              { key: "last", label: "Last attempt", children: entry.lastAttemptAt ? new Date(entry.lastAttemptAt).toLocaleString() : "None recorded" },
              { key: "retry", label: "Retry", children: terminal ? "Review result above" :
                entry.batch.schemaVersion!==8?"Retired batch":"Waiting for a connection or field lease" },
            ]} />
            {entry.error ? <Alert type="error" showIcon message={entry.error} /> : null}
            {entry.receipt&&"failureCode" in entry.receipt&&entry.receipt.failureCode?
              <Alert type="warning" showIcon message={entry.receipt.failureCode} /> : null}
            <Collapse style={{ width: "100%" }} items={[
              { key: "operations", label: "Operations", children: <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify(entry.batch.operations, null, 2)}</pre> },
              { key: "objects", label: `Protected objects (${entry.batch.objects.length})`, children: <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify(entry.batch.objects, null, 2)}</pre> },
              ...(entry.receipt ? [{ key: "receipt", label: terminal ? "Terminal receipt" : "Latest receipt", children: <pre style={{ whiteSpace: "pre-wrap" }}>{JSON.stringify(entry.receipt, null, 2)}</pre> }] : []),
            ]} />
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
