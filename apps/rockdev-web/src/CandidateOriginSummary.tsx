import { Alert, BodyText, Button, DialogPanel, Space } from "@topomare/ui";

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
  ele: "Elevation (m)", height: "Height", climbing: "Climbing", sport: "Sport activity", rock: "Rock", geological: "Geology", description: "Description",
};

function storedFields(origin: CandidateOrigin): CandidateSourceRecord["fields"] {
  return Object.entries(origin.details).flatMap(([key, value]) => {
    const text = String(value).trim();
    return text ? [{ label: detailLabels[key] ?? key, value: text.slice(0, 2000) }] : [];
  });
}

/** Registered candidate read. The dedicated photo path is not in Platform's catalogue. */
export function sourceCavePhotoUrl(candidateId: string, photo: { role: string; id: string }) {
  const query = new URLSearchParams({ detail: "source-photo", role: photo.role, photoId: photo.id });
  return `/api/v6/rockdev/detector/candidates/${encodeURIComponent(candidateId)}?${query}`;
}

/** The winning marker plus every other current import on the same object. */
export function candidateSources(candidate: { candidateId: string; origin?: CandidateOrigin | undefined; sources?: readonly { candidateId: string; origin: CandidateOrigin }[] | undefined }) {
  return candidate.sources?.length ? [...candidate.sources] : candidate.origin ? [{ candidateId: candidate.candidateId, origin: candidate.origin }] : [];
}

/** Cave photographs copied from a source record. They are not Rockdev boulder photos and never enter the place media count. */
export function SourceCavePhotos({ candidateId, photos }: { candidateId: string; photos: readonly CandidateSourceRecord["photos"][number][] }) {
  const { t } = useLanguage();
  const [current, setCurrent] = useState(0);
  const [visible, setVisible] = useState(false);
  const [zoom, setZoom] = useState(1);
  if (!photos.length) return null;
  return <>
    <BodyText type="secondary">{t("These cave photographs come from the source record. They do not count as Rockdev boulder photos.")}</BodyText>
    {photos.map((photo, index) => <figure className="candidate-source-photo" key={`${photo.role}:${photo.id}`}>
      <button type="button" className="candidate-source-photo-open" aria-label={t('Enlarge source image: {caption}', { caption: photo.caption })}
        onClick={() => { setCurrent(index); setZoom(1); setVisible(true); }}>
        <img loading="lazy" alt={photo.caption} src={sourceCavePhotoUrl(candidateId, photo)}/>
        <span>{t('Enlarge image')}</span>
      </button>
      <figcaption><BodyText>{photo.caption}</BodyText>{photo.author ? <BodyText type="secondary"> · {photo.author}</BodyText> : null}</figcaption>
    </figure>)}
    {visible && photos[current] && <DialogPanel open title={photos[current].caption} onDismiss={()=>setVisible(false)}
      width="min(96vw, 1280px)" actions={<>
        <Button aria-label={t('Zoom out')} disabled={zoom<=1} onClick={()=>setZoom(zoom/2)}>−</Button>
        <Button aria-label={t('Zoom in')} disabled={zoom>=8} onClick={()=>setZoom(zoom*2)}>+</Button>
        <Button disabled={current===0} onClick={()=>{setZoom(1);setCurrent(current-1);}}>{t('Previous')}</Button>
        <span aria-live="polite">{current+1} / {photos.length} · {photos[current].author}</span>
        <Button disabled={current+1===photos.length} onClick={()=>{setZoom(1);setCurrent(current+1);}}>{t('Next')}</Button>
      </>}>
      <div style={{overflow:'auto',maxHeight:'75vh'}} tabIndex={0} role="region" aria-label={photos[current].caption}>
        <img alt={photos[current].caption} src={sourceCavePhotoUrl(candidateId,photos[current])}
          style={{margin:'auto',width:zoom*100+'%',maxWidth:'none',objectFit:'contain'}} />
      </div>
    </DialogPanel>}
  </>;
}

/** Imported records show the published fields and attribution here. They do not send the reader to the source website. */
export function CandidateOriginSummary({ origin, candidateId, online = false }: { origin: CandidateOrigin; candidateId?: string; online?: boolean }) {
  const { t } = useLanguage();
  const [source, setSource] = useState<CandidateSourceRecord>();
  const [reading, setReading] = useState(false);
  useEffect(() => {
    if (!online || !candidateId || origin.pipeline !== "ESPELEO_PT" || !origin.recordUrl) return;
    const controller = new AbortController();
    setReading(true);
    void discoveryJson(`/v6/rockdev/detector/candidates/${encodeURIComponent(candidateId)}?detail=source-record`, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setSource(CandidateSourceRecordSchema.parse(value)); })
      .catch(() => { if (!controller.signal.aborted) setSource({ fields: [], photos: [] }); })
      .finally(() => { if (!controller.signal.aborted) setReading(false); });
    return () => controller.abort();
  }, [candidateId, online, origin.pipeline, origin.recordUrl]);
  const fields = source && source.fields.length ? source.fields : storedFields(origin);
  const photos = online && candidateId ? source?.photos ?? [] : [];
  return <Alert tone="info" title={t(pipelineLabels[origin.pipeline]??'Imported dataset')} detail={<Space direction="vertical">
    <BodyText strong>{origin.label}</BodyText>
    {candidateId ? <SourceCavePhotos candidateId={candidateId} photos={photos}/> : null}
    {fields.map(field => <div key={`${field.label}:${field.value}`}><BodyText type="secondary">{t(field.label)}</BodyText> {field.value}</div>)}
    {reading ? <BodyText type="secondary">{t("Reading the source record…")}</BodyText> : null}
    <BodyText type="secondary">{origin.attribution}</BodyText>
    <BodyText type="secondary">{t("Imported records are leads, not measured geometry. Confirm the rock and its access in the field.")}</BodyText>
  </Space>} />;
}
