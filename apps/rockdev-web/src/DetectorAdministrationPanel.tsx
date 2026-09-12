import {
  RockdevDetectorSourceV2RegistrationRequestSchema,
  type RockdevActor, type RockdevDetectorSourceV2RegistrationRequest,
  type RockdevDetectorSourceV3View, type RockdevDetectorRunV3View,
  type RockdevDetectorModelV3View, type RockdevDetectorSnapshotV3View,
  type RockdevDetectorAutoCreationRequest,
} from "@topomare/rockdev-contracts";
import { Alert, Button, Card, Collapse, Descriptions, Input, List, Modal, Space, Tabs, Tag, Typography } from "antd";
import { useEffect, useRef, useState } from "react";
import { continueDetectorRun, listDetectorModels, listDetectorRuns, listDetectorSnapshots,
  listDetectorSources, registerDetectorSource } from "./detector-administration-api.js";

const date = (value: string) => new Date(value).toLocaleString();
const actor = (value: RockdevActor) => value.kind === "SERVICE" ? value.name : `Platform user ${value.subject}`;
const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
const message = (error: unknown) => error instanceof Error ? error.message : "Detector administration is unavailable";
type Page = "sources" | "runs" | "models" | "snapshots";
export type DetectorAreaSelection = { placeId: string; name: string };

