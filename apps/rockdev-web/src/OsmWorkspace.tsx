import {useCallback,useEffect,useState} from 'react';
import {Alert,Button,Empty,List,Segmented,Space,Tag,Typography} from 'antd';
import {ArrowLeft,ExternalLink} from 'lucide-react';
import {OsmContributionListSchema,type OsmContributionSummary,type OsmSubject} from '@topomare/rockdev-contracts';
import {osmRequest} from './osm-api.js';
import {useLanguage} from './language.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import {OsmCandidateReview,OsmPointCreator,OsmStatusAlerts,useOsmCapabilities,type OsmPointSeed} from './OsmContributionPanel.js';
import {OsmPathBundleCreate,OsmPathBundleReview} from './OsmPathBundlePanel.js';
import {OsmEditReview,OsmObjectEditor} from './OsmObjectEditor.js';

export type OsmWorkspaceView='mine'|'review'|'new'|'published';
/** What another part of RockDev asked the OpenStreetMap destination to show. */
export type OsmIntent={key:string;view?:OsmWorkspaceView;focus?:{kind?:OsmContributionSummary['kind'];id:string};
  paths?:{segmentIds:string[];trailName?:string};point?:OsmPointSeed;edit?:{type:'node'|'way';id:number;subject?:OsmSubject}};
const KIND_LABEL:Record<OsmContributionSummary['kind'],string>={PATH_BUNDLE:'Paths',POINT:'Point',EDIT:'Edit of an OSM object'};
const STATE_COLOR:Record<string,string>={NEEDS_EVIDENCE:'orange',CHANGES_REQUESTED:'orange',UNCERTAIN:'red',READY:'blue',APPROVED:'green',PUBLISHING:'purple',PUBLISHED:'default'};
const VERIFIED_LABEL:Record<NonNullable<OsmContributionSummary['verification']>,string>={VERIFIED:'Confirmed by the map refresh',PENDING:'Awaiting map refresh',MISSING:'Not found in the map refresh',CHANGED:'Changed in OSM since publication'};

