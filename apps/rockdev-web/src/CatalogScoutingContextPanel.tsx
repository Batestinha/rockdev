import {useEffect,useState} from 'react';
import {Alert,Button,Space,Tag,Typography} from 'antd';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {CatalogScoutingContextV1Schema,type DiscoveryCandidate} from '@topomare/rockdev-contracts';
import {useLanguage} from './language.js';
export function CatalogScoutingContextPanel({candidate,online,onLocate}:{candidate:DiscoveryCandidate;online:boolean;onLocate?:((coordinate:[number,number])=>void)|undefined}){
  const {t,tm}=useLanguage(),[open,setOpen]=useState(false),[result,setResult]=useState<ReturnType<typeof CatalogScoutingContextV1Schema.parse>>(),[error,setError]=useState<string>();
  const [longitude,latitude]=candidate.location.coordinates;
  useEffect(()=>{setResult(undefined);setError(undefined);if(!open||!online)return;const controller=new AbortController();
    // Operational query window only: it never becomes a source field extent or
    // a coordinate uncertainty estimate. Private results stay in this view.
    const dy=1000/111320,dx=dy/Math.max(.1,Math.cos(latitude*Math.PI/180));
    const bbox=[longitude-dx,latitude-dy,longitude+dx,latitude+dy].join(',');
    void apiRequest(`/v1/rockdev/catalog-scouting-context?${new URLSearchParams({bbox})}`,{signal:controller.signal,cache:'no-store'}).then(async response=>{
      if(!response.ok)throw Error('Source context unavailable; scanning can continue');return CatalogScoutingContextV1Schema.parse(await response.json());
    }).then(value=>{if(!controller.signal.aborted)setResult(value);}).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return()=>controller.abort();
  },[candidate.candidateId,open,online,longitude,latitude]);
  return <details onToggle={e=>setOpen(e.currentTarget.open)}><summary>{t('Nearby source information')}</summary>
    {open?<Space direction="vertical" style={{width:'100%'}}>
      <Typography.Paragraph>{t('Source information in a 2 km scouting window. A sector reference does not locate its individual boulders or establish a field boundary.')}</Typography.Paragraph>
      {error?<Alert type="info" message={tm(error)}/>:null}
      {result&&!result.complete?<Alert type="info" message={t('Source context is incomplete; no presence conclusions are drawn.')}/>:null}
      {result?.complete&&!result.items.length?<Typography.Text>{t('No source context in this window. This does not mean boulders are absent.')}</Typography.Text>:null}
      {result?.items.slice(0,20).map(item=><div key={`${item.reference.sourceSystem}/${item.reference.sourceId}/${item.reference.observationId}`}>
        <strong>{item.name??t('Recorded climbing place')}</strong> · <Tag>{t(item.kind==='FEATURE_POSITION'?'Recorded boulder position':item.kind==='BOULDER_AREA'?'Bouldering area reference':item.kind==='CLIFF_POSITION'?'Recorded cliff position':item.kind==='ROPED_AREA'?'Roped climbing area reference':item.kind==='ACCESS_CONTEXT'?'Access context':'Climbing context')}</Tag>
        <p>{item.location.positionalUncertainty?`${t('Recorded location uncertainty')}: ${item.location.positionalUncertainty.horizontalMetres} m`:t('Accuracy unknown')} · {t(item.location.extent?'Recorded boundary':'Extent unknown')}</p>
        {item.unlocatedBoulderCount?<p>{t('Recorded boulders without individual positions')}: {item.unlocatedBoulderCount}</p>:null}
        {item.unlocatedRouteCount?<p>{t('Recorded routes without individual positions')}: {item.unlocatedRouteCount}</p>:null}
        {!item.independentOfScanner?<p>{t('Includes scanner-derived evidence')}</p>:null}
        {item.location.normalized?.geometry.type==='Point'&&onLocate?<Button size="small" onClick={()=>onLocate(item.location.normalized!.geometry.coordinates as [number,number])}>{t('Locate source reference')}</Button>:null}
      </div>)}
      {result&&result.items.length>20?<Typography.Text>{t('Showing the first 20 source references')}</Typography.Text>:null}
    </Space>:null}
  </details>;
}
