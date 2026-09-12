import type { RockdevActor, RockdevDetectorGenerationProfile, RockdevTuningCycleSummary,
  RockdevTuningHistory, RockdevTuningHistoryQuery, RockdevTuningPolicyRequest, RockdevTuningStatus } from "@topomare/rockdev-contracts";
import { Alert, Button, Card, Collapse, Descriptions, Input, Progress, Space, Table, Tag, Typography } from "antd";
import { Pause, Play, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DetectorGenerationApiError, loadTuningHistory, loadTuningStatus, reviseTuningPolicy } from "./detector-generation-api.js";

const actorName = (actor: RockdevActor) => actor.kind === "SERVICE" ? actor.name : `Platform user ${actor.subject}`;
const date = (value: string) => new Date(value).toLocaleString();
const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
const human = (value: string) => value.replace(/_/gu, " ").replace(/([a-z])([A-Z])/gu, "$1 $2").replace(/\./gu, " · ");
const reasons: Record<string, string> = {
  POLICY_PAUSED: "Tuning is paused for this Area.", BASELINE_NOT_ACTIVE: "This profile is no longer the active baseline.",
  CYCLE_IN_PROGRESS: "A tuning cycle is in progress.", CUTOFF_REQUIRED: "The current workspace migration must finish before tuning can start.",
  CURRENT_PROFILE_SOURCE_REQUIRED: "Activate a profile for the current Area geometry and approved source.",
  SOURCE_COVERAGE_REQUIRED: "Waiting for source coverage to be indexed.", SOURCE_COVERAGE_STALE: "Source coverage needs to be refreshed.",
  INSUFFICIENT_NEW_EVIDENCE: "At least 30 new eligible observations are required after the previous cycle.",
  CADENCE_NOT_ELAPSED: "Seven days must pass after the previous decision.",
  STALE_BASIS: "The policy, active profile, geometry, source or observations changed during the cycle.",
  FROZEN_BASIS_CHANGED: "The frozen evidence or baseline changed during the search.",
  NO_STRICT_IMPROVEMENT: "The challenger did not improve the required detection counts.",
  CONFUSION_COUNTS_REGRESSED: "The challenger lost true positives or added errors.", PRECISION_REGRESSED: "Precision decreased.",
  CONFIDENCE_NOT_ESTABLISHED: "The confidence bound did not establish an improvement.",
  CANDIDATE_COUNT_EXCEEDED: "The challenger exceeded the full-Area candidate limit.",
  SHADOW_FAILED: "A paired shadow run failed or was cancelled.", SHADOW_INTEGRITY_FAILED: "A shadow result failed integrity checks.",
  HOLDOUT_EVALUATION_FAILED: "The holdout evaluation could not complete.", NO_CHANGE: "The search retained the incumbent configuration.",
};
const explain = (code: string) => reasons[code] ?? human(code).toLowerCase();
const errorMessage = (error: unknown) => error instanceof DetectorGenerationApiError && error.status === 503
  ? "Tuning is not enabled in this deployment." : error instanceof DetectorGenerationApiError && [401, 403].includes(error.status)
    ? "Detector administration access is unavailable. Refresh after signing in." : error instanceof Error ? error.message : "Tuning is unavailable.";

