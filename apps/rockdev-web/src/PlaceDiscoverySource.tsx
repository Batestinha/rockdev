import {useLanguage} from './language.js';
import {useEffect,useState} from 'react';
import {Button,Typography} from 'antd';
import {z} from 'zod';
import {discoveryJson} from './detector-review-api.js';
const sourceSchema=z.object({candidateId:z.string().uuid(),objectId:z.string().uuid()}).strict().nullable();
export function PlaceDiscoverySource({placeId,online,onOpen}:{placeId:string;online:boolean;onOpen:(id:string)=>void}) {
  const {t}=useLanguage();
  const [source,setSource]=useState<z.infer<typeof sourceSchema>>(null),[error,setError]=useState<string>();
  useEffect(()=>{setSource(null);setError(undefined);if(!online)return;const c=new AbortController();
    void discoveryJson(`/v6/rockdev/detector/places/${placeId}/source`,{signal:c.signal}).then(data=>{if(!c.signal.aborted)setSource(sourceSchema.parse(data));})
      .catch(()=>{if(!c.signal.aborted)setError('Discovery evidence link could not be refreshed.');});return()=>c.abort();},[placeId,online]);
  return source?<Button onClick={()=>onOpen(source.candidateId)}>{t("Open discovery evidence")}</Button>:error?<Typography.Text type="secondary">{error}</Typography.Text>:null;
}
