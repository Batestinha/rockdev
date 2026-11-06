import {Alert,Button,Descriptions,List,Modal,Skeleton,Space,Tag,Typography} from 'antd';
import {ExternalLink} from 'lucide-react';
import {useEffect,useRef,useState} from 'react';
import type {PlacePublicationStatusV1,PublicationDeliveryState,PublicationPreviewV1} from '@topomare/rockdev-contracts';
import type {RockdevPlaceLifecycle} from './current-places.js';
import {useLanguage} from './language.js';
import {changePublication,loadPublicationPreview,loadPublicationStatus,rockdbRecordUrl} from './publication-api.js';

const ROCKDB_ORIGIN=(import.meta.env.VITE_ROCKDB_ORIGIN as string|undefined)||'https://rockdb.topomare.de';
const deliveryPresentation:Record<PublicationDeliveryState,{label:string;color:string}>={
  NOT_ENABLED:{label:'Not published',color:'default'},PENDING_PUBLICATION:{label:'Pending publication',color:'blue'},
  PUBLISHED:{label:'Published',color:'green'},UPDATES_PENDING:{label:'Updates pending',color:'blue'},
  DELIVERY_FAILED:{label:'Delivery failed',color:'red'},WITHDRAWN:{label:'Withdrawn',color:'default'}};

export function usePublicationStatus(placeId:string|undefined,online:boolean,revision=0){
  const [status,setStatus]=useState<PlacePublicationStatusV1>(),[error,setError]=useState<string>(),[loading,setLoading]=useState(false);
  useEffect(()=>{setStatus(current=>current?.placeId===placeId?current:undefined);setError(undefined);
    if(!placeId||!online)return;const controller=new AbortController();setLoading(true);
    void loadPublicationStatus(placeId,controller.signal).then(value=>{if(!controller.signal.aborted)setStatus(value);})
      .catch(caught=>{if(!controller.signal.aborted)setError(caught instanceof Error?caught.message:'RockDB status is unavailable');})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();},[placeId,online,revision]);
  return {status,setStatus,error,loading};
}

/** Explains the RockDB consequence of a stage change before it is applied. */
export function StagePublicationNotice({status,from,to}:{status:PlacePublicationStatusV1|undefined;from:RockdevPlaceLifecycle;to:RockdevPlaceLifecycle|undefined}){
  const {t}=useLanguage();
  if(!status)return <Alert type="info" showIcon message={t('Check the RockDB tab to see whether this place is published.')}/>;
  if(status.policy==='STAGE_AUTOMATIC')return <Alert type="info" showIcon message={t('Boulders in early development and above appear in RockDB automatically.')} description={t('The first active photo starts early development. Later edits, photos, topos and access information are kept synchronized.')}/>;
  const published=['PUBLISHED','UPDATES_PENDING','PENDING_PUBLICATION','DELIVERY_FAILED'].includes(status.delivery);
  const terminal=to==='BUSTED';
  if(status.policy==='STAGE_ADVANCED'){
    if(to==='DEVELOPMENT_ADVANCED')return <Alert type="warning" showIcon message={t('Advanced places are published to RockDB')}
      description={t('Its name, position, climbing details, photos and access information will be shared in RockDB and kept synchronized.')}/>;
    if(from==='DEVELOPMENT_ADVANCED'&&published)return <Alert type="warning" showIcon message={t('This removes the place from RockDB')}
      description={t('Only advanced places are currently published.')}/>;
    return <Alert type="info" showIcon message={t('This stage does not publish the place to RockDB.')}/>;
  }
  if(terminal&&published)return <Alert type="warning" showIcon message={t('This removes the place from RockDB')}
    description={t('Busted places are never published. Publishing it again later requires a new curator approval.')}/>;
  return <Alert type="info" showIcon message={published?t('This place is published to RockDB; the new stage will be synchronized.'):t('Changing the stage does not publish this place to RockDB.')}
    {...(!published?{description:t('RockDB publication is a separate curator approval in the RockDB tab.')}:{})}/>;
}