export function DetectorAdministrationPanel({ area, onArea, onSource, reloadVersion, onChanged }: {
  area: DetectorAreaSelection | undefined;
  onArea: (area: DetectorAreaSelection | undefined) => void;
  onSource: (source: RockdevDetectorSourceV3View) => void;
  reloadVersion: number;
  onChanged: () => void;
}) {
  const [page, setPage] = useState<Page>("sources");
  const [cursor, setCursor] = useState<string>();
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [sources, setSources] = useState<RockdevDetectorSourceV3View[]>([]);
  const [runs, setRuns] = useState<RockdevDetectorRunV3View[]>([]);
  const [models, setModels] = useState<RockdevDetectorModelV3View[]>([]);
  const [snapshots, setSnapshots] = useState<RockdevDetectorSnapshotV3View[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [sourceRequest, setSourceRequest] = useState<RockdevDetectorSourceV2RegistrationRequest>();
  const fileSelection = useRef(0);
  const [continuation, setContinuation] = useState<{ run: RockdevDetectorRunV3View; request?: RockdevDetectorAutoCreationRequest }>();
  const [reason, setReason] = useState("");
  const [actionError, setActionError] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    const query = area ? { areaPlaceId: area.placeId } : {};
    setLoading(true); setError(undefined); setNextCursor(null);
    setSources([]); setRuns([]); setModels([]); setSnapshots([]);
    void (async () => {
      try {
        if (page === "sources") {
          const result = await listDetectorSources({ ...query, beforeSourceId: cursor }, controller.signal);
          if (!controller.signal.aborted) { setSources(result.sources); setNextCursor(result.nextSourceId); }
        } else if (page === "runs") {
          const result = await listDetectorRuns({ ...query, beforeJobId: cursor }, controller.signal);
          if (!controller.signal.aborted) { setRuns(result.runs); setNextCursor(result.nextJobId); }
        } else if (page === "models") {
          const result = await listDetectorModels({ ...query, beforeReceiptId: cursor }, controller.signal);
          if (!controller.signal.aborted) { setModels(result.models); setNextCursor(result.nextReceiptId); }
        } else {
          const result = await listDetectorSnapshots({ ...query, beforeSnapshotId: cursor }, controller.signal);
          if (!controller.signal.aborted) { setSnapshots(result.snapshots); setNextCursor(result.nextSnapshotId); }
        }
      } catch (caught) { if (!controller.signal.aborted) setError(message(caught)); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [area?.placeId, page, cursor, reloadVersion]);

  const chooseArea = (source: RockdevDetectorSourceV3View) => {
    setCursor(undefined); onArea({ placeId: source.areaPlaceId, name: source.areaName });
  };
  const readSource = async (file: File | undefined) => {
    const selection = ++fileSelection.current;
    setSourceRequest(undefined); setActionError(undefined);
    if (!file) return;
    try {
      if (file.size > 65_536) throw new Error("Source registration files must be no larger than 64 KiB");
      const request = RockdevDetectorSourceV2RegistrationRequestSchema.parse(JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())));
      if (selection === fileSelection.current) setSourceRequest(request);
    } catch (caught) { if (selection === fileSelection.current) setActionError(message(caught)); }
  };
  const registerSource = async () => {
    if (!sourceRequest || busy) return;
    setBusy(true); setActionError(undefined);
    try {
      const result = await registerDetectorSource(sourceRequest);
      setNotice(result.replayed ? "This reviewed source was already registered." : "Reviewed source registered.");
      setSourceRequest(undefined); setCursor(undefined); onChanged();
    } catch (caught) { setActionError(message(caught)); }
    finally { setBusy(false); }
  };
  const continueRun = async () => {
    if (!continuation?.run.runId || busy || !reason.trim()) return;
    const request = continuation.request ?? { mutationId: crypto.randomUUID(), reason: reason.trim() };
    setContinuation({ ...continuation, request }); setBusy(true); setActionError(undefined);
    try {
      const result = await continueDetectorRun(continuation.run.runId, request);
      setNotice(`${result.createdSectorIds.length} Sectors created; ${result.suppressedCount} candidates suppressed; ${result.remainingCount} candidates remain.`);
      setContinuation(undefined); onChanged();
    } catch (caught) { setActionError(message(caught)); }
    finally { setBusy(false); }
  };

  return <Card size="small" title="Detector sources and monitoring">
    <Space direction="vertical" className="site-detail-stack">
      <Space wrap>
        <Typography.Text>{area ? area.name : "All Areas"}</Typography.Text>
        {area ? <Button size="small" onClick={() => { setCursor(undefined); onArea(undefined); }}>All Areas</Button> : null}
        <Button size="small" disabled={loading} onClick={onChanged}>Refresh</Button>
      </Space>
      {error ? <Alert type="error" showIcon message={error} /> : null}
      {notice ? <Alert type="success" showIcon message={notice} closable onClose={() => setNotice(undefined)} /> : null}
      <Tabs activeKey={page} onChange={value => { setCursor(undefined); setPage(value as Page); }} items={[
        { key: "sources", label: "Sources" }, { key: "runs", label: "Runs" },
        { key: "snapshots", label: "Training snapshots" }, { key: "models", label: "Models" },
      ]} />
      {page === "sources" ? <>
        <Collapse size="small" items={[{ key: "register", label: "Register a reviewed source", children: <Space direction="vertical" className="site-detail-stack">
          <Typography.Text>Choose the reviewed registration file for an Area. The terrain, land boundary and access files must already be prepared for the worker.</Typography.Text>
          <input type="file" accept="application/json,.json" aria-label="Reviewed source registration file" disabled={busy || Boolean(sourceRequest)}
            onChange={event => { void readSource(event.target.files?.[0]); event.target.value = ""; }} />
          {sourceRequest ? <>
            <Descriptions size="small" column={1} items={[
              { key: "area", label: "Area", children: `${sourceRequest.source.areaPlaceId} · geometry revision ${sourceRequest.source.areaGeometryRevision}` },
              { key: "release", label: "Source release", children: sourceRequest.source.sourceReleaseId },
              { key: "approval", label: "Reviewed at", children: date(sourceRequest.source.approvedAt) },
              { key: "artifacts", label: "Artifacts", children: sourceRequest.source.artifacts.map(item => <div key={item.kind}>{item.fileName} · {item.byteSize.toLocaleString()} bytes</div>) },
            ]} />
            <Space><Button type="primary" loading={busy} onClick={() => void registerSource()}>Register this source</Button>
              <Button disabled={busy} onClick={() => setSourceRequest(undefined)}>Discard selection</Button></Space>
          </> : null}
          {actionError && !continuation ? <Alert type="error" message={actionError} /> : null}
        </Space> }]} />
        <List loading={loading} dataSource={sources} locale={{ emptyText: "No current-format sources registered" }} renderItem={source =>
          <List.Item key={source.sourceRegistrationId} actions={[
            <Button key="area" size="small" onClick={() => chooseArea(source)}>Inspect Area</Button>,
            <Button key="use" size="small" disabled={!source.current || !source.approvedAt || source.artifacts.length !== 4}
              onClick={() => { chooseArea(source); onSource(source); }}>Use for profile</Button>,
          ]}>
            <List.Item.Meta title={<Space wrap>{source.areaName}<Tag color={source.current ? "green" : "default"}>{source.current ? "Current" : "Superseded"}</Tag></Space>}
              description={<Space direction="vertical" className="site-detail-stack">
                <Typography.Text>{source.provider} · {source.dataset} · geometry revision {source.areaGeometryRevision}</Typography.Text>
                <Typography.Text type="secondary">Registered {date(source.registeredAt)} · {actor(source.registeredBy)}</Typography.Text>
                <Collapse size="small" items={[{ key: "details", label: "Source details", children: <>
                  <Typography.Paragraph>Release {source.sourceReleaseId}</Typography.Paragraph>
                  <Typography.Text code copyable>{source.manifestSha256}</Typography.Text>
                  {source.artifacts.map(item => <Typography.Paragraph key={item.kind}>{item.fileName} · {item.byteSize.toLocaleString()} bytes</Typography.Paragraph>)}
                </> }]} />
              </Space>} />
          </List.Item>} />
      </> : page === "runs" ? <List loading={loading} dataSource={runs} locale={{ emptyText: "No detector jobs" }} renderItem={run =>
        <List.Item key={run.jobId} actions={run.canContinue ? [<Button key="continue" onClick={() => { setReason(""); setActionError(undefined); setContinuation({ run }); }}>Create next batch</Button>] : []}>
          <List.Item.Meta title={<Space wrap>{run.areaName} · {run.profileName}<Tag color={run.state === "FAILED" ? "red" : "blue"}>{run.mode} · {run.state}</Tag></Space>}
            description={<Space direction="vertical" className="site-detail-stack">
              <Typography.Text>{run.counts.candidates} candidates · {run.counts.passing} pass · {run.counts.created} Sectors created · {run.counts.suppressed} suppressed · {run.counts.remaining} awaiting a decision</Typography.Text>
              <Typography.Text type="secondary">Updated {date(run.statusAt)} · queued by {actor(run.queuedBy)}</Typography.Text>
              {run.failureCode ? <Alert type="error" message={run.failureCode} /> : null}
              <Collapse size="small" items={[{ key: "details", label: "Run details", children: <Descriptions size="small" column={1} items={[
                { key: "job", label: "Job", children: run.jobId }, { key: "run", label: "Run", children: run.runId ?? "Waiting for a result" },
                { key: "source", label: "Source release", children: run.sourceReleaseId }, { key: "model", label: "CNN model", children: run.modelVersion ?? "No CNN selected" },
                { key: "receipt", label: "Receipt", children: run.receiptSha256 ?? "No receipt yet" },
              ]} /> }]} />
            </Space>} />
        </List.Item>} /> : page === "snapshots" ? <List loading={loading} dataSource={snapshots} locale={{ emptyText: "No current training snapshots" }} renderItem={snapshot =>
        <List.Item key={snapshot.snapshotId}><List.Item.Meta title={<Space wrap>{snapshot.areaName}<Tag>{snapshot.stale ? "Stale" : snapshot.modelVersion ? "Trained" : snapshot.ready ? "Ready to train" : "More examples required"}</Tag></Space>}
          description={<Space direction="vertical"><Typography.Text>{snapshot.examples} examples · {snapshot.positive} positive · {snapshot.negative} negative · {snapshot.manualBoulders} manual Boulders</Typography.Text>
            <Typography.Text type="secondary">Cutoff {date(snapshot.cutoffAt)} · {actor(snapshot.createdBy)}</Typography.Text>
            <Typography.Text code copyable>{snapshot.snapshotId}</Typography.Text></Space>} /></List.Item>} />
        : <List loading={loading} dataSource={models} locale={{ emptyText: "No current CNN releases" }} renderItem={model =>
          <List.Item key={model.receiptId}><List.Item.Meta title={<Space wrap>{model.areaName} · {model.modelVersion}<Tag color={model.state === "ACTIVE" ? "green" : "default"}>{model.state}</Tag></Space>}
            description={<Space direction="vertical" className="site-detail-stack">
              <Typography.Text>{model.examples} training examples · {model.predictedPositives} predicted positives · {percent(model.precision)} holdout precision</Typography.Text>
              <Typography.Text>{model.activation ? `Activated ${date(model.activation.activatedAt)} by ${actor(model.activation.actor)}` : "Requires an independent shadow run with at least 100 predicted positives and 75% precision."}</Typography.Text>
              <Collapse size="small" items={[{ key: "details", label: "Model details", children: <Descriptions size="small" column={1} items={[
                { key: "model", label: "Model digest", children: model.modelSha256 }, { key: "snapshot", label: "Snapshot", children: model.snapshotId },
                { key: "receipt", label: "Training receipt", children: model.receiptId }, { key: "shadow", label: "Activation shadow run", children: model.activation?.shadowRunId ?? "None" },
              ]} /> }]} />
            </Space>} /></List.Item>} />}
      <Space><Button disabled={!cursor || loading} onClick={() => setCursor(undefined)}>Newest</Button>
        <Button disabled={!nextCursor || loading} onClick={() => { if (nextCursor) setCursor(nextCursor); }}>Older</Button></Space>
    </Space>
    <Modal open={Boolean(continuation)} title="Create the next Sector batch" okText={continuation?.request ? "Retry the same batch" : "Create up to 100 Sectors"}
      confirmLoading={busy} okButtonProps={{ disabled: !reason.trim() }} cancelButtonProps={{ disabled: busy }}
      onOk={() => void continueRun()} onCancel={() => { if (!busy) setContinuation(undefined); }}>
      <Typography.Paragraph>Continue {continuation?.run.profileName} in {continuation?.run.areaName}. Current model, Area and suppression checks apply to every candidate.</Typography.Paragraph>
      <Input.TextArea aria-label="Reason for continuing creation" value={reason} disabled={busy || Boolean(continuation?.request)} maxLength={2000}
        onChange={event => setReason(event.target.value)} />
      {actionError ? <Alert type="error" showIcon message={actionError} /> : null}
    </Modal>
  </Card>;
}
