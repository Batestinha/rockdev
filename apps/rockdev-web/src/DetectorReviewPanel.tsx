import type {
  RockdevDetectorCandidateMapItem,
  RockdevCurrentDetectorStatus,
} from "@topomare/rockdev-contracts";
import { Alert, Button, Input, Progress, Select, Space, Tag, Typography } from "antd";
import { Camera, Crosshair, LocateFixed, Navigation } from "lucide-react";
import { useEffect, useState } from "react";
import {
  loadDetectorStatus,
  loadNationalCorrection,submitNationalCorrection,
  submitDetectorReview,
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
import { isCurrentDetectorCandidate } from "./detector-map-policy.js";
import { candidatePresentation, candidateStatusPresentation } from "./presentation-registry.js";

function progressPercent(value: number, target: number): number {
  return Math.min(100, Math.round(value / target * 100));
}

function StatusSummary({ status }: { status: RockdevCurrentDetectorStatus }) {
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
      {status.area ? <Typography.Text strong>{status.area.name}</Typography.Text> : null}
      <Typography.Text>{status.counts.resolved} field decisions · {status.counts.positive} positive · {status.counts.negative} negative</Typography.Text>
      {status.trainingSnapshot ? <div className="detector-gate-row">
        <Typography.Text>Frozen training evidence · {status.trainingSnapshot.examples}/300 examples · {status.trainingSnapshot.positive}/60 positive · {status.trainingSnapshot.negative}/60 negative · {status.trainingSnapshot.manualBoulders} manual Boulders</Typography.Text>
        <Progress size="small" showInfo={false} percent={Math.min(progressPercent(status.trainingSnapshot.examples,300),
          progressPercent(status.trainingSnapshot.positive,60),progressPercent(status.trainingSnapshot.negative,60))} />
        <Tag color={status.trainingSnapshot.stale ? "red" : status.trainingSnapshot.ready ? "cyan" : "default"}>
          {status.trainingSnapshot.stale ? "Stale snapshot" : status.trainingSnapshot.trained ? "Model published" : status.trainingSnapshot.ready ? "Ready for training" : "More evidence needed"}
        </Tag>
      </div> : <Typography.Text type="secondary">No current training snapshot has been frozen for this source.</Typography.Text>}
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

export function DetectorReviewPanel({
  online,
  status: suppliedStatus,
  candidate,
  onInspect,
  onNavigate,
  onCreatePlace,
  onReviewed,
  embedded = false,
}: {
  online: boolean;
  status?: RockdevCurrentDetectorStatus;
  candidate?: RockdevDetectorCandidateMapItem;
  onInspect?: (coordinate: [number, number]) => void;
  onNavigate?: (coordinate: [number, number]) => void;
  onCreatePlace?: (coordinate: [number,number]) => void;
  onReviewed?: () => void | Promise<void>;
  embedded?: boolean;
}) {
  const [loadedStatus, setLoadedStatus] = useState<RockdevCurrentDetectorStatus>();
  const [photo, setPhoto] = useState<File>();
  const [evidenceId, setEvidenceId] = useState<string>();
  const [gps, setGps] = useState<DetectorGpsFix>();
  const [note, setNote] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [gpsBusy, setGpsBusy] = useState(false);
  const [correction,setCorrection]=useState<Awaited<ReturnType<typeof loadNationalCorrection>>>();
  const [correcting,setCorrecting]=useState(false),[correctionReason,setCorrectionReason]=useState(''),[correctionMutation,setCorrectionMutation]=useState('');
  const status = suppliedStatus ?? loadedStatus;
  useEffect(()=>{setCorrecting(false);setCorrection(undefined);setCorrectionReason('');setCorrectionMutation(crypto.randomUUID());
    if(!online||!candidate?.nationalSource)return;
    const controller=new AbortController();void loadNationalCorrection(candidate.candidateId,controller.signal).then(v=>{if(!controller.signal.aborted)setCorrection(v);}).catch(()=>undefined);
    return()=>controller.abort();
  },[online,candidate?.candidateId,candidate?.nationalSource]);
  const submit=async(review:Parameters<typeof submitDetectorReview>[0])=>{
    if(correcting&&correction){if(correctionReason.trim().length<10)throw new Error('Explain the correction in at least 10 characters');
      return submitNationalCorrection({reviewId:correction.reviewId,priorCorrectionId:correction.priorCorrectionId},correctionMutation,correctionReason,review);}
    return submitDetectorReview(review,Boolean(candidate?.nationalSource));
  };

  useEffect(() => {
    setPhoto(undefined);
    setEvidenceId(undefined);
    setGps(undefined);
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
      await submit({
        schemaVersion: 3,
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
        },correcting);
        retainedEvidenceId = completion.evidenceId;
        setEvidenceId(retainedEvidenceId);
      }
      await submit(decisiveReviewRequest({
        candidateId: candidate.candidateId,
        label,
        evidenceId: retainedEvidenceId,
        gps,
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
      {error ? <Alert className="rockdev-alert" type="warning" showIcon message={error} /> : null}
    </div>
  );

  if (!isCurrentDetectorCandidate(candidate)) return <Alert type="warning" showIcon
    message="This detector record is retired and cannot be reviewed in the current workspace." />;
  const reviewable = correcting||(!correction&&detectorCandidateIsReviewable(candidate));
  return (
    <div className={embedded ? "detector-review-embedded" : "detector-review-detail"}>
      <Space direction="vertical" className="site-detail-stack" size="middle">
        <Space wrap size="small">
          <Tag color={candidateStatusPresentation[candidate.status].color}>{candidateStatusPresentation[candidate.status].label}</Tag>
          <Tag>{candidatePresentation[candidate.candidateKind].label}</Tag>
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
            /> : <Alert type="warning" showIcon message="No physical access way is available in this source coverage." />}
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
          {candidate.nationalSource && candidate.status==="CONFIRMED" && onCreatePlace
            ? <Button type="primary" onClick={()=>onCreatePlace(candidate.location.coordinates)}>Add a place here</Button>:null}
          {onInspect ? <Button icon={<LocateFixed size={14} />} onClick={() => onInspect(candidate.location.coordinates)}>Center on map</Button> : null}
          {onNavigate ? <Button icon={<Navigation size={14} />} onClick={() => onNavigate(candidate.location.coordinates)}>
            {candidate.nearestWay?.access === "PRIVATE" || candidate.nearestWay?.access === "PROHIBITED"
              ? "Find safe alternative" : "Navigate"}
          </Button> : null}
        </Space>
        {correction&&!correcting?<Button onClick={()=>setCorrecting(true)}>Correct field decision</Button>:null}
        {correcting?<Space direction="vertical" style={{width:'100%'}}><Typography.Text>Record a correction to the retained decision. Earlier evidence stays in the history.</Typography.Text>
          <Input.TextArea aria-label="Reason for field correction" placeholder="Why is this decision changing?" value={correctionReason} maxLength={1000} onChange={e=>setCorrectionReason(e.target.value)}/>
          <Button onClick={()=>setCorrecting(false)}>Cancel correction</Button></Space>:null}
        {!reviewable ? (
          <Alert
            type="info"
            showIcon
            message="This candidate already has a decisive field resolution."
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
                {candidate.nationalSource ? "Confirm field observation" : "Confirm boulder · create/transition Sector"}
              </Button>
              <Button danger loading={busy} disabled={!candidate.featureComplete}
                onClick={() => void submitDecisive("NEGATIVE")}>Not a boulder · suppress 250 m</Button>
              <Button loading={busy} onClick={() => void submitUnsure()}>{correcting?"Withdraw decision":"Unsure"}</Button>
            </Space>
          </>
        )}
        {error ? <Alert className="rockdev-alert" type="warning" showIcon message={error} /> : null}
      </Space>
    </div>
  );
}
