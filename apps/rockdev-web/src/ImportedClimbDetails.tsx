import {useEffect,useState} from 'react';
import {IngestionDetails,ClimbDeliveryDetails,ExplorerProvider} from '@topomare/rockexplorer';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {useLanguage} from './language.js';

export function ImportedClimbDetails({id,record,online=true}:{id:string;record?:ClimbingRecord|undefined;online?:boolean|undefined}){
 const {t,dateLocale}=useLanguage(),[loaded,setLoaded]=useState<ClimbingRecord>();
 useEffect(()=>{if(record||!online)return;const controller=new AbortController();setLoaded(undefined);
  void apiRequest(`/v1/rockdev/climbing/records/${encodeURIComponent(id)}`,{signal:controller.signal})
   .then(async response=>{if(!response.ok)return;const parsed=ClimbingRecordSchema.safeParse(await response.json());
    if(parsed.success&&!controller.signal.aborted)setLoaded(parsed.data);}).catch(()=>undefined);
  return()=>controller.abort();
 },[id,record,online]);
 const value=record??loaded;if(!value?.climb)return null;
 return <ExplorerProvider t={t} locale={dateLocale}><IngestionDetails topos={value.media.flatMap(m=>m.preparation?[m.preparation]:[])}/><ClimbDeliveryDetails nameKnown={Boolean(value.name)} name={value.name} details={value.climb} media={value.media} sources={value.sources} locationKnown={Boolean(value.spatial.point&&['PRECISE','APPROXIMATE'].includes(value.spatial.precision))}
  lineKnown={value.media.some(m=>m.kind==='TOPO'&&m.status==='READY'&&m.presentation?.sha256===m.sha256&&m.presentation?.routes.some(r=>r.problemId===value.id))}
  imageUrl={photo=>{const ref=value.media.find(m=>m.id===photo.id&&m.sha256===photo.sha256);return ref?
   `/api/v1/rockdev/places/${encodeURIComponent(value.id)}/source-maps/${encodeURIComponent(ref.assetId)}/${photo.sha256}`:undefined;}}/>
 </ExplorerProvider>;
}
