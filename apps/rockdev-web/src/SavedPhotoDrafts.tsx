import {useEffect,useState} from "react";
import {Alert,Button,Card,Image,Space,Tag,Typography} from "antd";
import type {RockdevOfflineOperationV9} from "@topomare/rockdev-contracts";
import {useRockdevOffline} from "./RockdevOfflineContext.js";

type PhotoDraft=Extract<RockdevOfflineOperationV9,{kind:"PHOTO_ADD"}>;
function Photo({operation,status}:{operation:PhotoDraft;status?:string|undefined}){
  const offline=useRockdevOffline(),[url,setUrl]=useState<string>(),[error,setError]=useState<string>();
  useEffect(()=>()=>{if(url)URL.revokeObjectURL(url);},[url]);
  const open=async()=>{
    try{
      const bytes=await offline.protectedObject(operation.localPhotoId);
      if(!bytes)throw new Error("The saved photo file is unavailable. Its journal has been retained.");
      setUrl(URL.createObjectURL(new Blob([Uint8Array.from(bytes)],{type:operation.photo.mimeType})));setError(undefined);
    }catch(caught){setError(caught instanceof Error?caught.message:"Saved photo could not open");}
  };
  return <Card size="small" aria-label={`Device photo ${operation.photo.fileName}`}>
    <Space direction="vertical" className="site-detail-stack">
      <Space wrap><Typography.Text>{operation.photo.fileName}</Typography.Text>
        <Tag color={status==="APPLIED"?"green":["REJECTED","REVOKED","STALE"].includes(status??"")?"orange":"blue"}>
          {status==="APPLIED"?"Saved in Rockdev":status==="REVOKED"?"Grant required":status==="REJECTED"?"Needs review":"Saved on device"}
        </Tag></Space>
      <Typography.Text type="secondary">{(operation.photo.byteSize/1048576).toFixed(1)} MiB · {operation.photo.width} × {operation.photo.height} px</Typography.Text>
      {url?<Image src={url} alt={`Device photo ${operation.photo.fileName}`} className="boulder-photo"/>:
        <Button onClick={()=>void open()}>Open device photo</Button>}
      {error?<Alert type="warning" message={error}/>:null}
    </Space>
  </Card>;
}

/** Photos remain browsable through their original account journal after a
 * restart, synchronization, or removal of the map area. */
export function SavedPhotoDrafts({boulderId,batchId}:{boulderId?:string;batchId?:string}){
  const offline=useRockdevOffline();
  return <>{offline.queue.flatMap(entry=>{
    if(entry.batch.schemaVersion!==9||entry.batch.accountId!==offline.actorId||batchId&&entry.batch.batchId!==batchId)return [];
    const receipt=entry.receipt&&"schemaVersion" in entry.receipt&&entry.receipt.schemaVersion===9?entry.receipt:undefined;
    return entry.batch.operations.filter((operation):operation is PhotoDraft=>{
      if(operation.kind!=="PHOTO_ADD")return false;
      if(!boulderId)return true;
      if(operation.boulder.referenceKind==="PLACE")return operation.boulder.placeId===boulderId;
      const localPlaceId=operation.boulder.localPlaceId;
      return localPlaceId===boulderId||receipt?.results.some(result=>result.localPlaceId===localPlaceId&&result.recordId===boulderId)===true;
    }).map(operation=><Photo key={`${entry.batch.batchId}:${operation.operationId}`} operation={operation}
      status={receipt?.results.find(result=>result.operationId===operation.operationId)?.status}/>);
  })}</>;
}