/** The OpenStreetMap destination: every contribution kind, curator review, new contributions and confirmed history. */
export function OsmWorkspace({canEdit,active,intent}:{canEdit:boolean;active:boolean;intent?:OsmIntent|undefined}){
  const {t,tm,dateLocale}=useLanguage(),offline=useRockdevOffline(),{cap,account,error:capError}=useOsmCapabilities(offline.online&&active);
  const [view,setView]=useState<OsmWorkspaceView>('mine'),[focus,setFocus]=useState<OsmIntent['focus']>(),[items,setItems]=useState<OsmContributionSummary[]>([]);
  const [limited,setLimited]=useState(false),[error,setError]=useState<string>(),[loading,setLoading]=useState(false),[version,setVersion]=useState(0);
  const [paths,setPaths]=useState<OsmIntent['paths']>(),[point,setPoint]=useState<OsmPointSeed>(),[edit,setEdit]=useState<OsmIntent['edit']>();
  useEffect(()=>{if(!intent)return;setFocus(intent.focus);setView(intent.view??(intent.focus?'mine':'new'));
    if(intent.paths)setPaths(intent.paths);if(intent.point)setPoint(intent.point);if(intent.edit)setEdit(intent.edit);},[intent?.key]);
  useEffect(()=>{if(!active||!offline.online||view==='new')return;const controller=new AbortController();setLoading(true);
    void osmRequest('osm/contributions?view='+view,undefined,'GET',3).then(value=>{if(controller.signal.aborted)return;const list=OsmContributionListSchema.parse(value);setItems(list.items);setLimited(list.limited);setError(undefined);})
      .catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:String(e));}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();},[active,offline.online,view,version]);
  // A link from My work names only the contribution; find out what kind it is.
  useEffect(()=>{if(!focus||focus.kind||!offline.online)return;const id=focus.id;
    void osmRequest('osm/contributions?view=all',undefined,'GET',3).then(value=>{const item=OsmContributionListSchema.parse(value).items.find(i=>i.id===id);
      if(item)setFocus({kind:item.kind,id});else{setFocus(undefined);setError('This contribution was not found.');}}).catch(e=>setError(e instanceof Error?e.message:String(e)));},[focus,offline.online]);
  const refresh=useCallback(()=>setVersion(v=>v+1),[]);
  const open=(next:{kind:OsmContributionSummary['kind'];id:string})=>{setFocus(next);refresh();};
  const views=[{value:'mine',label:t('My contributions')},...(cap.canReview?[{value:'review',label:t('Review')}]:[]),{value:'new',label:t('New')},{value:'published',label:t('Published')}];
  return <Space direction="vertical" size="middle" style={{width:'100%'}} className="osm-workspace">
    <Typography.Text type="secondary">{t('Contribute surveyed paths and points to OpenStreetMap, and correct existing OSM data. Every change is reviewed before it is published.')}</Typography.Text>
    <OsmStatusAlerts cap={cap} account={account} online={offline.online}/>
    {capError?<Alert type="warning" message={tm(capError)}/>:null}
    {focus?<>
      <Button type="text" icon={<ArrowLeft size={16}/>} onClick={()=>{setFocus(undefined);refresh();}}>{t('All contributions')}</Button>
      {!focus.kind?<Typography.Text>{t('Loading…')}</Typography.Text>:focus.kind==='PATH_BUNDLE'?<OsmPathBundleReview id={focus.id} cap={cap} account={account} canEdit={canEdit} onChanged={refresh}/>:
        focus.kind==='POINT'?<OsmCandidateReview id={focus.id} cap={cap} account={account} onChanged={refresh}/>:
        <OsmEditReview id={focus.id} cap={cap} account={account} onChanged={refresh}/>}
    </>:<>
      <Segmented block className="osm-workspace-views" aria-label={t('OpenStreetMap view')} value={view} options={views} onChange={value=>setView(value as OsmWorkspaceView)}/>
      {view==='new'?<Space direction="vertical" size="middle" style={{width:'100%'}}>
        {!offline.online?<Alert type="info" message={t('Reconnect to contribute to OpenStreetMap. Your RockDev work is kept on this device.')}/>:<>
          <OsmPathBundleCreate cap={cap} canEdit={canEdit} initialSegmentIds={paths?.segmentIds} onCreated={bundle=>{setPaths(undefined);open({kind:'PATH_BUNDLE',id:bundle.id});}}/>
          <OsmPointCreator canEdit={canEdit} seed={point} onSaved={candidate=>{setPoint(undefined);open({kind:'POINT',id:candidate.id});}}/>
          <OsmObjectEditor cap={cap} canEdit={canEdit} initial={edit} subject={edit?.subject} onProposed={value=>{setEdit(undefined);open({kind:'EDIT',id:value.id});}}/>
        </>}
      </Space>:<>
        {error?<Alert type="warning" message={tm(error)} action={<Button size="small" onClick={refresh}>{t('Retry')}</Button>}/>:null}
        {!offline.online?<Alert type="info" message={t('Reconnect to see OpenStreetMap contributions.')}/>:null}
        <List loading={loading} dataSource={items} locale={{emptyText:<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t(view==='review'?'Nothing is waiting for review.':view==='published'?'Nothing has been published yet.':'You have no OpenStreetMap contributions yet.')}/>}}
          renderItem={item=><List.Item key={item.id} actions={[<Button key="open" size="small" onClick={()=>open({kind:item.kind,id:item.id})}>{t('Open')}</Button>,
            ...(item.osmUrl?[<a key="osm" href={item.osmUrl} target="_blank" rel="noreferrer" aria-label={t('View on OpenStreetMap')}><ExternalLink size={14}/></a>]:[])]}>
            <List.Item.Meta title={<Space wrap><span>{item.title}</span><Tag>{t(KIND_LABEL[item.kind])}</Tag><Tag color={STATE_COLOR[item.state]??'default'}>{t(item.state)}</Tag>
              {item.verification?<Tag color={item.verification==='VERIFIED'?'green':item.verification==='PENDING'?'blue':'orange'}>{t(VERIFIED_LABEL[item.verification])}</Tag>:null}</Space>}
              description={<time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString(dateLocale)}</time>}/></List.Item>}/>
        {limited?<Typography.Text type="secondary">{t('Showing the most recent items.')}</Typography.Text>:null}
      </>}
    </>}
  </Space>;
}
