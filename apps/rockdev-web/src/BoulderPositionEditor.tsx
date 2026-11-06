import {useLanguage} from './language.js';
import {WorkspacePanel} from "./WorkspacePanel.js";
import type {WorkspaceMapEditing} from "./workspace-map-editing.js";
import {RockdevBoulderPositionRequestSchema} from '@topomare/rockdev-contracts';
import {type RockdevPlaceV4} from './current-places.js';
import { Alert, Button, Descriptions, Input, InputNumber, Space, Typography } from "antd";
import { Crosshair, MapPin } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { loadPlaceDetail, positionBoulder } from "./place-api.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";

type Boulder = Extract<RockdevPlaceV4, { kind: "BOULDER" }>;
type PositionRequest = z.infer<typeof RockdevBoulderPositionRequestSchema>;
type Observation = Pick<PositionRequest, "location" | "positionSource" | "accuracyMetres" | "observedAt">;
type Reviewed = { request: PositionRequest; transport: "DIRECT" | "MERGIN_COMMAND" | "DEVICE" };

export type PositionDraft={longitude:number|null;latitude:number|null;reason:string;accuracyMetres?:number|null};
export function BoulderPositionEditor({ place, open, mapMarker, onMapChange, onClose, onDone, initialDraft, onDraft }: {
  initialDraft?:PositionDraft|undefined;onDraft?:((draft:PositionDraft)=>void)|undefined;
  place: Boulder; open: boolean; mapMarker: [number, number] | undefined;
  onMapChange:(state:WorkspaceMapEditing|undefined)=>void;
  onClose: () => void; onDone: (notice?: string) => void;
}) {
  const {t,dateLocale,tm}=useLanguage();
  const offline = useRockdevOffline();
  const [longitude, setLongitude] = useState<number | null>(initialDraft?initialDraft.longitude:place.location?.coordinates[0] ?? null);
  const [latitude, setLatitude] = useState<number | null>(initialDraft?initialDraft.latitude:place.location?.coordinates[1] ?? null);
  const [gps, setGps] = useState<{ accuracyMetres: number; observedAt: string }>();
  const [accuracyMetres,setAccuracyMetres]=useState<number|null>(initialDraft?.accuracyMetres??null);
  const [reason, setReason] = useState(initialDraft?.reason??"");
  useEffect(()=>{onDraft?.({longitude,latitude,reason,accuracyMetres});},[longitude,latitude,reason,accuracyMetres,onDraft]);
  const [reviewed, setReviewed] = useState<Reviewed>();
  const [attempted, setAttempted] = useState(false);
  const [canRevise, setCanRevise] = useState(false);
  const [busy, setBusy] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState<string>();
  const fixGeneration = useRef(0);

  useEffect(() => {
    fixGeneration.current += 1;
    setLocating(false);
    return () => { fixGeneration.current += 1; };
  }, [open]);

  const locate = () => {
    if (!navigator.geolocation) { setError("This browser does not provide GPS. Enter the coordinates or use a map marker."); return; }
    setLocating(true); setError(undefined);
    const generation = ++fixGeneration.current;
    navigator.geolocation.getCurrentPosition(position => {
      if (generation !== fixGeneration.current) return;
      setLocating(false);
      try {
        if (!Number.isFinite(position.coords.accuracy) || position.coords.accuracy < 0 || position.coords.accuracy > 100) {
          throw new Error("GPS accuracy must be 100 metres or better. Try another fix or enter a manual position.");
        }
        const observedAt = new Date(position.timestamp).toISOString();
        const checked = RockdevBoulderPositionRequestSchema.parse({ mutationId: crypto.randomUUID(),
          expectedAggregateRevision: place.aggregateRevision, expectedGeometryRevision: place.geometryRevision,
          location: { type: "Point", coordinates: [position.coords.longitude, position.coords.latitude] },
          positionSource: "GPS", accuracyMetres: position.coords.accuracy, observedAt });
        setLongitude(checked.location.coordinates[0]); setLatitude(checked.location.coordinates[1]);
        setGps({ accuracyMetres: position.coords.accuracy, observedAt });
        setAccuracyMetres(position.coords.accuracy);
      } catch (caught) { setError(caught instanceof Error ? caught.message : "This GPS fix is invalid"); }
    }, failure => {
      if (generation !== fixGeneration.current) return;
      setLocating(false); setError(`GPS unavailable: ${failure.message}. You can enter a manual position.`);
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 });
  };

  const review = async () => {
    setBusy(true); setError(undefined);
    try {
      if (longitude === null || latitude === null) throw new Error("Enter both latitude and longitude");
      const observation: Observation = { location: { type: "Point", coordinates: [longitude, latitude] },
        positionSource: gps ? "GPS" : "MANUAL", observedAt: gps?.observedAt ?? new Date().toISOString(),
        ...(accuracyMetres===null?{}:{accuracyMetres}) };
      const mutationId = crypto.randomUUID();
      if (offline.online) {
        const detail = await loadPlaceDetail(place.placeId);
        const capability = detail.capabilities.position;
        if (detail.place.kind !== "BOULDER") throw new Error("This place is no longer a Boulder");
        if (capability.transport === "BLOCKED") {
          const explanations: Record<string, string> = {
            relocation_requires_curator: "A curator must relocate a Boulder that already has a position.",
            permission_denied: "Your current access does not permit Boulder positioning.",
            command_pending: "This Boulder already has a pending Mergin change. Wait for reconciliation and refresh.",
            blocked_ancestor: "This Boulder is inside a place that does not currently allow position changes.",
            mergin_source_unavailable: "The current Mergin source is unavailable. Refresh after its connection is restored.",
            command_workflows_unavailable: "Mergin changes are not enabled yet.",
          };
          throw new Error(explanations[capability.reason] ?? "Boulder positioning is unavailable. Refresh this place to see its current state.");
        }
        if (capability.transport === "OFFLINE_SYNC_V3") throw new Error("Reconnect before positioning this Boulder");
        if (capability.transport === "MERGIN_COMMAND" && !reason.trim()) throw new Error("Enter a reason for this Mergin change");
        const request = RockdevBoulderPositionRequestSchema.parse({ mutationId, ...observation,
          expectedAggregateRevision: detail.place.aggregateRevision, expectedGeometryRevision: detail.place.geometryRevision,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
          ...(capability.transport === "MERGIN_COMMAND" ? { expectedSourceProjectVersion: capability.expectedSourceProjectVersion } : {}) });
        setReviewed({ request, transport: capability.transport });
      } else {
        setReviewed({request:RockdevBoulderPositionRequestSchema.parse({mutationId,...observation,
          expectedAggregateRevision:place.aggregateRevision,expectedGeometryRevision:place.geometryRevision,
          ...(reason.trim()?{reason:reason.trim()}:{})}),transport:"DEVICE"});
      }
      setAttempted(false); setCanRevise(true);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not review this position"); }
    finally { setBusy(false); }
  };

  const submit = async () => {
    if (!reviewed || busy) return;
    setBusy(true); setAttempted(true); setCanRevise(false); setError(undefined);
    try {
      if(reviewed.transport==="DEVICE"){
        const {mutationId,...request}=reviewed.request;
        await offline.queueOperations([{...request,kind:"BOULDER_POSITION",operationId:mutationId,
          observedAt:request.observedAt??new Date().toISOString(),placeId:place.placeId}]);
        onDone("Boulder position saved on this device.");
      }else{
        if (!offline.online) throw new Error("Connect to retry this reviewed position. Its original request is retained.");
        const result = await positionBoulder(place.placeId, reviewed.request);
        onDone("command" in result ? `Boulder position sent to Mergin (${result.command.status}). Its progress is shown under Mergin changes.`
          : result.replayed ? "The previously saved Boulder position was recovered." : "Boulder position updated.");
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save this position");
      setCanRevise([400, 401, 403, 404, 409, 422].includes((caught as { status?: number }).status ?? 0));
    } finally { setBusy(false); }
  };

  const pick=useCallback((lng:number,lat:number)=>{if(reviewed||busy||locating)return;setLongitude(lng);setLatitude(lat);setGps(undefined);setAccuracyMetres(null);},[reviewed,busy,locating]);
  useEffect(()=>{onMapChange(open?{coordinatePicking:!reviewed&&!busy&&!locating,onCoordinatePick:pick,
    ...(longitude!==null&&latitude!==null?{marker:[longitude,latitude] as [number,number]}:{})}:undefined);return()=>onMapChange(undefined);
  },[open,reviewed,busy,locating,pick,longitude,latitude,onMapChange]);
  return <WorkspacePanel title={t("Position {value1}", {value1: place.name})} open={open} onClose={()=>{if(!busy)onClose();}}>
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      {error ? <Alert type="error" message={tm(error)} /> : null}
      {!reviewed ? <>
        <Typography.Paragraph>{t("Click the map, enter coordinates, or capture a GPS fix. Review the position before saving it.")}</Typography.Paragraph>
        <Space wrap>
          <label>{t("Latitude")}<InputNumber aria-label={t("Boulder latitude")} min={-90} max={90} value={latitude} disabled={busy || locating}
            onChange={value => { setLatitude(value); setGps(undefined);setAccuracyMetres(null); }} /></label>
          <label>{t("Longitude")}<InputNumber aria-label={t("Boulder longitude")} min={-180} max={180} value={longitude} disabled={busy || locating}
            onChange={value => { setLongitude(value); setGps(undefined);setAccuracyMetres(null); }} /></label>
        </Space>
        <Space wrap>
          <Button icon={<Crosshair size={16} />} loading={locating} disabled={busy} onClick={locate}>{t("Capture GPS position")}</Button>
          <Button icon={<MapPin size={16} />} disabled={!mapMarker || busy || locating} onClick={() => {
            if (mapMarker) { setLongitude(mapMarker[0]); setLatitude(mapMarker[1]); setGps(undefined);setAccuracyMetres(null); }
          }}>{t("Use map marker")}</Button>
        </Space>
        <label>{t("Position uncertainty (metres)")}<InputNumber aria-label={t("Position uncertainty (metres)")}
          min={0} max={100} value={accuracyMetres} disabled={busy||locating||Boolean(gps)}
          onChange={setAccuracyMetres} /></label>
        <Typography.Text type="secondary">{t("Enter a supported radius around this position, or leave it blank if unknown. An approximate position can still help learning about the surrounding area.")}</Typography.Text>
        {gps ? <Typography.Text type="secondary">{t("GPS accuracy {value1} m · observed {value2}", {value1: gps.accuracyMetres.toFixed(1), value2: new Date(gps.observedAt).toLocaleString(dateLocale)})}</Typography.Text> : null}
        {offline.online ? <Input.TextArea aria-label={t("Position reason")} placeholder={t("Reason for this position (required for a Mergin change)")} maxLength={2000}
          value={reason} disabled={busy || locating} onChange={event => setReason(event.target.value)} /> : null}
        <Button type="primary" loading={busy} disabled={locating} onClick={() => void review()}>{t("Review position")}</Button>
      </> : <>
        <Descriptions size="small" column={1} items={[
          { key: "position", label: t("Latitude, longitude"), children: `${reviewed.request.location.coordinates[1]}, ${reviewed.request.location.coordinates[0]}` },
          { key: "source", label: t("Position source"), children: reviewed.request.positionSource === "GPS" ? t("GPS · {value1} m accuracy",{value1:reviewed.request.accuracyMetres?.toFixed(1)??t("Unknown")}) : t("Manual") },
          { key: "uncertainty",label:t("Position uncertainty (metres)"),children:reviewed.request.accuracyMetres??t("Unknown") },
          { key: "observed", label: t("Observed"), children: new Date(reviewed.request.observedAt!).toLocaleString(dateLocale) },
          ...(reviewed.request.reason ? [{ key: "reason", label: t("Reason"), children: reviewed.request.reason }] : []),
        ]} />
        <Typography.Paragraph>{reviewed.transport === "DIRECT" ? t("Saving updates this Boulder and its derived parent boundaries.") : reviewed.transport==="DEVICE" ? t("Saving keeps this position on your device until Rockdev checks it when connected.") : t("Mergin will publish and reconcile this position before it appears in Rockdev.")}</Typography.Paragraph>
        {attempted && !canRevise ? <Alert type="info" message={t("Retry uses the same reviewed position. You can close this panel and resume from the draft notice.")} /> : null}
        <Space wrap>
          <Button type="primary" loading={busy} onClick={() => void submit()}>{attempted ? t("Retry reviewed position") : t("Save reviewed position")}</Button>
          <Button disabled={busy || !canRevise} onClick={() => { setReviewed(undefined); setAttempted(false); setError(undefined); }}>{t("Edit and review again")}</Button>
        </Space>
      </>}
      {!attempted?<Button disabled={busy} onClick={()=>onDone()}>{t("Discard draft")}</Button>:null}
    </Space>
  </WorkspacePanel>;
}
