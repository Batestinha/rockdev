import {useEffect,useState} from 'react';
import type {RecordViewV2} from '@topomare/rockexplorer/climbing/record-view';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import {photoSha256} from './saved-area-media.js';
import {recordMediaUrl,recordMediaObjectId} from './record-view-media-cache.js';

/** Offline is the same owner-issued view and exact image bytes. The adapter
 * only decrypts the account's saved media and supplies temporary browser URLs. */
export function useRecordMediaUrls(view:RecordViewV2|undefined){
  const offline=useRockdevOffline(),[urls,setUrls]=useState<{view:RecordViewV2;values:Map<string,string>}>();
  useEffect(()=>{
    if(offline.online||!view||!offline.unlocked)return;
    let stopped=false;const values=new Map<string,string>();
    void (async()=>{
      for(const media of view.media){
        if(!media.sha256||!media.mimeType?.startsWith('image/')||values.has(media.sha256))continue;
        const bytes=await offline.protectedObject(await recordMediaObjectId(media.sha256));
        if(stopped)return;if(!bytes||await photoSha256(bytes)!==media.sha256)continue;
        if(stopped)return;
        values.set(media.sha256,URL.createObjectURL(new Blob([Uint8Array.from(bytes)],{type:media.mimeType})));
      }
      if(!stopped)setUrls({view,values});
    })().catch(()=>undefined);
    return()=>{stopped=true;for(const url of values.values())URL.revokeObjectURL(url);};
  },[view,offline.online,offline.unlocked,offline.protectedObject]);
  return (media:RecordViewV2['media'][number])=>media.sha256?(offline.online?recordMediaUrl(media.sha256):
    offline.unlocked&&urls&&urls.view===view?urls.values.get(media.sha256):undefined):undefined;
}
