import { useEffect, useState } from "react";
import { Alert, Button } from "antd";
import { PhotoPicker, usePhotoUploads } from "./PhotoUploads.js";
import { boulderPhotoKey, pendingPhotos } from "./photo-upload-queue.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";

export function BoulderPhotoUploads({ boulderId, canAdd, available, photos }: {
  boulderId: string; canAdd: boolean; available: boolean; photos: readonly { blobSha256: string }[];
}) {
  const key = boulderPhotoKey(boulderId), { queue, draft } = usePhotoUploads(key), offline = useRockdevOffline();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (draft.placeId !== boulderId) queue.bind(key, boulderId); }, [queue, key, boulderId, draft.placeId]);
  useEffect(() => { queue.acknowledge(key, photos); }, [queue, key, photos]);
  const saveOffline = async () => {
    if (saving) return;
    setSaving(true); setError(undefined);
    try {
      const workspace = offline.snapshot?.workspace;
      const place = workspace?.placeHierarchy.places.find(item => item.placeId === boulderId && item.kind === "BOULDER");
      const assignment = workspace?.placeAssignments.find(item => item.placeId === boulderId);
      if (!place || !assignment) throw new Error("Save this boulder's field assignment before adding photos offline.");
      const selected = await queue.offlinePhotos(key, { referenceKind: "ASSIGNED_PLACE", placeId: boulderId,
        sourceFeatureId: assignment.sourceFeatureId, expectedAggregateRevision: place.aggregateRevision, expectedGeometryRevision: place.geometryRevision });
      const batch = await offline.queueOperations(selected.operations, selected.objects);
      queue.queued(key, batch.batchId);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not queue photos."); }
    finally { setSaving(false); }
  };
  return <>
    <PhotoPicker draftKey={key} canAdd={canAdd} disabled={!available || saving} online={offline.online} uploadOnSelect />
    {!offline.online && canAdd && available && pendingPhotos(draft).length > 0 ?
      <Button loading={saving} disabled={!offline.unlocked} onClick={() => void saveOffline()}>Save photos for sync</Button> : null}
    {offline.online && canAdd && available && pendingPhotos(draft).some(photo => photo.state === "SELECTED") ?
      <Button loading={draft.running} onClick={() => void queue.upload(key)}>Upload selected photos</Button> : null}
    {error ? <Alert type="error" message={error} /> : null}
  </>;
}
