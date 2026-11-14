import {useEffect,useState} from 'react';
import {Alert,Button,Pagination,Select,Space,Tag,Typography} from 'antd';
import type {OpportunitySource,DiscoverySources} from '@topomare/rockdev-contracts';
import type {MapOpportunity} from './map-opportunities.js';
import {candidateSourceKeys,placeSourceKeys,builtInSourceLabels} from './discovery-opportunities.js';
import {candidateDisplay,candidateStageLabel,placeMarkerKey,searchAreaStateLabel} from './presentation-registry.js';
import {PlaceArtworkSymbol} from './PlaceArtworkSymbol.js';
import {useLanguage} from './language.js';

export function DiscoveryOpportunities({items,selectedSources,onSources,sources,placeSources,onPlace,onCandidate,loading,incomplete,error,online,advanced}:
  {items:MapOpportunity[];selectedSources:string[];onSources:(keys:string[])=>void;sources:DiscoverySources|undefined;
    placeSources:Record<string,OpportunitySource[]>;onPlace:(id:string)=>void;onCandidate:(id:string)=>void;loading:boolean;incomplete:boolean;
    error:string|undefined;online:boolean;advanced:React.ReactNode}){
  const {t,tm}=useLanguage();const [page,setPage]=useState(1);
  useEffect(()=>setPage(1),[selectedSources]);
  const current=Math.min(page,Math.max(1,Math.ceil(items.length/50)));
  const labels=new Map(sources?.sources.map(s=>[s.key,s.label]));
  const label=(key:string)=>t(builtInSourceLabels[key]??labels.get(key)??'Imported dataset');
  return <section aria-label={t('Discovery opportunities')} className="site-detail-stack">
    <Typography.Title level={4}>{t('Opportunities in this view')}</Typography.Title>
    <Select mode="multiple" aria-label={t('Opportunity sources')} placeholder={t('All sources')} value={selectedSources} onChange={onSources}
      style={{width:'100%'}} options={[{value:'MANUAL',label:t('Marked by people')},...(sources?.sources??Object.keys(builtInSourceLabels).filter(k=>k!=='MANUAL').map(key=>({key,label:builtInSourceLabels[key]!})))
        .map(s=>({value:s.key,label:label(s.key)}))]}/>
    <Typography.Text role="status">{t('{count} opportunities loaded in this view',{count:items.length})}{loading?' · '+t('Loading more…'):''}</Typography.Text>
    <Typography.Text type="secondary">{t('Nearest to the map centre. Object and review-stage filters also apply.')}</Typography.Text>
    {!online?<Alert type="info" message={t('Showing downloaded search areas. Connect to refresh machine opportunities.')}/>:null}
    {error?<Alert type="warning" message={tm(error)}/>:null}
    {!items.length&&!loading?<p>{t('No opportunities match this view and its filters.')}</p>:null}
    <div className="discovery-candidate-list">{items.slice((current-1)*50,current*50).map(item=>{
      const candidate=item.kind==='CANDIDATE'?item.candidate:undefined,place=item.kind==='PLACE'?item.place:undefined;
      const artwork=candidate?candidateDisplay(candidate).artwork:placeMarkerKey(place!) as Parameters<typeof PlaceArtworkSymbol>[0]['artwork'];
      const keys=candidate?candidateSourceKeys(candidate):placeSourceKeys(place!,placeSources);
      const name=candidate?candidate.origin?.label??t(candidateDisplay(candidate).label):place!.name;
      return <Button key={item.key} block className="discovery-opportunity-row" onClick={()=>candidate?onCandidate(candidate.candidateId):onPlace(place!.placeId)}>
        <PlaceArtworkSymbol artwork={artwork} busted={(candidate?.status??place?.lifecycle)==='BUSTED'}/><span><strong>{name}</strong><Space wrap size={2}>
          {keys.map(key=><Tag key={key}>{label(key)}</Tag>)}
          <span>{t(candidate?candidateStageLabel(candidate.status):searchAreaStateLabel(place!.lifecycle))}</span>
        </Space></span></Button>;
    })}</div>
    {items.length>50?<Pagination simple current={current} pageSize={50} total={items.length} onChange={setPage}/>:null}
    {incomplete?<Alert type="info" message={t('Only part of this view is loaded. Zoom in to see the remaining opportunities.')}/>:null}
    {advanced}
  </section>;
}
