import type {
  RockdevDetectorCandidateMapItem,
  RockdevDetectorSourceView,
  RockdevDetectorStatusResponse,
} from "@topomare/rockdev-contracts";
import { Alert, Button, Input, Progress, Select, Space, Tag, Typography } from "antd";
import { Camera, Crosshair, LocateFixed, Navigation } from "lucide-react";
import { useEffect, useState } from "react";
import {
  approveDetectorSource,
  loadDetectorSources,
  loadDetectorStatus,
  submitDetectorCorrection,
  submitDetectorReviewV2,
  uploadDetectorEvidence,
} from "./detector-review-api.js";
import {
  DETECTOR_STATE_PRESENTATION,
  decisiveReviewInputError,
  decisiveReviewRequest,
  detectorCandidateIsReviewable,
  detectorGpsFailureMessage,
  detectorGpsFix,
  type DetectorGpsFix,
} from "./detector-review-policy.js";
import { photoDeclaration } from "./media-api.js";

const statusColors: Record<RockdevDetectorCandidateMapItem["status"], string> = {
  UNREVIEWED: "gold",
  CONFIRMED: "green",
  NEGATIVE: "default",
  MODEL_PREDICTED: "blue",
  CLIFF_CONTEXT: "red",
  TALUS_CONTEXT: "orange",
};

function progressPercent(value: number, target: number): number {
  return Math.min(100, Math.round(value / target * 100));
}

function StatusSummary({ status }: { status: RockdevDetectorStatusResponse }) {
  const presentation = DETECTOR_STATE_PRESENTATION[status.state];
  return (
    <Space direction="vertical" size={4} className="site-detail-stack">
      <Space wrap size="small">
        <Tag color={presentation.color}>{presentation.label}</Tag>
        {status.activeModelVersion ? <Tag>{status.activeModelVersion}</Tag> : null}
      </Space>
      <Typography.Text type="secondary">{presentation.detail}</Typography.Text>
      {status.state === "FAILED" && status.failure ? (
        <Alert type="error" showIcon message={status.failure.code} />
      ) : null}
      <div className="detector-gate-row">
        <Typography.Text>
          Labels · {status.counts.resolved}/300 · {status.counts.positive}/60 positive · {status.counts.negative}/60 negative
        </Typography.Text>
        <Progress
          size="small"
          showInfo={false}
          percent={Math.min(
            progressPercent(status.counts.resolved, 300),
            progressPercent(status.counts.positive, 60),
            progressPercent(status.counts.negative, 60),
          )}
        />
      </div>
      <div className="detector-gate-row">
        <Typography.Text>
          Activation · {status.activationGate.predictedPositives}/100 predictions · {(status.activationGate.precision * 100).toFixed(1)}/75% precision
        </Typography.Text>
        <Progress
          size="small"
          showInfo={false}
          percent={Math.min(
            progressPercent(status.activationGate.predictedPositives, 100),
            progressPercent(status.activationGate.precision, 0.75),
          )}
        />
      </div>
    </Space>
  );
}

