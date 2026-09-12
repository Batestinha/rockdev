import {
  CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION,
  CLIFF_TOE_APRON_V1_PARAMETERS,
  type RockdevCliffToeApronConfiguration,
  type RockdevDetectorGenerationProfile,
} from "@topomare/rockdev-contracts";
import {
  Alert, Button, Card, Checkbox, Collapse, Drawer, Form, Input, InputNumber, List, Modal,
  Select, Space, Tag, Typography,
} from "antd";
import { FlaskConical, Play, Settings2, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  DetectorGenerationApiError,
  activateGenerationProfile,
  createGenerationProfile,
  createGenerationRun,
  freezeDetectorTrainingSnapshotV2,
  listGenerationProfiles,
  loadGenerationProfile,
  runGenerationShadow,
} from "./detector-generation-api.js";
import { DetectorTuningPanel } from "./DetectorTuningPanel.js";

interface ProfileFormValues {
  baseProfileId: string | null;
  areaPlaceId: string;
  areaGeometryRevision: number;
  sourceReleaseId: string;
  name: string;
  changeReason: string;
  configuration: RockdevCliffToeApronConfiguration;
}

const requiredRule = [{ required: true, message: "Required" }];

function NumberField({ name, label, min, max, step = 1 }: {
  name: (string | number)[]; label: string; min: number; max: number; step?: number;
}) {
  const parameter = CLIFF_TOE_APRON_V1_PARAMETERS.find(item => item.path === name.slice(1).join("."));
  return <Form.Item name={name} label={label} rules={requiredRule}>
    <InputNumber min={parameter?.min ?? min} max={parameter?.max ?? max} step={parameter?.step ?? step} className="detector-number-input" />
  </Form.Item>;
}

