import {useLanguage} from './language.js';
import {ZodError} from "zod";
import {useState} from "react";
import {Alert,Button,Popconfirm,Space,Typography} from "antd";
import {ROCKDEV_OFFLINE_MARKUP_MAXIMUM_PIXELS,type RockdevOfflineOperationV9} from "@topomare/rockdev-contracts";
import {useRockdevOffline} from "./RockdevOfflineContext.js";
import {photoDeclaration} from "./media-api.js";
import {PhotoSourcePicker} from './PhotoSourcePicker.js';

type Replacement=Extract<RockdevOfflineOperationV9,{kind:"PHOTO_REPLACEMENT"}>;

export function OfflinePhotoReplacementCapture({photoId,boulderId}:{photoId:string;boulderId:string}){
  const {t,tm}=useLanguage();
  const offline=useRockdevOffline(),[selecting,setSelecting]=useState(false),[file,setFile]=useState<File>();
  const [saving,setSaving]=useState(false),[error,setError]=useState<string>();
  const workspace=offline.snapshot?.workspace;
  const source=Object.values(offline.snapshot?.mediaByPlace??{}).flatMap(media=>media.boulders.flatMap(boulder=>boulder.photos))
    .find(photo=>photo.id===photoId);
  const allowed=offline.canCapture("rockdev.photo.add")&&offline.canCapture("rockdev.topo.draw");
  if(!allowed||(workspace?.schemaVersion!==12&&workspace?.schemaVersion!==13)||!source)return null;
  const save=async()=>{
    if(!file)return;setSaving(true);setError(undefined);
    try{
      if(file.size>33_554_432||!["image/jpeg","image/png","image/webp"].includes(file.type))
        throw new Error("Choose a JPEG, PNG or WebP photo of at most 32 MiB");
      const declaration=await photoDeclaration(file),problems=workspace.fieldProblems.filter(problem=>
        problem.photoId===photoId&&problem.archiveState==="ACTIVE");
      if(problems.length&&declaration.width*declaration.height>ROCKDEV_OFFLINE_MARKUP_MAXIMUM_PIXELS)
        throw new Error("Choose a photo of at most 20 megapixels to redraw the carried problems");
      const drawing=workspace.drawingBases.find(item=>item.photoId===photoId);
      const localPhotoId=crypto.randomUUID(),bytes=new Uint8Array(await file.arrayBuffer()),now=new Date().toISOString();
      const operation:Replacement={kind:"PHOTO_REPLACEMENT",operationId:crypto.randomUUID(),localReplacementId:crypto.randomUUID(),
        localPhotoId,observedAt:now,boulder:{referenceKind:"PLACE",placeId:boulderId},sourcePhotoId:photoId,
        sourceBlobSha256:source.blobSha256,sourceDrawing:drawing?{drawingDocumentId:drawing.drawingDocumentId,
          lifecycleRevision:drawing.lifecycleRevision,revisionId:drawing.revisionId}:null,sourceProblems:problems,
        photo:{...declaration,fileName:file.name,byteSize:bytes.length,mimeType:file.type as "image/jpeg"|"image/png"|"image/webp",capturedAt:now}};
      const extension=file.type==="image/png"?"png":file.type==="image/webp"?"webp":"jpg";
      await offline.queueOperations([operation],[{manifest:{objectId:localPhotoId,kind:"PHOTO",relativePath:`photos/${localPhotoId}.${extension}`,
        sha256:declaration.sha256,byteSize:bytes.length,mimeType:operation.photo.mimeType},bytes}]);
      setFile(undefined);setSelecting(false);
    }catch(caught){setError(caught instanceof ZodError?caught.issues[0]?.message:caught instanceof Error?caught.message:"The replacement could not be saved. Its source is retained.");}
    finally{setSaving(false);}
  };
  return <Space direction="vertical" className="site-detail-stack">
    {!selecting?<Button onClick={()=>setSelecting(true)}>{t("Replace saved photo on device")}</Button>:<>
      <Typography.Text>{t("The original photo and problem details remain available. Redraw each carried problem before confirming the replacement.")}</Typography.Text>
      <PhotoSourcePicker label="Replacement photo selection" inputLabel="Replacement photo" disabled={saving}
        onFiles={files=>{setFile(files[0]);setError(undefined);}}/>
      {file?<Typography.Text>{file.name}</Typography.Text>:null}
      <Space><Button type="primary" loading={saving} disabled={!file} onClick={()=>void save()}>{t("Save replacement on device")}</Button>
        <Button disabled={saving} onClick={()=>{setSelecting(false);setFile(undefined);}}>{t("Cancel")}</Button></Space>
    </>}
    {error?<Alert type="warning" message={tm(error)}/>:null}
  </Space>;
}