function DetectorSourceAdmin({ onChanged }: { onChanged?: () => void | Promise<void> }) {
  const [sources, setSources] = useState<RockdevDetectorSourceView[]>();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();

  const load = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setSources((await loadDetectorSources()).sources);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Administrator source view failed");
    } finally { setBusy(false); }
  };

  const approve = async (source: RockdevDetectorSourceView) => {
    if (!reason.trim()) {
      setError("Source approval requires a review reason.");
      return;
    }
    setBusy(true);
    setError(undefined);
    setMessage(undefined);
    try {
      const result = await approveDetectorSource({
        schemaVersion: 2,
        sourceReleaseId: source.sourceReleaseId,
        manifestSha256: source.manifestSha256,
        reason: reason.trim(),
      });
      setSources((current) => current?.map((item) => item.sourceReleaseId === source.sourceReleaseId
        ? { ...item, approvedAt: result.approvedAt } : item));
      setMessage(`Approved exact source ${source.sourceReleaseId}.`);
      setReason("");
      await onChanged?.();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Source approval failed");
    } finally { setBusy(false); }
  };

  return (
    <details className="detector-admin-controls">
      <summary>Administrator source review</summary>
      <Space direction="vertical" size="small" className="site-detail-stack">
        <Typography.Text type="secondary">
          This view requires rockdev.admin and approves only the registered immutable digest.
        </Typography.Text>
        <Button loading={busy} onClick={() => void load()}>Load registered sources</Button>
        {sources?.map((source) => (
          <div className="detector-source-review" key={source.sourceReleaseId}>
            <Space wrap size="small">
              <Tag color={source.approvedAt ? "green" : "gold"}>
                {source.approvedAt ? "Approved" : "Awaiting approval"}
              </Tag>
              <Typography.Text strong>{source.dataset}</Typography.Text>
            </Space>
            <Typography.Text type="secondary">
              {source.provider} · {source.regionId} · catalog {source.mapCatalogVersion}
            </Typography.Text>
            <Typography.Text code copyable>{source.manifestSha256}</Typography.Text>
            {source.artifacts.map((artifact) => (
              <Typography.Text type="secondary" key={artifact.kind}>
                {artifact.kind.toLowerCase().replaceAll("_", " ")} · {artifact.fileName} · {artifact.byteSize.toLocaleString()} bytes · {artifact.sha256}
              </Typography.Text>
            ))}
            {!source.approvedAt ? (
              <>
                <Input.TextArea
                  aria-label="Detector source approval reason"
                  value={reason}
                  maxLength={2_000}
                  rows={2}
                  placeholder="Independent digest and provenance review reason"
                  onChange={(event) => setReason(event.target.value)}
                />
                <Button type="primary" loading={busy} onClick={() => void approve(source)}>
                  Approve this exact manifest digest
                </Button>
              </>
            ) : null}
          </div>
        ))}
        {message ? <Alert type="success" showIcon message={message} /> : null}
        {error ? <Alert type="warning" showIcon message={error} /> : null}
      </Space>
    </details>
  );
}