function PreviewSummary({preview}:{preview:PublicationPreviewV1}){
  const {t}=useLanguage();
  return <Space direction="vertical" style={{width:'100%'}}>
    {preview.action==='APPROVE'?<>
      <Typography.Paragraph>{t('RockDB will receive {name} and keep it synchronized: later edits to its name, position, climbing details, photos, topos and access information are published automatically until you stop publishing.',{name:preview.place.name})}</Typography.Paragraph>
      <Descriptions size="small" column={1} items={[
        {key:'parents',label:t('Parent places (context)'),children:preview.parents.length?preview.parents.map(p=>p.name).join(' › '):t('None')},
        {key:'media',label:t('Photos and topos'),children:`${preview.photos} · ${preview.topos}`},
        {key:'problems',label:t('Problems'),children:preview.problems},
        {key:'access',label:t('Approaches and parking'),children:`${preview.approaches} · ${preview.parkings}`},
      ]}/>
      {preview.excludedDescendants?<Alert type="info" message={t('{count} places inside it are not included. Each needs its own approval.',{count:preview.excludedDescendants})}/>:null}
    </>:<>
      <Typography.Paragraph>{t('RockDB will remove {name} and its photos, topos and problems. Its history remains in Rockdev.',{name:preview.place.name})}</Typography.Paragraph>
      {preview.retainedContext.length?<><Typography.Text>{t('Shared context stays published because other approved places need it:')}</Typography.Text>
        <List size="small" dataSource={preview.retainedContext} renderItem={item=><List.Item>{item.name}</List.Item>}/></>:null}
    </>}
  </Space>;
}

