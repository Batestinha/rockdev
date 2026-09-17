import {WorkspacePanel} from "./WorkspacePanel.js";
import type {WorkspaceMapEditing} from "./workspace-map-editing.js";
import {
  RockdevBoulderPositionRequestSchema, RockdevOfflineOperationV4Schema,
  type RockdevOfflineOperationV4, type RockdevPlaceV3,
} from "@topomare/rockdev-contracts";
import { Alert, Button, Descriptions, Input, InputNumber, Space, Typography } from "antd";
import { Crosshair, MapPin } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { loadPlaceDetail, positionBoulder } from "./place-api.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";

type Boulder = Extract<RockdevPlaceV3, { kind: "BOULDER" }>;
type PositionRequest = z.infer<typeof RockdevBoulderPositionRequestSchema>;
type Observation = Pick<PositionRequest, "location" | "positionSource" | "accuracyMetres" | "observedAt">;
type Reviewed = { request: PositionRequest; transport: "DIRECT" | "MERGIN_COMMAND" } |
  { request: PositionRequest; transport: "OFFLINE"; operation: RockdevOfflineOperationV4; projectId: string; projectVersion: number };

export function BoulderPositionEditor({ place, open, mapMarker, onMapChange, onClose, onDone }: {
  place: Boulder; open: boolean; mapMarker: [number, number] | undefined;
  onMapChange:(state:WorkspaceMapEditing|undefined)=>void;
  onClose: () => void; onDone: (notice?: string) => void;
}) {
  const offline = useRockdevOffline();
  const [longitude, setLongitude] = useState<number | null>(place.location?.coordinates[0] ?? null);
  const [latitude, setLatitude] = useState<number | null>(place.location?.coordinates[1] ?? null);
  const [gps, setGps] = useState<{ accuracyMetres: number; observedAt: string }>();
  const [reason, setReason] = useState("");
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
        ...(gps ? { accuracyMetres: gps.accuracyMetres } : {}) };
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
        if (capability.transport === "OFFLINE_SYNC_V3") throw new Error("This position must be recorded in its assigned offline workspace");
        if (capability.transport === "MERGIN_COMMAND" && !reason.trim()) throw new Error("Enter a reason for this Mergin change");
        const request = RockdevBoulderPositionRequestSchema.parse({ mutationId, ...observation,
          expectedAggregateRevision: detail.place.aggregateRevision, expectedGeometryRevision: detail.place.geometryRevision,
          ...(reason.trim() ? { reason: reason.trim() } : {}),
          ...(capability.transport === "MERGIN_COMMAND" ? { expectedSourceProjectVersion: capability.expectedSourceProjectVersion } : {}) });
        setReviewed({ request, transport: capability.transport });
      } else {
        const workspace = offline.snapshot?.workspace;
        const assignment = workspace?.placeAssignments.find(row => row.placeId === place.placeId);
        const saved = workspace?.placeHierarchy.places.find(row => row.placeId === place.placeId);
        if (!offline.unlocked || !workspace || workspace.schemaVersion !== 7 || workspace.projectId === null ||
            workspace.projectVersion === null || !assignment || !saved || saved.kind !== "BOULDER" ||
            (saved.source !== "MERGIN" && assignment.projectionId === undefined)) {
          throw new Error("Unlock an offline workspace containing this Boulder assignment before recording its position");
        }
        const request = RockdevBoulderPositionRequestSchema.parse({ mutationId, ...observation,
          expectedAggregateRevision: saved.aggregateRevision, expectedGeometryRevision: saved.geometryRevision });
        const operation = RockdevOfflineOperationV4Schema.parse({ kind: "BOULDER_POSITION", operationId: mutationId,
          target: { referenceKind: "ASSIGNED_PLACE", placeId: place.placeId, sourceFeatureId: assignment.sourceFeatureId,
            expectedAggregateRevision: saved.aggregateRevision, expectedGeometryRevision: saved.geometryRevision }, ...observation });
        setReviewed({ request, transport: "OFFLINE", operation, projectId: workspace.projectId, projectVersion: workspace.projectVersion });
      }
      setAttempted(false); setCanRevise(true);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not review this position"); }
    finally { setBusy(false); }
  };

  const submit = async () => {
    if (!reviewed || busy) return;
    setBusy(true); setAttempted(true); setCanRevise(false); setError(undefined);
    try {
      if (reviewed.transport === "OFFLINE") {
        if (!offline.unlocked || offline.snapshot?.workspace.projectId !== reviewed.projectId) {
          throw new Error("Unlock the same field workspace before saving this reviewed position");
        }
        if (offline.snapshot.workspace.projectVersion !== reviewed.projectVersion) {
          throw Object.assign(new Error("The downloaded field workspace changed. Review the position again."), { status: 409 });
        }
        await offline.queueOperations([reviewed.operation]);
        onDone("Boulder position queued for field synchronization. It will appear after Mergin reconciliation.");
      } else {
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

  const pick=useCallback((lng:number,lat:number)=>{if(reviewed||busy||locating)return;setLongitude(lng);setLatitude(lat);setGps(undefined);},[reviewed,busy,locating]);
  useEffect(()=>{onMapChange(open?{coordinatePicking:!reviewed&&!busy&&!locating,onCoordinatePick:pick,
    ...(longitude!==null&&latitude!==null?{marker:[longitude,latitude] as [number,number]}:{})}:undefined);return()=>onMapChange(undefined);
  },[open,reviewed,busy,locating,pick,longitude,latitude,onMapChange]);
  return <WorkspacePanel title={`Position ${place.name}`} open={open} onClose={()=>{if(!busy)onClose();}}>
    <Space direction="vertical" size="middle" style={{ width: "100%" }}>
      {error ? <Alert type="error" message={error} /> : null}
      {!reviewed ? <>
        <Typography.Paragraph>Click the map, enter coordinates, or capture a GPS fix. Review the position before saving it.</Typography.Paragraph>
        <Space wrap>
          <label>Latitude<InputNumber aria-label="Boulder latitude" min={-90} max={90} value={latitude} disabled={busy || locating}
            onChange={value => { setLatitude(value); setGps(undefined); }} /></label>
          <label>Longitude<InputNumber aria-label="Boulder longitude" min={-180} max={180} value={longitude} disabled={busy || locating}
            onChange={value => { setLongitude(value); setGps(undefined); }} /></label>
        </Space>
        <Space wrap>
          <Button icon={<Crosshair size={16} />} loading={locating} disabled={busy} onClick={locate}>Capture GPS position</Button>
          <Button icon={<MapPin size={16} />} disabled={!mapMarker || busy || locating} onClick={() => {
            if (mapMarker) { setLongitude(mapMarker[0]); setLatitude(mapMarker[1]); setGps(undefined); }
          }}>Use map marker</Button>
        </Space>
        {gps ? <Typography.Text type="secondary">GPS accuracy {gps.accuracyMetres.toFixed(1)} m · observed {new Date(gps.observedAt).toLocaleString()}</Typography.Text> : null}
        {offline.online ? <Input.TextArea aria-label="Position reason" placeholder="Reason for this position (required for a Mergin change)" maxLength={2000}
          value={reason} disabled={busy || locating} onChange={event => setReason(event.target.value)} /> : null}
        <Button type="primary" loading={busy} disabled={locating} onClick={() => void review()}>Review position</Button>
      </> : <>
        <Descriptions size="small" column={1} items={[
          { key: "position", label: "Latitude, longitude", children: `${reviewed.request.location.coordinates[1]}, ${reviewed.request.location.coordinates[0]}` },
          { key: "source", label: "Position source", children: reviewed.request.positionSource === "GPS" ? `GPS · ${reviewed.request.accuracyMetres?.toFixed(1)} m accuracy` : "Manual" },
          { key: "observed", label: "Observed", children: new Date(reviewed.request.observedAt!).toLocaleString() },
          ...(reviewed.request.reason ? [{ key: "reason", label: "Reason", children: reviewed.request.reason }] : []),
        ]} />
        <Typography.Paragraph>{reviewed.transport === "DIRECT" ? "Saving updates this Boulder and its derived parent boundaries."
          : reviewed.transport === "OFFLINE" ? "This change will be kept in the encrypted field queue for synchronization."
            : "Mergin will publish and reconcile this position before it appears in Rockdev."}</Typography.Paragraph>
        {attempted && !canRevise ? <Alert type="info" message="Retry uses the same reviewed position. You can close this panel and resume from the draft notice." /> : null}
        <Space wrap>
          <Button type="primary" loading={busy} onClick={() => void submit()}>{attempted ? "Retry reviewed position" : reviewed.transport === "OFFLINE" ? "Queue reviewed position" : "Save reviewed position"}</Button>
          <Button disabled={busy || !canRevise} onClick={() => { setReviewed(undefined); setAttempted(false); setError(undefined); }}>Edit and review again</Button>
        </Space>
      </>}
      {!attempted?<Button disabled={busy} onClick={()=>onDone()}>Discard draft</Button>:null}
    </Space>
  </WorkspacePanel>;
}