function CycleDetails({ cycle }: { cycle: RockdevTuningCycleSummary }) {
  const holdout = cycle.holdout;
  return <Space direction="vertical" className="detector-tuning-stack">
    <Space wrap><Tag color={cycle.state === "ACTIVATED" ? "green" : cycle.state === "FAILED" ? "red" : "blue"}>{human(cycle.state)}</Tag>
      <Typography.Text type="secondary">Updated {date(cycle.updatedAt)}</Typography.Text></Space>
    {cycle.state === "RUNNING" ? <Progress percent={Math.round(cycle.completedTrials / 64 * 100)}
      format={() => `${cycle.completedTrials} / 64 trials`} /> : null}
    {cycle.state === "VALIDATING" ? <Typography.Paragraph>Waiting for the paired full-Area shadow runs and holdout decision.</Typography.Paragraph> : null}
    {cycle.decision?.reasons.length ? <Alert type={cycle.state === "FAILED" ? "error" : "info"} showIcon
      message={cycle.decision.reasons.map(explain).join(" ")} /> : null}
    {holdout ? <>
      <Table size="small" rowKey="name" pagination={false} scroll={{ x: 700 }}
        dataSource={[
          { name: "Baseline", ...holdout.incumbent, candidates: holdout.incumbentCandidateCount },
          { name: "Challenger", ...holdout.challenger, candidates: holdout.challengerCandidateCount },
        ]} columns={[
          { title: "Holdout", dataIndex: "name" }, ...(["tp", "fp", "fn", "tn"] as const).map(key => ({ title: key.toUpperCase(), dataIndex: key })),
          { title: "Precision", dataIndex: "precision", render: percent },
          { title: "Balanced accuracy", dataIndex: "balancedAccuracy", render: percent },
          { title: "Full-Area candidates", dataIndex: "candidates" },
        ]} />
      <Typography.Text type="secondary">TP: detected positives; FP: detections at reviewed absences; FN: missed positives; TN: unmatched reviewed absences.</Typography.Text>
      <Descriptions size="small" column={1} items={[
        { key: "confidence", label: "95% lower confidence bound", children: `${holdout.confidenceLowerBound95 > 0 ? "+" : ""}${(holdout.confidenceLowerBound95 * 100).toFixed(2)} percentage points in balanced accuracy` },
        { key: "bootstrap", label: "Paired spatial bootstrap", children: `${holdout.bootstrapSamples.toLocaleString()} samples` },
        { key: "limit", label: "Challenger candidate limit", children: holdout.candidateLimit },
      ]} />
    </> : null}
    <Collapse size="small" items={[
      { key: "parameters", label: `Parameter changes (${cycle.parameterChanges.length})`, children: <Table size="small" rowKey="path"
        pagination={false} dataSource={cycle.parameterChanges} locale={{ emptyText: "No selected parameter changes" }} columns={[
          { title: "Parameter", dataIndex: "path", render: human },
          { title: "Baseline", dataIndex: "baseline", render: value => value === null ? "Disabled" : value },
          { title: "Challenger", dataIndex: "challenger", render: value => value === null ? "Disabled" : value },
        ]} /> },
      { key: "provenance", label: "Actor and image provenance", children: <Descriptions size="small" column={1} items={[
        { key: "job", label: "Cycle", children: cycle.jobId },
        { key: "actor", label: "Started by", children: actorName(cycle.actor) },
        { key: "image", label: "Worker image", children: <Typography.Text code copyable>{cycle.imageDigest}</Typography.Text> },
        { key: "snapshot", label: "Evidence snapshot", children: <Typography.Text code copyable>{cycle.snapshotSha256}</Typography.Text> },
        { key: "incumbent", label: "Baseline profile", children: cycle.incumbentProfileId },
        { key: "challenger", label: "Challenger profile", children: cycle.challengerProfileId ?? "No challenger" },
        ...(cycle.decision ? [{ key: "decision", label: "Decision", children: `${date(cycle.decision.decidedAt)} · ${actorName(cycle.decision.actor)} · ${cycle.decision.decisionId}` }] : []),
      ]} /> },
    ]} />
  </Space>;
}