function DetectorCorrectionAdmin({
  candidate,
  onChanged,
}: {
  candidate: RockdevDetectorCandidateMapItem;
  onChanged?: () => void | Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [message, setMessage] = useState<string>();
  if (candidate.candidateKind === "CLIFF_TOE") return null;
  if (candidate.status !== "CONFIRMED" && candidate.status !== "NEGATIVE") return null;
  const correctedLabel = candidate.status === "CONFIRMED" ? "NEGATIVE" : "POSITIVE";

  const submit = async () => {
    if (!reason.trim()) {
      setError("An administrator correction requires a reason.");
      return;
    }
    setBusy(true);
    setError(undefined);
    setMessage(undefined);
    try {
      const result = await submitDetectorCorrection({
        candidateId: candidate.candidateId,
        correctedLabel,
        reason: reason.trim(),
      });
      setMessage(
        `Appended ${result.correctedLabel.toLowerCase()} correction; original field evidence remains immutable.`,
      );
      setReason("");
      await onChanged?.();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Detector correction failed");
    } finally { setBusy(false); }
  };

  return (
    <details className="detector-admin-controls">
      <summary>Administrator label correction</summary>
      <Space direction="vertical" size="small" className="site-detail-stack">
        <Typography.Text type="secondary">
          Append an effective {correctedLabel.toLowerCase()} label. Historical media, snapshots, and created sites are not rewritten.
        </Typography.Text>
        <Input.TextArea
          aria-label="Detector correction reason"
          value={reason}
          maxLength={2_000}
          rows={2}
          onChange={(event) => setReason(event.target.value)}
        />
        <Button danger loading={busy} onClick={() => void submit()}>
          Append {correctedLabel.toLowerCase()} correction
        </Button>
        {message ? <Alert type="success" showIcon message={message} /> : null}
        {error ? <Alert type="warning" showIcon message={error} /> : null}
      </Space>
    </details>
  );
}

export function DetectorReviewPanel({
  online,
  status: suppliedStatus,
  candidate,
  onInspect,
  onNavigate,
  onReviewed,
  embedded = false,
}: {
  online: boolean;
  status?: RockdevDetectorStatusResponse;
  candidate?: RockdevDetectorCandidateMapItem;
  onInspect?: (coordinate: [number, number]) => void;
  onNavigate?: (coordinate: [number, number]) => void;
  onReviewed?: () => void | Promise<void>;
  embedded?: boolean;
}) {
  const [loadedStatus, setLoadedStatus] = useState<RockdevDetectorStatusResponse>();
  const [photo, setPhoto] = useState<File>();
  const [evidenceId, setEvidenceId] = useState<string>();
  const [gps, setGps] = useState<DetectorGpsFix>();
  const [potential, setPotential] = useState(2);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [gpsBusy, setGpsBusy] = useState(false);
  const status = suppliedStatus ?? loadedStatus;

  useEffect(() => {
    setPhoto(undefined);
    setEvidenceId(undefined);
    setGps(undefined);
    setPotential(2);
    setNote("");
    setError(undefined);
  }, [candidate?.candidateId]);

  useEffect(() => {
    if (!online || suppliedStatus) return;
    const controller = new AbortController();
    void loadDetectorStatus(controller.signal).then(setLoadedStatus).catch((caught) => {
      if (!controller.signal.aborted) {
        setError(caught instanceof Error ? caught.message : "Detector status failed");
      }
    });
    return () => controller.abort();
  }, [online, suppliedStatus]);

  const captureGps = () => {
    if (!("geolocation" in navigator)) {
      setError("This browser does not provide live geolocation.");
      return;
    }
    setGpsBusy(true);
    setError(undefined);
    navigator.geolocation.getCurrentPosition((position) => {
      setGpsBusy(false);
      const result = detectorGpsFix(position);
      if (result.error) {
        setGps(undefined);
        setError(result.error);
        return;
      }
      setGps(result.fix);
    }, (geolocationError) => {
      setGpsBusy(false);
      setGps(undefined);
      setError(detectorGpsFailureMessage(geolocationError.message));
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 });
  };

  const submitUnsure = async () => {
    if (!candidate) return;
    setBusy(true);
    setError(undefined);
    try {
      await submitDetectorReviewV2({
        schemaVersion: 2,
        candidateId: candidate.candidateId,
        label: "UNSURE",
        ...(candidate.experimentalGeology
          ? { visibleExperimentId: candidate.experimentalGeology.experimentId }
          : {}),
      });
      await onReviewed?.();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not retain the unsure review");
    } finally { setBusy(false); }
  };

  const submitDecisive = async (label: "POSITIVE" | "NEGATIVE") => {
    if (!candidate) return;
    const validationError = decisiveReviewInputError({
      ...(photo ? { photo } : {}),
      ...(gps ? { gps } : {}),
      label,
      note,
    });
    if (validationError || !photo || !gps) {
      setError(validationError ?? "Field evidence is incomplete.");
      return;
    }
    const capturedAt = new Date(photo.lastModified).toISOString();
    setBusy(true);
    setError(undefined);
    try {
      let retainedEvidenceId = evidenceId;
      if (!retainedEvidenceId) {
        const declaration = await photoDeclaration(photo);
        const completion = await uploadDetectorEvidence(candidate.candidateId, photo, {
          mutationId: crypto.randomUUID(),
          fileName: photo.name || `detector-field-${candidate.candidateId}.jpg`,
          sha256: declaration.sha256,
          byteSize: photo.size,
          mimeType: photo.type as "image/jpeg" | "image/png" | "image/webp",
          width: declaration.width,
          height: declaration.height,
          capturedAt,
        });
        retainedEvidenceId = completion.evidenceId;
        setEvidenceId(retainedEvidenceId);
      }
      await submitDetectorReviewV2(decisiveReviewRequest({
        candidateId: candidate.candidateId,
        label,
        evidenceId: retainedEvidenceId,
        gps,
        potential,
        note,
        ...(candidate.experimentalGeology
          ? { visibleExperimentId: candidate.experimentalGeology.experimentId }
          : {}),
      }));
      await onReviewed?.();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not submit the field decision");
    } finally { setBusy(false); }
  };

  if (!online) return null;
  if (!status) return <Typography.Text type="secondary">Loading detector status…</Typography.Text>;
  if (!candidate) return (
    <div className={embedded ? "detector-review-embedded" : undefined}>
      <StatusSummary status={status} />
      <DetectorSourceAdmin {...(onReviewed ? { onChanged: onReviewed } : {})} />
      {error ? <Alert className="rockdev-alert" type="warning" showIcon message={error} /> : null}
    </div>
  );

  const reviewable = detectorCandidateIsReviewable(candidate);
  return (
    <div className={embedded ? "detector-review-embedded" : "detector-review-detail"}>
      <Space direction="vertical" className="site-detail-stack" size="middle">
        <Space wrap size="small">
          <Tag color={statusColors[candidate.status]}>{candidate.status.toLowerCase().replaceAll("_", " ")}</Tag>
          <Tag>{candidate.candidateKind.toLowerCase().replaceAll("_", " ")}</Tag>
          <Tag color="blue">{(candidate.ensembleScore * 100).toFixed(1)}% confidence</Tag>
          <Tag color={candidate.featureComplete ? "green" : "red"}>
            {candidate.featureComplete ? "LiDAR features retained" : "Features incomplete"}
          </Tag>
        </Space>
        <Typography.Text>{candidate.reasonCodes.join(" · ")}</Typography.Text>
        <Typography.Text type="secondary">
          The compact model uses only normalized LiDAR slope, roughness, local relief, and curvature. Hosted imagery is reviewer context, not an inference input.
        </Typography.Text>
        <Typography.Text type="secondary">
          {candidate.location.coordinates[1].toFixed(6)}, {candidate.location.coordinates[0].toFixed(6)} · generated {new Date(candidate.generatedAt).toLocaleString()}
        </Typography.Text>
        {candidate.profileId ? (
          <div className="detector-source-review">
            <Typography.Text strong>Cliff-to-apron evidence</Typography.Text>
            <Typography.Text type="secondary">
              Profile {candidate.profileId} · {candidate.profileDigest}
            </Typography.Text>
            {candidate.sourceCliff ? <Typography.Text type="secondary">
              Source face {candidate.sourceCliff.componentId} · {candidate.sourceCliff.areaSquareMetres.toFixed(1)} m² · max {candidate.sourceCliff.maximumSlopeDegrees.toFixed(1)}° slope · {candidate.sourceCliff.maximumAbsoluteCurvaturePerMetre.toFixed(2)} m⁻¹ curvature
            </Typography.Text> : null}
            {candidate.descent ? <Typography.Text type="secondary">
              Descent {candidate.descent.lengthMetres.toFixed(1)} m · {candidate.descent.verticalDropMetres.toFixed(1)} m drop · {candidate.descent.stepCount} cells
            </Typography.Text> : null}
            {candidate.landing ? <Typography.Text type="secondary">
              First apron at step {candidate.landing.firstQualifyingStep} · {candidate.landing.meanSlopeDegrees.toFixed(1)}° mean · {candidate.landing.roughnessMetres.toFixed(2)} m roughness · {candidate.landing.localReliefMetres.toFixed(2)} m relief
            </Typography.Text> : null}
            {candidate.nearestWay ? <Alert
              type={candidate.nearestWay.access === "PRIVATE" || candidate.nearestWay.access === "PROHIBITED" ? "warning" : "info"}
              showIcon
              message={`${candidate.nearestWay.highwayClass} way ${candidate.nearestWay.wayId} · ${candidate.nearestWay.distanceMetres.toFixed(0)} m · ${candidate.nearestWay.access.toLowerCase()}`}
              description={candidate.nearestWay.access === "PRIVATE" || candidate.nearestWay.access === "PROHIBITED"
                ? "The nearest way is restricted. Navigation searches only allowed, designated, permissive, or unknown-access edges and shows no route if none exists."
                : candidate.nearestWay.access === "UNKNOWN"
                  ? "Access is unknown: mapped does not mean permitted."
                  : undefined}
            /> : <Alert type="warning" showIcon message="No physical access way was found within 50 km." />}
          </div>
        ) : null}
        {candidate.experimentalGeology ? (
          <Alert
            type="info"
            showIcon
            message={candidate.experimentalGeology.label}
            description={`${candidate.experimentalGeology.lithology ?? "Missing lithology"} · ${candidate.experimentalGeology.geologicalSystem ?? "unknown system"} · baseline ${(candidate.experimentalGeology.baselineScore * 100).toFixed(1)}% · experimental ${(candidate.experimentalGeology.score * 100).toFixed(1)}%`}
          />
        ) : null}
        <Space wrap>
          {onInspect ? <Button icon={<LocateFixed size={14} />} onClick={() => onInspect(candidate.location.coordinates)}>Center on map</Button> : null}
          {onNavigate ? <Button icon={<Navigation size={14} />} onClick={() => onNavigate(candidate.location.coordinates)}>
            {candidate.nearestWay?.access === "PRIVATE" || candidate.nearestWay?.access === "PROHIBITED"
              ? "Find safe alternative" : "Navigate"}
          </Button> : null}
        </Space>
        {!reviewable ? (
          <Alert
            type="info"
            showIcon
            message={candidate.candidateKind === "BOULDER_CLUSTER" || candidate.candidateKind === "CLIFF_TOE"
              ? "This candidate already has a decisive field resolution."
              : "Cliff and talus records are context only and can never be trained or promoted."}
          />
        ) : (
          <>
            <div className="detector-evidence-control">
              <Typography.Text strong><Camera size={15} /> Protected field photo</Typography.Text>
              <input
                aria-label="Take or choose detector evidence photo"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                capture="environment"
                onChange={(event) => {
                  setPhoto(event.target.files?.[0]);
                  setEvidenceId(undefined);
                }}
              />
              {photo ? <Typography.Text type="secondary">
                {photo.name} · {(photo.size / 1_048_576).toFixed(1)} MiB · {new Date(photo.lastModified).toLocaleString()}
              </Typography.Text> : null}
              {evidenceId ? <Tag color="green">Protected evidence verified</Tag> : null}
            </div>
            <Space wrap>
              <Button loading={gpsBusy} icon={<Crosshair size={14} />} onClick={captureGps}>Acquire live GPS</Button>
              {gps ? <Tag color="green">±{Math.round(gps.accuracyMetres)} m · {new Date(gps.observedAt).toLocaleTimeString()}</Tag> : null}
            </Space>
            <label className="detector-field-label">
              <Typography.Text strong>Positive potential</Typography.Text>
              <Select
                aria-label="Positive potential rating"
                value={potential}
                options={[1, 2, 3].map((value) => ({ value, label: `${value}/3` }))}
                onChange={setPotential}
              />
            </label>
            <label className="detector-field-label">
              <Typography.Text strong>Field note (required for negative)</Typography.Text>
              <Input.TextArea
                aria-label="Detector field note"
                value={note}
                maxLength={2_000}
                rows={3}
                onChange={(event) => setNote(event.target.value)}
              />
            </label>
            <Space wrap>
              <Button type="primary" loading={busy} disabled={!candidate.featureComplete}
                onClick={() => void submitDecisive("POSITIVE")}>
                {candidate.candidateKind === "CLIFF_TOE"
                  ? "Confirm boulder · create/transition Sector" : "Confirm boulder · create scouted site"}
              </Button>
              <Button danger loading={busy} disabled={!candidate.featureComplete}
                onClick={() => void submitDecisive("NEGATIVE")}>Not a boulder · suppress 250 m</Button>
              <Button loading={busy} onClick={() => void submitUnsure()}>Unsure</Button>
            </Space>
          </>
        )}
        <DetectorCorrectionAdmin
          candidate={candidate}
          {...(onReviewed ? { onChanged: onReviewed } : {})}
        />
        {error ? <Alert className="rockdev-alert" type="warning" showIcon message={error} /> : null}
      </Space>
    </div>
  );
}
