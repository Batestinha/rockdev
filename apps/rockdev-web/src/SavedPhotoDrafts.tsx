import {useLanguage} from './language.js';
import {useEffect,useState} from "react";
import {Alert,Button,Card,Image,Space,Tag,Typography} from "antd";
import type {RockdevOfflineOperationV9} from "@topomare/rockdev-contracts";
import {useRockdevOffline} from "./RockdevOfflineContext.js";
import {OfflinePhotoReplacementConfirmation} from "./OfflinePhotoReplacement.js";
import {OfflinePhotoMarkup} from "./OfflinePhotoMarkup.js";
import {IncrementalSha256} from "./sha256-incremental.js";

type PhotoDraft=Extract<RockdevOfflineOperationV9,{kind:"PHOTO_ADD"|"PHOTO_REPLACEMENT"}>;
type MarkupDraft=Extract<RockdevOfflineOperationV9,{kind:"TOPO_MARKUP"}>;
function SavedMarkup({operation}:{operation:MarkupDraft}){
  const {t,tm}=useLanguage();
  const offline=useRockdevOffline(),[url,setUrl]=useState<string>(),[error,setError]=useState<string>();
  useEffect(()=>()=>{if(url)URL.revokeObjectURL(url);},[url]);
  const open=async()=>{
    try{
      if(operation.photo.referenceKind!=="PHOTO")return;
      const bytes=await offline.protectedObject(operation.photo.photoId);
      if(!bytes)throw new Error("The original photo is unavailable. The drawing journal has been retained.");
      if(new IncrementalSha256().update(bytes).digestHex()!==operation.markup.image.sha256)
        throw new Error("The original photo failed its integrity check. The drawing journal has been retained.");
      const blob=new Blob([Uint8Array.from(bytes)]);
      setUrl(URL.createObjectURL(blob));setError(undefined);
    }catch(caught){setError(caught instanceof Error?caught.message:"The saved drawing could not open");}
  };
  return <Card size="small" aria-label={t("Device drawing {value1}", {value1: operation.problem.problemName??operation.localProblemId})}>
    <Typography.Text>{operation.problem.problemName??t("Device drawing")}</Typography.Text>
    {url?<OfflinePhotoMarkup image={operation.markup.image} reference={operation.photo} url={url}/>:
      <Button onClick={()=>void open()}>{t("Open device drawing")}</Button>}
    {error?<Alert type="warning" message={tm(error)}/>:null}
  </Card>;
}
function Photo({operation,status,batchId}:{operation:PhotoDraft;status?:string|undefined;batchId:string}){
  const {t,tm}=useLanguage();
  const offline=useRockdevOffline(),[url,setUrl]=useState<string>(),[error,setError]=useState<string>();
  useEffect(()=>()=>{if(url)URL.revokeObjectURL(url);},[url]);
  const open=async()=>{
    try{
      const bytes=await offline.protectedObject(operation.localPhotoId);
      if(!bytes)throw new Error("The saved photo file is unavailable. Its journal has been retained.");
      if(new IncrementalSha256().update(bytes).digestHex()!==operation.photo.sha256)
        throw new Error("The device photo failed its integrity check. Its journal has been retained.");
      setUrl(URL.createObjectURL(new Blob([Uint8Array.from(bytes)],{type:operation.photo.mimeType})));setError(undefined);
    }catch(caught){setError(caught instanceof Error?caught.message:"Saved photo could not open");}
  };
  return <Card size="small" aria-label={t("Device photo {value1}", {value1: operation.photo.fileName})}>
    <Space direction="vertical" className="site-detail-stack">
      <Space wrap><Typography.Text>{operation.photo.fileName}</Typography.Text>
        <Tag color={status==="APPLIED"?"green":["REJECTED","REVOKED","STALE"].includes(status??"")?"orange":"blue"}>
          {status==="APPLIED" ? t("Saved in Rockdev") : status==="REVOKED" ? t("Grant required") : status==="REJECTED" ? t("Needs review") : t("Saved on device")}
        </Tag></Space>
      <Typography.Text type="secondary">{t("{value1} MiB · {value2} × {value3} px", {value1: (operation.photo.byteSize/1048576).toFixed(1), value2: operation.photo.width, value3: operation.photo.height})}</Typography.Text>
      {url?<Image src={url} alt={t("Device photo {value1}", {value1: operation.photo.fileName})} className="boulder-photo rockdev-saved-photo"/>:
        <Button onClick={()=>void open()}>{t("Open device photo")}</Button>}
      {error?<Alert type="warning" message={tm(error)}/>:null}
      {url&&operation.kind==="PHOTO_REPLACEMENT"?<>{[...operation.sourceProblems].sort((a,b)=>BigInt(a.stableCode.slice(1))<BigInt(b.stableCode.slice(1))?-1:1).map((problem,index)=><div key={problem.problemId}>
        <Typography.Text>{problem.stableCode} · {problem.name??t("Carried problem")}</Typography.Text>
        <OfflinePhotoMarkup image={{sha256:operation.photo.sha256,width:operation.photo.width,height:operation.photo.height}}
          reference={{referenceKind:"JOURNAL_PHOTO",batchId,operationId:operation.operationId,localPhotoId:operation.localPhotoId}}
          url={url} carriedProblem={problem} carriedNumber={index+1}/></div>)}
        <OfflinePhotoReplacementConfirmation operation={operation} batchId={batchId}/></>:
        url?<OfflinePhotoMarkup image={{sha256:operation.photo.sha256,width:operation.photo.width,height:operation.photo.height}} reference={{referenceKind:"JOURNAL_PHOTO",batchId,
        operationId:operation.operationId,localPhotoId:operation.localPhotoId}} url={url}/>:null}
    </Space>
  </Card>;
}

/** Photos remain browsable through their original account journal after a
 * restart, synchronization, or removal of the map area. */
export function SavedPhotoDrafts({boulderId,batchId}:{boulderId?:string;batchId?:string}){
  const offline=useRockdevOffline();
  return <>{offline.queue.flatMap(entry=>{
    if((entry.batch.schemaVersion!==9&&entry.batch.schemaVersion!==10)||entry.batch.accountId!==offline.actorId||batchId&&entry.batch.batchId!==batchId)return [];
    const receipt=entry.receipt&&"schemaVersion" in entry.receipt&&(entry.receipt.schemaVersion===9||entry.receipt.schemaVersion===10)?entry.receipt:undefined;
    const photos=[...entry.batch.operations].filter((operation):operation is PhotoDraft=>{
      if(operation.kind!=="PHOTO_ADD"&&operation.kind!=="PHOTO_REPLACEMENT")return false;
      if(!boulderId)return true;
      if(operation.boulder.referenceKind==="PLACE")return operation.boulder.placeId===boulderId;
      const localPlaceId=operation.boulder.localPlaceId;
      return localPlaceId===boulderId||receipt?.results.some(result=>result.localPlaceId===localPlaceId&&result.recordId===boulderId)===true;
    }).map(operation=><Photo key={`${entry.batch.batchId}:${operation.operationId}`} operation={operation} batchId={entry.batch.batchId}
      status={receipt?.results.find(result=>result.operationId===operation.operationId)?.status}/>);
    const markups=boulderId?[]:[...entry.batch.operations].filter((operation):operation is MarkupDraft=>
      operation.kind==="TOPO_MARKUP"&&operation.photo.referenceKind==="PHOTO")
      .map(operation=><SavedMarkup key={`${entry.batch.batchId}:${operation.operationId}`} operation={operation}/>);
    return [...photos,...markups];
  })}</>;
}
