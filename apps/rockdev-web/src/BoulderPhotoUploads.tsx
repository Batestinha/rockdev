import { Alert, Button } from "@topomare/ui";
import {useLanguage} from './language.js';
import { useEffect,useState } from "react";

import { PhotoPicker, usePhotoUploads } from "./PhotoUploads.js";
import { boulderPhotoKey, pendingPhotos } from "./photo-upload-queue.js";
import {SavedPhotoDrafts} from "./SavedPhotoDrafts.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";

export function BoulderPhotoUploads({ boulderId, canAdd, available, photos }: {
  boulderId: string; canAdd: boolean; available: boolean; photos: readonly { blobSha256: string }[];
}) {
  const {t,tm}=useLanguage();
  const key = boulderPhotoKey(boulderId), { queue, draft } = usePhotoUploads(key), offline = useRockdevOffline();
  useEffect(() => { if (draft.placeId !== boulderId) queue.bind(key, boulderId); }, [queue, key, boulderId, draft.placeId]);
  useEffect(() => {
    const receipts=offline.queue.flatMap(entry=>(entry.batch.schemaVersion===9||entry.batch.schemaVersion===10)&&entry.batch.accountId===offline.actorId&&
      entry.receipt&&"schemaVersion" in entry.receipt&&(entry.receipt.schemaVersion===9||entry.receipt.schemaVersion===10)?entry.receipt.results
        .filter(result=>{
          const photo=(entry.batch.schemaVersion===9||entry.batch.schemaVersion===10)?entry.batch.operations.find(operation=>"operationId" in result&&operation.operationId===result.operationId):undefined;
          if(result.status!=="APPLIED"||!result.blobSha256||photo?.kind!=="PHOTO_ADD")return false;
          if(photo.boulder.referenceKind==="PLACE")return photo.boulder.placeId===boulderId;
          const localPlaceId=photo.boulder.localPlaceId;
          return entry.receipt&&"results" in entry.receipt&&entry.receipt.results.some(value=>
            "localPlaceId" in value&&value.localPlaceId===localPlaceId&&value.recordId===boulderId);
        }).map(result=>({blobSha256:result.blobSha256!})):[]);
    queue.acknowledge(key,[...photos,...receipts]);
  }, [queue,key,photos,offline.queue,offline.actorId,boulderId]);
  const [error,setError]=useState<string>(),[saving,setSaving]=useState(false);
  const save=async()=>{
    setSaving(true);setError(undefined);
    try{
      const selected=await queue.offlinePhotosV9(key,{referenceKind:"PLACE",placeId:boulderId});
      const batch=await offline.queueOperations(selected.operations,selected.objects);
      queue.queued(key,batch.batchId);
    }catch(caught){setError(caught instanceof Error?caught.message:"Photos could not be saved");}
    finally{setSaving(false);}
  };
  const allowed=offline.online?canAdd:offline.canCapture("rockdev.photo.add");
  return <>
    <PhotoPicker draftKey={key} canAdd={allowed} disabled={!available||saving} online={offline.online} uploadOnSelect />
    {!offline.online && allowed && available && pendingPhotos(draft).length > 0 ?
      <Button variant="primary" busy={saving||draft.running} onClick={()=>void save()}>{t("Save photos on device")}</Button> : null}
    {error?<Alert tone="error" title={tm(error)} />:null}
    <SavedPhotoDrafts boulderId={boulderId}/>
    {offline.online && canAdd && available && pendingPhotos(draft).some(photo => photo.state === "SELECTED") ?
      <Button busy={draft.running} onClick={() => void queue.upload(key)}>{t("Upload selected photos")}</Button> : null}
  </>;
}
