import { Alert, Space, Typography } from "antd";
import type { CandidateOrigin } from "@topomare/rockdev-contracts";
import { useLanguage } from "./language.js";

const pipelineLabels: Record<CandidateOrigin["pipeline"], string> = {
  ESPELEO_PT: "Imported from the espeleoPT cave database",
  OSM_FEATURES: "Imported from OpenStreetMap",
};

/** Imported records state their source, a link to it and its attribution instead of scanner measurements. */
export function CandidateOriginSummary({ origin }: { origin: CandidateOrigin }) {
  const { t } = useLanguage();
  const details = Object.entries(origin.details);
  return <Alert type="info" message={t(pipelineLabels[origin.pipeline])} description={<Space direction="vertical">
    <Typography.Text strong>{origin.label}</Typography.Text>
    {details.length ? <span>{details.map(([key, value]) => `${key}: ${String(value)}`).join(" · ")}</span> : null}
    {origin.recordUrl ? <Typography.Link href={origin.recordUrl} target="_blank" rel="noopener noreferrer">{t("Open the source record")}</Typography.Link> : null}
    <Typography.Text type="secondary">{origin.attribution}</Typography.Text>
    <Typography.Text type="secondary">{t("Imported records are leads, not measured geometry. Confirm the rock and its access in the field.")}</Typography.Text>
  </Space>}/>;
}