export function PublicationPanel({placeId,online,revision=0}:{placeId:string;online:boolean;revision?:number}){
  const {t,dateLocale,tm}=useLanguage();
  const {status,setStatus,error,loading}=usePublicationStatus(placeId,online,revision);
  const [action,setAction]=useState<'APPROVE'|'WITHDRAW'>(),[preview,setPreview]=useState<PublicationPreviewV1>(),[previewError,setPreviewError]=useState<string>();
  const [busy,setBusy]=useState(false),[mutationError,setMutationError]=useState<string>();
  // One key per confirmation dialog so a retried request after a lost response is replayed, not repeated.
  const idempotencyKey=useRef<string>('');
  const openAction=(next:'APPROVE'|'WITHDRAW')=>{setAction(next);setPreview(undefined);setPreviewError(undefined);setMutationError(undefined);idempotencyKey.current=crypto.randomUUID();
    void loadPublicationPreview(placeId,next).then(setPreview).catch(caught=>setPreviewError(caught instanceof Error?caught.message:'Preview unavailable'));};
  const confirm=async()=>{if(!status||!action||!preview)return;setBusy(true);setMutationError(undefined);
    try{setStatus(await changePublication(placeId,action==='APPROVE'?'approve':'withdraw',{idempotencyKey:idempotencyKey.current,expectedRevision:preview.readinessRevision}));setAction(undefined);}
    catch(caught){setMutationError(caught instanceof Error?caught.message:'Could not update publication');}finally{setBusy(false);}};
  if(!online)return <Alert type="info" message={t('Connect to see RockDB publication status.')}/>;
  if(loading&&!status)return <Skeleton active/>;
  if(error&&!status)return <Alert type="warning" message={t('RockDB status is unavailable')} description={tm(error)}/>;
  if(!status)return null;
  const delivery=deliveryPresentation[status.delivery],approved=status.readiness.state==='APPROVED';
  return <Space direction="vertical" size="middle" style={{width:'100%'}}>
    <Typography.Title level={4}>RockDB</Typography.Title>
    {status.policy==='STAGE_AUTOMATIC'?<Alert type="info" showIcon message={t('Boulders in early development and above appear in RockDB automatically.')} description={t('The first active photo starts early development. Later edits, photos, topos and access information are kept synchronized.')}/>:null}
    {status.policy==='STAGE_ADVANCED'?<Alert type="info" showIcon message={t('Advanced places are currently published automatically.')}
      description={t('Curator approval will replace this rule. Approvals recorded now take effect when it does.')}/>:null}
    {status.policy==='PAUSED'?<Alert type="info" showIcon message={t('RockDB publishing is paused while publication approval is switched on. Changes will be delivered afterwards.')}/>:null}
    <Descriptions size="small" column={1} items={[
      ...(status.policy==='STAGE_AUTOMATIC'?[]:[{key:'approval',label:t('Publication approval'),children:approved?<Space direction="vertical" size={0}>
        <span>{t(status.readiness.origin==='V1_MIGRATION'?'Approved (already published before approval was required)':'Approved by a curator')}</span>
        {status.readiness.approvedAt?<Typography.Text type="secondary">{new Date(status.readiness.approvedAt).toLocaleString(dateLocale)}</Typography.Text>:null}</Space>
        :t(status.readiness.state==='WITHDRAWN'?'Publishing stopped':'Not approved')}]),
      {key:'delivery',label:t('In RockDB'),children:<Tag color={delivery.color}>{t(delivery.label)}</Tag>},
      ...(status.lastConfirmedAt?[{key:'confirmed',label:t('Last confirmed by RockDB'),children:new Date(status.lastConfirmedAt).toLocaleString(dateLocale)}]:[]),
    ]}/>
    {status.delivery==='DELIVERY_FAILED'?<Alert type="error" showIcon message={t('RockDB has not confirmed the latest delivery. It will be retried automatically.')}
      {...(status.lastError?{description:status.lastError}:{})}/>:null}
    {status.contextFor.length?<Alert type="info" message={t('Shown in RockDB as context for: {names}',{names:status.contextFor.map(item=>item.name).join(', ')})}/>:null}
    {status.pendingMedia?<Alert type="info" message={t('{count} photos or topos are still being prepared and will follow.',{count:status.pendingMedia})}/>:null}
    {!status.eligible&&status.ineligibleReason?<Alert type="warning" message={t('This place cannot be published while it is {reason}.',{reason:t(status.ineligibleReason.toLowerCase())})}/>:null}
    {!status.canChange&&status.policy!=='STAGE_AUTOMATIC'?<Typography.Text type="secondary">{t('A curator decides whether this place is published to RockDB.')}</Typography.Text>:null}
    <Space wrap>
      {status.canChange&&!approved?<Button type="primary" disabled={!status.eligible} onClick={()=>openAction('APPROVE')}>{t('Publish to RockDB…')}</Button>:null}
      {status.canChange&&approved?<Button danger onClick={()=>openAction('WITHDRAW')}>{t('Stop publishing…')}</Button>:null}
      {status.rockdbItemId?<Button icon={<ExternalLink size={16}/>} href={rockdbRecordUrl(ROCKDB_ORIGIN,status.rockdbItemId)} target="_blank" rel="noopener noreferrer">{t('Open in RockDB')}</Button>:null}
    </Space>
    <Modal open={!!action} title={t(action==='WITHDRAW'?'Stop publishing to RockDB?':'Publish to RockDB?')} okText={t(action==='WITHDRAW'?'Stop publishing':'Approve publication')}
      okButtonProps={{danger:action==='WITHDRAW',disabled:!preview}} confirmLoading={busy} onOk={()=>void confirm()} onCancel={()=>setAction(undefined)} destroyOnHidden>
      {previewError?<Alert type="error" message={tm(previewError)}/>:preview?<PreviewSummary preview={preview}/>:<Skeleton active/>}
      {mutationError?<Alert type="error" message={tm(mutationError)} description={t('You can retry safely; the same request will not be applied twice.')}/>:null}
    </Modal>
  </Space>;
}
