import { Alert, Space, Typography } from "antd";
import { useEffect, useState } from "react";
import { CandidateSourceRecordSchema, type CandidateOrigin, type CandidateSourceRecord } from "@topomare/rockdev-contracts";
import { discoveryJson } from "./detector-review-api.js";
import { useLanguage } from "./language.js";

const pipelineLabels: Record<CandidateOrigin["pipeline"], string> = {
  ESPELEO_PT: "Imported from the espeleoPT cave database",
  OSM_FEATURES: "Imported from OpenStreetMap",
};
const detailLabels: Record<string, string> = {
  developmentMetres: "Development (m)", dropMetres: "Depth (m)", alsoKnownAs: "Other names", coordinateSource: "Coordinate source",
  prospect: "Prospect", potential: "Potential", fieldVisit: "Field visit", natural: "Natural", name: "Name", alt_name: "Other name",
  ele: "Elevation (m)", height: "Height", climbing: "Climbing", sport: "Sport", rock: "Rock", geological: "Geology", description: "Description",
};

function storedFields(origin: CandidateOrigin): CandidateSourceRecord["fields"] {
  return Object.entries(origin.details).flatMap(([key, value]) => {
    const text = String(value).trim();
    return text ? [{ label: detailLabels[key] ?? key, value: text.slice(0, 2000) }] : [];
  });
}

/** Imported records show the published fields and attribution here. They do not send the reader to the source website. */
export function CandidateOriginSummary({ origin, candidateId, online = false }: { origin: CandidateOrigin; candidateId?: string; online?: boolean }) {
  const { t } = useLanguage();
  const [source, setSource] = useState<CandidateSourceRecord["fields"]>();
  const [reading, setReading] = useState(false);
  useEffect(() => {
    if (!online || !candidateId || origin.pipeline !== "ESPELEO_PT" || !origin.recordUrl) return;
    const controller = new AbortController();
    setReading(true);
    void discoveryJson(`/v6/rockdev/detector/candidates/${encodeURIComponent(candidateId)}/source-record`, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setSource(CandidateSourceRecordSchema.parse(value).fields); })
      .catch(() => { if (!controller.signal.aborted) setSource([]); })
      .finally(() => { if (!controller.signal.aborted) setReading(false); });
    return () => controller.abort();
  }, [candidateId, online, origin.pipeline, origin.recordUrl]);
  const fields = source && source.length ? source : storedFields(origin);
  return <Alert type="info" message={t(pipelineLabels[origin.pipeline])} description={<Space direction="vertical">
    <Typography.Text strong>{origin.label}</Typography.Text>
    {fields.map(field => <div key={`${field.label}:${field.value}`}><Typography.Text type="secondary">{t(field.label)}</Typography.Text> {field.value}</div>)}
    {reading ? <Typography.Text type="secondary">{t("Reading the source record…")}</Typography.Text> : null}
    <Typography.Text type="secondary">{origin.attribution}</Typography.Text>
    <Typography.Text type="secondary">{t("Imported records are leads, not measured geometry. Confirm the rock and its access in the field.")}</Typography.Text>
  </Space>}/>;
}
