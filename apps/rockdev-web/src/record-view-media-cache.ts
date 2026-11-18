import type {RecordViewV2} from '@topomare/rockexplorer/climbing/record-view';
import {photoSha256,boundedPhotoBytes} from './saved-area-media.js';

export const recordMediaUrl=(sha:string)=>`/api/v1/rockdev/climbing/media/${sha}`;
export async function recordMediaObjectId(sha:string){
  const hex=await photoSha256(new TextEncoder().encode('rocksuite.record-media.v2:'+sha));
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-5${hex.slice(13,16)}-a${hex.slice(17,20)}-${hex.slice(20,32)}`;
}
export async function saveRecordMedia(view:RecordViewV2,read:(id:string)=>Promise<Uint8Array|undefined>,
  write:(id:string,bytes:Uint8Array)=>Promise<void>,seen:Set<string>,remainingBytes:number){
  let total=0;
  for(const media of view.media){
    if(media.status!=='READY'||!media.sha256||!media.mimeType?.startsWith('image/')||seen.has(media.sha256))continue;
    seen.add(media.sha256);const id=await recordMediaObjectId(media.sha256),existing=await read(id);
    if(existing&&await photoSha256(existing)===media.sha256)continue;
    const response=await fetch(recordMediaUrl(media.sha256),{credentials:'same-origin',cache:'no-store'});
    if(!response.ok)throw Error('The shared media could not be saved');
    const bytes=await boundedPhotoBytes(response);
    if(await photoSha256(bytes)!==media.sha256)throw Error('The shared media failed its integrity check');
    total+=bytes.length;if(total>remainingBytes)throw Error('Save a smaller area to keep media within the device download limit');
    const estimate=await navigator.storage.estimate();
    if(estimate.quota!==undefined&&estimate.usage!==undefined&&estimate.quota-estimate.usage<bytes.length*2)
      throw Error('There is not enough browser storage for shared media');
    await write(id,bytes);
  }
  return total;
}