export function DetectorTuningPanel({ profile, onProfile, onPolicyChanged }: {
  profile: RockdevDetectorGenerationProfile; onProfile: (profileId: string) => void; onPolicyChanged: () => void;
}) {
  const [status, setStatus] = useState<RockdevTuningStatus>();
  const [history, setHistory] = useState<RockdevTuningHistory>();
  const [error, setError] = useState<string>();
  const [historyError, setHistoryError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<RockdevTuningPolicyRequest>();
  const lifecycle = useRef<AbortController | null>(null), historySequence = useRef(0), statusSequence = useRef(0);
  const historyQuery = useRef<RockdevTuningHistoryQuery>({});

  const refreshStatus = async (signal: AbortSignal) => {
    const sequence = ++statusSequence.current;
    try {
      const result = await loadTuningStatus(profile.profileId, signal);
      if (result.areaPlaceId !== profile.areaPlaceId) throw new Error("Tuning response belongs to another Area");
      if (!signal.aborted && sequence === statusSequence.current) { setStatus(result); setError(undefined); }
    } catch (caught) { if (!signal.aborted && sequence === statusSequence.current) throw caught; }
  };
  const refreshHistory = async (query: RockdevTuningHistoryQuery = historyQuery.current) => {
    const signal = lifecycle.current?.signal; if (!signal) return;
    const sequence = ++historySequence.current;
    try {
      const result = await loadTuningHistory(profile.profileId, query, signal);
      if (result.areaPlaceId !== profile.areaPlaceId) throw new Error("Tuning history belongs to another Area");
      if (!signal.aborted && sequence === historySequence.current) { historyQuery.current = query; setHistory(result); setHistoryError(undefined); }
    } catch (caught) { if (!signal.aborted && sequence === historySequence.current) setHistoryError(errorMessage(caught)); }
  };
  useEffect(() => {
    const controller = new AbortController(); lifecycle.current = controller;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      let retry = true;
      try { await refreshStatus(controller.signal); }
      catch (caught) {
        if (!controller.signal.aborted) {
          setError(errorMessage(caught)); setStatus(undefined);
          if (caught instanceof DetectorGenerationApiError && [401, 403].includes(caught.status)) setHistory(undefined);
        }
        retry = !(caught instanceof DetectorGenerationApiError && [401, 403, 503].includes(caught.status));
      }
      if (retry && !controller.signal.aborted) timer = setTimeout(() => void poll(), 10_000);
    };
    void poll(); void refreshHistory({});
    return () => { controller.abort(); clearTimeout(timer); };
  }, [profile.profileId]);

  const refresh = async () => {
    const signal = lifecycle.current?.signal; if (!signal) return;
    try { await refreshStatus(signal); } catch (caught) { if (!signal.aborted) { setError(errorMessage(caught)); setStatus(undefined); } }
    await refreshHistory({});
  };
  const submit = async () => {
    const signal = lifecycle.current?.signal;
    if (!signal || busy || !status) return;
    const request = pending ?? { mutationId: crypto.randomUUID(), expectedRevision: status.policy?.revision ?? 0,
      expectedActivationRevision: status.activationRevision, enabled: !status.policy?.enabled, reason: reason.trim() };
    setPending(request); setBusy(true); setNotice(undefined);
    try {
      await reviseTuningPolicy(profile.profileId, request, signal);
      if (signal.aborted) return;
      setPending(undefined); setReason(""); setNotice(request.enabled ? "Tuning enabled for this Area." : "Tuning paused for this Area.");
      onPolicyChanged(); await refresh();
    } catch (caught) {
      if (signal.aborted) return;
      // A known conflict is never retried with refreshed revisions. An uncertain
      // network/server result retains the exact mutation for an explicit retry.
      if (caught instanceof DetectorGenerationApiError && caught.status >= 400 && caught.status < 500 && ![408, 429].includes(caught.status)) {
        setPending(undefined);
        await refresh();
        setNotice(caught.status === 409 ? "The activation or policy changed. Review the current state before submitting again." : errorMessage(caught));
      } else setNotice("The policy response was not confirmed. Retry to recover the same change.");
    } finally { if (!signal.aborted) setBusy(false); }
  };
  const ready = status?.readiness;
  const blocked = [...new Set([...(status?.blockedReasons ?? []), ...(ready?.reasons ?? [])])];
  return <Space direction="vertical" className="detector-tuning-stack">
    <Space wrap><Typography.Title level={4}>Tuning · {profile.name}</Typography.Title>
      <Button size="small" icon={<RefreshCw size={14} />} disabled={busy} onClick={() => void refresh()}>Refresh</Button></Space>
    {error ? <Alert type="warning" showIcon message={error} /> : null}
    {notice ? <Alert type="info" showIcon message={notice} /> : null}
    {status ? <>
      <Card size="small" title={<Space>Area policy<Tag color={status.policy?.enabled ? "green" : "default"}>{status.policy?.enabled ? "Enabled" : "Paused"}</Tag></Space>}>
        <Space direction="vertical" className="detector-tuning-stack">
          <Typography.Paragraph>Tuning searches for a better terrain configuration. Activation requires an independent paired holdout comparison. A manual profile activation pauses tuning.</Typography.Paragraph>
          {status.activeProfileId && status.activeProfileId !== profile.profileId ? <Button onClick={() => onProfile(status.activeProfileId!)}>View active baseline</Button> : null}
          <Input.TextArea aria-label="Reason for tuning policy change" placeholder="Reason for enabling or pausing tuning" maxLength={2000}
            value={reason} disabled={busy || Boolean(pending)} onChange={event => setReason(event.target.value)} />
          <Button type="primary" icon={status.policy?.enabled ? <Pause size={14} /> : <Play size={14} />} loading={busy}
            disabled={Boolean(error) || (!pending && (!reason.trim() || (!status.policy?.enabled && status.activeProfileId !== profile.profileId)))}
            onClick={() => void submit()}>{pending ? "Retry the same change" : status.policy?.enabled ? "Pause tuning" : "Enable tuning"}</Button>
          {status.policy ? <Typography.Text type="secondary">Revision {status.policy.revision} · {date(status.policy.createdAt)} · {actorName(status.policy.actor)} · {status.policy.reason}</Typography.Text> : null}
        </Space>
      </Card>
      <Card size="small" title="Readiness">
        {ready ? <>
          <Table size="small" pagination={false} rowKey="scope" scroll={{ x: 600 }} dataSource={[
            { scope: "All eligible observations", positive: ready.positive, negative: ready.negative, minimum: "120 total; 30 of each class" },
            { scope: "Training", positive: ready.trainingPositive, negative: ready.trainingNegative, minimum: "20 of each class" },
            { scope: "Holdout", positive: ready.holdoutPositive, negative: ready.holdoutNegative, minimum: "10 of each class; 3 spatial blocks" },
          ]} columns={[{ title: "Evidence", dataIndex: "scope" }, { title: "Positive", dataIndex: "positive" }, { title: "Negative", dataIndex: "negative" }, { title: "Required", dataIndex: "minimum" }]} />
          <Typography.Paragraph>{ready.holdoutBlocks} holdout blocks · {ready.newIdentities} new observations since the preceding snapshot.
            {ready.nextEligibleAt ? ` Next cadence date: ${date(ready.nextEligibleAt)}.` : ""}</Typography.Paragraph>
        </> : <Typography.Paragraph>Evidence counts will appear when the active source is ready.</Typography.Paragraph>}
        {blocked.length ? <ul>{blocked.map(code => <li key={code}>{explain(code)}</li>)}</ul> : <Tag color="green">Ready for a tuning cycle</Tag>}
      </Card>
      <Card size="small" title="Current cycle">{status.currentCycle ? <CycleDetails cycle={status.currentCycle} /> : "No cycle has started for this Area."}</Card>
    </> : !error ? <Card loading /> : null}
    {historyError ? <Alert type="warning" showIcon message={historyError} /> : null}
    {history ? <>
      <Card size="small" title="Cycle history">
        <Collapse size="small" items={history.cycles.map(cycle => ({ key: cycle.jobId, label: `${date(cycle.createdAt)} · ${human(cycle.state)}`, children: <CycleDetails cycle={cycle} /> }))} />
        {!history.cycles.length ? <Typography.Text>No cycles in this page.</Typography.Text> : null}
        <Space wrap><Button disabled={!history.nextJobId} onClick={() => void refreshHistory({ ...historyQuery.current, beforeJobId: history.nextJobId! })}>Older cycles</Button>
          <Button disabled={!historyQuery.current.beforeJobId} onClick={() => void refreshHistory({ beforeActivationRevision: historyQuery.current.beforeActivationRevision })}>Latest cycles</Button></Space>
      </Card>
      <Card size="small" title="Activation and reversion history">
        <Table size="small" rowKey="activationId" pagination={false} scroll={{ x: 650 }} dataSource={history.activations} columns={[
          { title: "Revision", dataIndex: "activationRevision" }, { title: "When", dataIndex: "activatedAt", render: date },
          { title: "Activated profile", dataIndex: "profileId", render: id => <Button type="link" size="small" onClick={() => onProfile(id)}>{id}</Button> },
          { title: "Previous profile", dataIndex: "previousProfileId", render: id => id ?? "Initial activation" },
          { title: "Actor", dataIndex: "activatedBy", render: actorName }, { title: "Reason", dataIndex: "reason" },
        ]} />
        <Space wrap><Button disabled={!history.nextActivationRevision} onClick={() => void refreshHistory({ ...historyQuery.current, beforeActivationRevision: history.nextActivationRevision! })}>Older activations</Button>
          <Button disabled={!historyQuery.current.beforeActivationRevision} onClick={() => void refreshHistory({ beforeJobId: historyQuery.current.beforeJobId })}>Latest activations</Button></Space>
      </Card>
    </> : null}
  </Space>;
}
