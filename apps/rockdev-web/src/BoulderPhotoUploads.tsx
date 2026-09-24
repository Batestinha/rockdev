import { useEffect } from "react";
import { Alert, Button } from "antd";
import { PhotoPicker, usePhotoUploads } from "./PhotoUploads.js";
import { boulderPhotoKey, pendingPhotos } from "./photo-upload-queue.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";

export function BoulderPhotoUploads({ boulderId, canAdd, available, photos }: {
  boulderId: string; canAdd: boolean; available: boolean; photos: readonly { blobSha256: string }[];
}) {
  const key = boulderPhotoKey(boulderId), { queue, draft } = usePhotoUploads(key), offline = useRockdevOffline();
  useEffect(() => { if (draft.placeId !== boulderId) queue.bind(key, boulderId); }, [queue, key, boulderId, draft.placeId]);
  useEffect(() => { queue.acknowledge(key, photos); }, [queue, key, photos]);
  return <>
    <PhotoPicker draftKey={key} canAdd={canAdd} disabled={!available} online={offline.online} uploadOnSelect />
    {!offline.online && canAdd && available && pendingPhotos(draft).length > 0 ?
      <Alert type="info" message="Selected photos stay on this device. Reconnect to upload them."/> : null}
    {offline.online && canAdd && available && pendingPhotos(draft).some(photo => photo.state === "SELECTED") ?
      <Button loading={draft.running} onClick={() => void queue.upload(key)}>Upload selected photos</Button> : null}
  </>;
}