export function OfflinePhotoReplacementConfirmation({operation,batchId}:{operation:Replacement;batchId:string}){
  const {t,tm}=useLanguage();
  const offline=useRockdevOffline(),[saving,setSaving]=useState(false),[error,setError]=useState<string>();
  const entries=offline.queue.filter(entry=>(entry.batch.schemaVersion===9||entry.batch.schemaVersion===10)&&entry.batch.accountId===offline.actorId);
  const confirmation=entries.flatMap(entry=>(entry.batch.schemaVersion===9||entry.batch.schemaVersion===10)?entry.batch.operations.filter(item=>
    item.kind==="PHOTO_REPLACEMENT_CONFIRM"&&item.replacement.batchId===batchId&&item.replacement.operationId===operation.operationId)
    .map(item=>({item,receipt:entry.receipt&&"schemaVersion" in entry.receipt&&(entry.receipt.schemaVersion===9||entry.receipt.schemaVersion===10)?
      entry.receipt.results.find(result=>result.operationId===item.operationId):undefined})):[])[0];
  const drawn=new Set(entries.flatMap(entry=>(entry.batch.schemaVersion===9||entry.batch.schemaVersion===10)?entry.batch.operations.filter(item=>
    item.kind==="TOPO_MARKUP"&&item.photo.referenceKind==="JOURNAL_PHOTO"&&item.photo.batchId===batchId&&
      item.photo.operationId===operation.operationId&&item.problemTarget).map(item=>item.kind==="TOPO_MARKUP"?item.problemTarget!.sourceProblemId:""):[]));
  const complete=operation.sourceProblems.every(problem=>drawn.has(problem.problemId));
  const confirm=async()=>{setSaving(true);setError(undefined);try{
    await offline.queueOperations([{kind:"PHOTO_REPLACEMENT_CONFIRM",operationId:crypto.randomUUID(),observedAt:new Date().toISOString(),
      replacement:{batchId,operationId:operation.operationId,localReplacementId:operation.localReplacementId}}]);
  }catch(caught){setError(caught instanceof ZodError?caught.issues[0]?.message:caught instanceof Error?caught.message:"Confirmation could not be retained");}finally{setSaving(false);}};
  return <Space direction="vertical" className="site-detail-stack">
    <Typography.Text>{t("{value1} of {value2} carried problems drawn on device", {value1: drawn.size, value2: operation.sourceProblems.length})}</Typography.Text>
    {confirmation?<Alert type={confirmation.receipt?.status==="APPLIED"?"success":
        ["STALE","REVOKED","REJECTED"].includes(confirmation.receipt?.status??"")?"warning":"info"}
      message={confirmation.receipt?.status==="APPLIED" ? t("Replacement confirmed in Rockdev") : ["STALE","REVOKED","REJECTED"].includes(confirmation.receipt?.status??"") ? t("Replacement needs review") : t("Confirmation saved on device")}
      description={["STALE","REVOKED","REJECTED"].includes(confirmation.receipt?.status??"") ? t("Review the original photo's replacement when connected. The device photo and drawings remain available here.") : t("Rockdev verifies the native drawing and current grants before publishing. Original photo and problem versions are retained.")}/>:
      <Popconfirm title={t("Confirm this replacement when connected?")} okText={t("Save confirmation")} cancelText={t("Keep draft")}
        description={t("Rockdev will verify every carried drawing before replacing the active photo. Original versions remain in history.")}
        onConfirm={()=>void confirm()}>
        <Button loading={saving} disabled={!complete||!offline.canCapture("rockdev.photo.add")||!offline.canCapture("rockdev.topo.draw")}>{t("Confirm replacement when connected")}</Button>
      </Popconfirm>}
    {error?<Alert type="warning" message={tm(error)}/>:null}
  </Space>;
}