export function DetectorGenerationPanel() {
  const [visible, setVisible] = useState(false);
  const [profiles, setProfiles] = useState<RockdevDetectorGenerationProfile[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string | null>(null);
  const [activationRevision, setActivationRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<string>();
  const [tuningProfile, setTuningProfile] = useState<RockdevDetectorGenerationProfile>();
  const tuningSelection = useRef(0);
  const [action, setAction] = useState<{
    kind: "SHADOW" | "ACTIVATE"; profile: RockdevDetectorGenerationProfile; expectedActivationRevision: number;
  }>();
  const [actionReason, setActionReason] = useState("");
  const [acknowledge, setAcknowledge] = useState(false);
  const [form] = Form.useForm<ProfileFormValues>();

  const refresh = async (areaPlaceId?: string) => {
    try {
      const result = await listGenerationProfiles(areaPlaceId);
      setProfiles(result.profiles);
      setActiveProfileId(result.activeProfileId);
      setActivationRevision(result.activationRevision);
      setVisible(true);
      setError(undefined);
    } catch (caught) {
      if (caught instanceof DetectorGenerationApiError && [401, 403].includes(caught.status)) {
        setVisible(false);
        return;
      }
      setVisible(true);
      setError(caught instanceof Error ? caught.message : "Detector generation profiles are unavailable");
    }
  };

  useEffect(() => { void refresh(); }, []);
  if (!visible) return null;

  const openAction = async (kind: "SHADOW" | "ACTIVATE", profile: RockdevDetectorGenerationProfile) => {
    setBusy(true); setError(undefined);
    try {
      const current = kind === "ACTIVATE" ? await listGenerationProfiles(profile.areaPlaceId) : null;
      setActionReason(""); setAcknowledge(false);
      setAction({ kind, profile, expectedActivationRevision: current?.activationRevision ?? 0 });
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not load the current activation"); }
    finally { setBusy(false); }
  };

  const submitProfile = async (values: ProfileFormValues) => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await createGenerationProfile({
        mutationId: crypto.randomUUID(),
        baseProfileId: values.baseProfileId,
        areaPlaceId: values.areaPlaceId,
        areaGeometryRevision: values.areaGeometryRevision,
        sourceReleaseId: values.sourceReleaseId,
        name: values.name,
        changeReason: values.changeReason,
        configuration: values.configuration,
      });
      setStatus(`${result.replayed ? "Reused" : "Created"} immutable profile ${result.profile.name}.`);
      await refresh(values.areaPlaceId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create generation profile");
    } finally { setBusy(false); }
  };

  const submitAction = async () => {
    if (!action || !actionReason.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      if (action.kind === "SHADOW") {
        const job = await runGenerationShadow(action.profile.profileId, {
          mutationId: crypto.randomUUID(), reason: actionReason.trim(),
        });
        setStatus(`Shadow job ${job.jobId} is ${job.state.toLowerCase()}.`);
      } else {
        const activation = await activateGenerationProfile(action.profile.profileId, {
          mutationId: crypto.randomUUID(),
          expectedActivationRevision: action.expectedActivationRevision,
          reason: actionReason.trim(),
          acknowledgeNoShadowComparison: acknowledge,
        });
        setStatus(`Activated ${action.profile.name} at revision ${activation.activationRevision}.`);
        await refresh(action.profile.areaPlaceId);
      }
      setAction(undefined);
      setActionReason("");
      setAcknowledge(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Detector generation action failed");
    } finally { setBusy(false); }
  };

  const sourceFields = <Space wrap align="start">
    <NumberField name={["configuration", "sourceFace", "minimumSlopeDegrees"]} label="Slope cutoff (°)" min={15} max={75} step={0.5} />
    <NumberField name={["configuration", "sourceFace", "minimumAbsoluteCurvaturePerMetre"]} label="Curvature cutoff (m⁻¹)" min={0} max={5} step={0.05} />
    <NumberField name={["configuration", "sourceFace", "minimumConnectedAreaSquareMetres"]} label="Component area (m²)" min={4} max={10000} />
    <NumberField name={["configuration", "sourceFace", "seedSpacingMetres"]} label="Seed spacing (m)" min={4} max={100} />
    <NumberField name={["configuration", "sourceFace", "slopeSaturationDegrees"]} label="Slope saturation (°)" min={15} max={90} />
    <NumberField name={["configuration", "sourceFace", "curvatureSaturationPerMetre"]} label="Curvature saturation" min={0.01} max={10} step={0.05} />
  </Space>;
  const traceFields = <Space wrap align="start">
    <NumberField name={["configuration", "descent", "minimumTraceMetres"]} label="Minimum trace (m)" min={0} max={500} />
    <NumberField name={["configuration", "descent", "maximumTraceMetres"]} label="Maximum trace (m)" min={0} max={500} />
    <NumberField name={["configuration", "descent", "minimumVerticalDropMetres"]} label="Minimum drop (m)" min={0} max={100} />
    <NumberField name={["configuration", "descent", "corridorHalfWidthMetres"]} label="Corridor half-width (m)" min={2} max={50} />
    <NumberField name={["configuration", "descent", "dropSaturationMetres"]} label="Drop saturation (m)" min={0.01} max={200} step={0.5} />
  </Space>;
  const landingFields = <Space wrap align="start">
    <NumberField name={["configuration", "landing", "maximumMeanSlopeDegrees"]} label="Maximum slope (°)" min={0} max={45} />
    <NumberField name={["configuration", "landing", "minimumRoughnessMetres"]} label="Roughness cutoff (m)" min={0} max={5} step={0.05} />
    <NumberField name={["configuration", "landing", "minimumLocalReliefMetres"]} label="Relief cutoff (m)" min={0} max={20} step={0.05} />
    <NumberField name={["configuration", "landing", "patchRadiusMetres"]} label="Patch radius (m)" min={2} max={32} />
    <NumberField name={["configuration", "landing", "minimumQualifyingFraction"]} label="Qualifying fraction" min={0.1} max={1} step={0.05} />
    <NumberField name={["configuration", "landing", "slopeSaturationDegrees"]} label="Gentleness saturation (°)" min={0} max={45} />
    <NumberField name={["configuration", "landing", "roughnessSaturationMetres"]} label="Roughness saturation (m)" min={0.01} max={10} step={0.05} />
    <NumberField name={["configuration", "landing", "reliefSaturationMetres"]} label="Relief saturation (m)" min={0.01} max={40} step={0.05} />
  </Space>;

  return <Card size="small" title={<Space><Settings2 size={17} />Detector generation profiles</Space>}
    className="detector-generation-panel">
    <Space direction="vertical" className="site-detail-stack">
      <Typography.Text type="secondary">
        Admin-only immutable CLIFF_TOE_APRON_V1 configurations. Activation affects only newly
        queued work and cannot bypass the independent compact-CNN quality gate.
      </Typography.Text>
      {error ? <Alert type="error" showIcon message={error} /> : null}
      {status ? <Alert type="success" showIcon message={status} closable onClose={() => setStatus(undefined)} /> : null}
      <Collapse size="small" items={[{
        key: "editor", label: "Create an immutable profile", children:
        <Form<ProfileFormValues> form={form} layout="vertical"
          initialValues={{ baseProfileId: null, configuration: CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION }}
          onFinish={(values) => void submitProfile(values)}>
          <Space wrap align="start">
            <Form.Item name="baseProfileId" label="Base profile">
              <Select allowClear className="detector-wide-input"
                options={profiles.map((profile) => ({ value: profile.profileId, label: profile.name }))}
                onChange={(profileId: string | undefined) => {
                  const profile = profiles.find((candidate) => candidate.profileId === profileId);
                  if (profile) form.setFieldsValue({
                    baseProfileId: profile.profileId,
                    areaPlaceId: profile.areaPlaceId,
                    areaGeometryRevision: profile.areaGeometryRevision,
                    sourceReleaseId: profile.sourceReleaseId,
                    configuration: profile.configuration,
                  });
                }} />
            </Form.Item>
            <Form.Item name="areaPlaceId" label="Detector Area UUID" rules={requiredRule}><Input /></Form.Item>
            <NumberField name={["areaGeometryRevision"]} label="Area geometry revision" min={1} max={Number.MAX_SAFE_INTEGER} />
            <Form.Item name="sourceReleaseId" label="Approved source release UUID" rules={requiredRule}><Input /></Form.Item>
            <Form.Item name="name" label="Profile name" rules={requiredRule}><Input maxLength={120} /></Form.Item>
            <Form.Item name="changeReason" label="Change reason" rules={requiredRule}><Input.TextArea maxLength={2000} /></Form.Item>
          </Space>
          <Collapse size="small" items={[
            { key: "analysis", label: "Analysis and acceptance", children: <Space wrap align="start">
              <NumberField name={["configuration", "analysisResolutionMetres"]} label="Resolution (m)" min={1} max={8} step={0.5} />
              <NumberField name={["configuration", "minimumCandidateSeparationMetres"]} label="Separation (m)" min={4} max={100} />
              <NumberField name={["configuration", "maximumCandidates"]} label="Candidate cap" min={1} max={10000} />
              <NumberField name={["configuration", "acceptanceScore"]} label="Acceptance score" min={0} max={1} step={0.01} />
            </Space> },
            { key: "source", label: "Source-face cutoffs and saturation", children: sourceFields },
            { key: "trace", label: "Descent trace and corridor", children: traceFields },
            { key: "landing", label: "Landing-patch cutoffs and saturation", children: landingFields },
            { key: "access", label: "Access proximity", children: <Space wrap align="start">
              <NumberField name={["configuration", "access", "fullScoreThroughMetres"]} label="Full score through (m)" min={0} max={20000} />
              <NumberField name={["configuration", "access", "zeroScoreAtMetres"]} label="Zero score at (m)" min={0} max={20000} />
              <NumberField name={["configuration", "access", "hardMaximumMetres"]} label="Optional hard maximum (m)" min={0} max={50000} />
            </Space> },
            { key: "weights", label: "Integer score weights (must total 100)", children: <Space wrap align="start">
              {(["sourceSlope", "sourceCurvature", "verticalDrop", "landingGentleness",
                "landingRoughness", "landingRelief", "access"] as const).map((key) =>
                <NumberField key={key} name={["configuration", "weights", key]} label={key} min={0} max={100} />)}
            </Space> },
            { key: "reasons", label: "Reason thresholds", children: <Space wrap align="start">
              <NumberField name={["configuration", "reasonThresholds", "strongSourceFace"]} label="Strong source face" min={0} max={1} step={0.05} />
              <NumberField name={["configuration", "reasonThresholds", "strongLanding"]} label="Strong landing" min={0} max={1} step={0.05} />
              <NumberField name={["configuration", "reasonThresholds", "accessible"]} label="Accessible" min={0} max={1} step={0.05} />
            </Space> },
          ]} />
          <Button type="primary" htmlType="submit" loading={busy}>Create immutable profile</Button>
        </Form>,
      }]} />
      <List size="small" dataSource={profiles} locale={{ emptyText: "No generation profiles registered" }}
        renderItem={(profile) => <List.Item actions={[
          <Button key="shadow" size="small" icon={<FlaskConical size={14} />}
            disabled={busy} onClick={() => void openAction("SHADOW", profile)}>Shadow</Button>,
          <Button key="activate" size="small" disabled={busy} onClick={() => void openAction("ACTIVATE", profile)}>Activate</Button>,
          <Button key="tuning" size="small" icon={<SlidersHorizontal size={14} />} onClick={() => { tuningSelection.current++; setTuningProfile(profile); }}>Tuning</Button>,
          <Button key="snapshot" size="small" onClick={() => {
            void (async () => {
              setBusy(true);
              setError(undefined);
              try {
                const result = await freezeDetectorTrainingSnapshotV2({
                  mutationId: crypto.randomUUID(),
                  areaPlaceId: profile.areaPlaceId,
                  areaGeometryRevision: profile.areaGeometryRevision,
                  sourceReleaseId: profile.sourceReleaseId,
                  cutoffAt: new Date().toISOString(),
                });
                setStatus(`Frozen training snapshot ${result.snapshot.snapshotId} with ${result.snapshot.candidateLabels.length} candidate labels and ${result.snapshot.manualBoulders.length} manual Boulder records.`);
              } catch (caught) {
                setError(caught instanceof Error ? caught.message : "Could not freeze training snapshot v2");
              } finally { setBusy(false); }
            })();
          }}>Freeze training v2</Button>,
          <Button key="auto" size="small" danger icon={<Play size={14} />} onClick={() => {
            Modal.confirm({
              title: "Queue automatic generation?",
              content: "This succeeds only for the active profile with an independently eligible compact-CNN model.",
              okText: "Queue AUTO_CREATE",
              onOk: async () => {
                const job = await createGenerationRun({ mutationId: crypto.randomUUID(),
                  areaPlaceId: profile.areaPlaceId, mode: "AUTO_CREATE", profileId: profile.profileId });
                setStatus(`Automatic job ${job.jobId} is ${job.state.toLowerCase()}.`);
              },
            });
          }}>Auto-create</Button>,
        ]}>
          <List.Item.Meta title={<Space>{profile.name}
            {activeProfileId === profile.profileId ? <Tag color="green">Active r{activationRevision}</Tag> : null}
          </Space>} description={`${profile.configuration.algorithm} · ${profile.configurationSha256.slice(0, 12)}… · Area ${profile.areaPlaceId}`} />
        </List.Item>} />
    </Space>
    <Drawer title="Detector tuning" rootClassName="detector-tuning-drawer" open={Boolean(tuningProfile)} width={960} destroyOnHidden onClose={() => { tuningSelection.current++; setTuningProfile(undefined); }}>
      {tuningProfile ? <DetectorTuningPanel key={tuningProfile.profileId} profile={tuningProfile}
        onPolicyChanged={() => void refresh(tuningProfile.areaPlaceId)} onProfile={profileId => {
          const selection = ++tuningSelection.current;
          void loadGenerationProfile(profileId).then(selected => {
            if (selection === tuningSelection.current) setTuningProfile(selected);
          }).catch(caught => { if (selection === tuningSelection.current) setError(caught instanceof Error ? caught.message : "Profile is unavailable"); });
        }} /> : null}
    </Drawer>
    <Modal open={action !== undefined}
      title={action?.kind === "ACTIVATE" ? "Activate immutable profile" : "Queue shadow comparison"}
      okText={action?.kind === "ACTIVATE" ? "Activate" : "Queue shadow run"} confirmLoading={busy}
      okButtonProps={{ disabled: !actionReason.trim() }} onOk={() => void submitAction()}
      onCancel={() => { setAction(undefined); setActionReason(""); setAcknowledge(false); }}>
      <Space direction="vertical" className="site-detail-stack">
        {action?.kind === "ACTIVATE" ? <Typography.Paragraph>Activate {action.profile.name} after revision {action.expectedActivationRevision}. This pauses Area tuning.</Typography.Paragraph> : null}
        <Input.TextArea value={actionReason} maxLength={2000} placeholder="Required reason"
          onChange={(event) => setActionReason(event.target.value)} />
        {action?.kind === "ACTIVATE" ? <Checkbox checked={acknowledge}
          onChange={(event) => setAcknowledge(event.target.checked)}>
          I acknowledge activation may proceed without a completed shadow comparison.
        </Checkbox> : null}
      </Space>
    </Modal>
  </Card>;
}
