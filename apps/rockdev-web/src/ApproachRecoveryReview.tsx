import {type RockdevOfflineWorkspaceManifestV16} from '@topomare/rockdev-contracts';
import {useEffect,useMemo,useRef,useState} from 'react';
import {Alert,Button,Card,Checkbox,Descriptions,Modal,Space,Table,Typography} from 'antd';
import {isRockdevOfflineApproachOperation,type ApproachRecordV3,type RockdevOfflineApproachContextV3,
  type RockdevOfflineApproachOperationV11,type RockdevOfflineWorkspaceManifestV14,type RockdevOfflineWorkspaceManifestV15} from '@topomare/rockdev-contracts';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import type {RockdevOfflineQueueEntry} from './offline-storage.js';
import {prepareOfflineApproachRecoveryV3,type LegacyApproachOwnerSelection} from './offline-approach-recovery-v3.js';
import {ApproachMap} from './ApproachMap.js';
import {useLanguage} from './language.js';

function affected(access:RockdevOfflineApproachContextV3,op:RockdevOfflineApproachOperationV11):ApproachRecordV3[]{
  if('approachId' in op)return access.approaches.filter(a=>a.approachId===op.approachId);
  if(op.kind==='APPROACH_PREFERENCES')return access.approaches.filter(a=>a.owners.some(o=>o.sectorId===op.sectorId));
  const parking='parkingId' in op?op.parkingId:undefined;return access.approaches.filter(a=>a.parkingId===parking);
}

function AccessComparison({title,access,op,w}:{title:string;access:RockdevOfflineApproachContextV3;op:RockdevOfflineApproachOperationV11;w:RockdevOfflineWorkspaceManifestV14|RockdevOfflineWorkspaceManifestV15|RockdevOfflineWorkspaceManifestV16}){
  const {t}=useLanguage(),name=(id:string)=>w.placeHierarchy.places.find(p=>p.placeId===id)?.name??id;
  const records=affected(access,op);
  const parkingId='parkingId' in op?op.parkingId:undefined,endpoint=access.parkings.find(p=>p.parkingId===parkingId);
  return <Card size="small" title={title}>
    {endpoint?<Descriptions size="small" column={1} items={[
      {key:'name',label:t('Name'),children:endpoint.name??t('Unnamed')},
      {key:'point',label:t('Position'),children:`${endpoint.location.coordinates[1]}, ${endpoint.location.coordinates[0]}`},
      {key:'notes',label:t('Notes'),children:<span style={{whiteSpace:'pre-wrap'}}>{endpoint.notes}</span>},
      {key:'owners',label:t('Places'),children:endpoint.placeIds.map(name).join(', ')},
      {key:'state',label:t('Status'),children:t(endpoint.tombstonedAt?'Retired':'Active')},
    ]}/>:null}
    {records.map(a=><div key={a.approachId}><Typography.Text strong>{a.name}</Typography.Text>
      <Typography.Paragraph type="secondary">{t('Parking')}: {access.parkings.find(p=>p.parkingId===a.parkingId)?.name??a.parkingId}
        {a.retiredAt?` · ${t('Retired')}`:''}</Typography.Paragraph>
      <Table size="small" pagination={false} scroll={{x:700}} rowKey="pathId" dataSource={a.owners.map(o=>({
        ...o,path:a.paths.find(p=>p.pathId===o.pathId)!,sectorName:name(o.sectorId),
      }))} columns={[
        {title:t('Sector'),dataIndex:'sectorName'},
        {title:t('Arrival'),render:(_,r)=>{const point=r.path.coordinates.at(-1)!;return `${point[1].toFixed(6)}, ${point[0].toFixed(6)}`;}},
        {title:t('Distance'),render:(_,r)=>`${r.path.distanceMetres.toFixed(1)} m`},
        {title:t('Notes'),render:(_,r)=><span style={{whiteSpace:'pre-wrap'}}>{r.path.notes}</span>},
        {title:t('Steepness / safety'),render:(_,r)=>r.path.characteristics.map(c=>
          `${t(c.key==='APPROACH_SAFETY'?'Safety':'Steepness')}: ${c.value.stars}${c.status==='NEEDS_REVIEW'?` (${t('Needs review')})`:''}`).join(', ')||'—'},
        {title:t('Preference tier'),render:(_,r)=>r.preferenceTier??t('Unranked')},
        {title:t('Revisions'),render:(_,r)=>`${r.path.geometryRevision} / ${r.path.notesRevision} / ${r.path.characteristicsRevision} / ${r.membershipRevision}`},
      ]}/></div>)}
    {!records.length&&!endpoint?<Typography.Text type="secondary">{t('No current record')}</Typography.Text>:null}
  </Card>;
}

export function ApproachRecoveryReview({batchId,operationId,onClose}:{batchId:string;operationId:string;onClose:()=>void}){
  const offline=useRockdevOffline(),{t}=useLanguage(),latest=useRef(offline);latest.current=offline;
  const [frozen,setFrozen]=useState<{w:RockdevOfflineWorkspaceManifestV14|RockdevOfflineWorkspaceManifestV15|RockdevOfflineWorkspaceManifestV16;entries:RockdevOfflineQueueEntry[]}>();
  const [loading,setLoading]=useState(false),[saving,setSaving]=useState(false),[error,setError]=useState<string>(),[ack,setAck]=useState(false);
  const [selected,setSelected]=useState<string[]>(),generation=useRef(0),ownerKey=(owner:LegacyApproachOwnerSelection)=>`${owner.sectorId}:${owner.pathId}`;
  const load=async()=>{
    const current=++generation.current;setLoading(true);setError(undefined);setAck(false);setFrozen(undefined);
    try{await latest.current.cacheWorkspace();const w=await latest.current.readSavedWorkspace();
      if(current!==generation.current)return;
      if((w?.schemaVersion!==14&&w?.schemaVersion!==15))throw Error('Save the current entry-free approach workspace before comparing this draft.');
      const entries=latest.current.queue,source=entries.find(e=>e.batch.batchId===batchId);
      const op=source?.batch.schemaVersion===10?source.batch.operations.find(o=>o.operationId===operationId):undefined;
      const approach=op?.kind==='APPROACH_SEGMENT'?w.access.approaches.find(value=>value.approachId===op.approachId):undefined;
      setSelected(op?.kind==='APPROACH_SEGMENT'?approach?.owners.filter(owner=>!owner.retiredAt&&op.selectedPathIds.includes(owner.pathId))
        .map(owner=>ownerKey(owner)):undefined);setFrozen({w,entries});
    }catch(caught){if(current===generation.current)setError(caught instanceof Error?caught.message:String(caught));}
    finally{if(current===generation.current)setLoading(false);}
  };
  useEffect(()=>{void load();return()=>{generation.current++;};},[batchId,operationId]);
  const comparison=useMemo(()=>{
    if(!frozen)return undefined;
    try{return {value:prepareOfflineApproachRecoveryV3(batchId,operationId,frozen.w,frozen.entries,selected?.map(value=>{
      const split=value.indexOf(':');return {sectorId:value.slice(0,split),pathId:value.slice(split+1)};
    }))};}
    catch(caught){return {error:caught instanceof Error?caught.message:String(caught)};}
  },[frozen,batchId,operationId,selected]);
  const entry=frozen?.entries.find(e=>e.batch.batchId===batchId),original=entry?.batch.schemaVersion===10?
    entry.batch.operations.find(o=>o.operationId===operationId):undefined;
  const value=comparison?.value,w=frozen?.w;
  const before=value?affected(value.current,value.operation):[],after=value?affected(value.access,value.operation):[];
  const currentPaths=before.flatMap(a=>a.paths.filter(p=>!p.retiredAt).map(p=>p.coordinates));
  const proposedPaths=after.flatMap(a=>a.paths.filter(p=>!p.retiredAt).map(p=>p.coordinates));
  const center=currentPaths[0]?.[0]??proposedPaths[0]?.[0];
  return <Modal open title={t('Compare saved approach draft')} width={1100} onCancel={()=>{if(!saving)onClose();}}
    footer={<Space><Button disabled={saving} onClick={onClose}>{t('Back')}</Button>
      <Button loading={loading} disabled={saving||!offline.online||!offline.unlocked} onClick={()=>void load()}>{t('Refresh comparison')}</Button>
      <Button type="primary" loading={saving} disabled={!value||!ack||!offline.online||!offline.unlocked} onClick={async()=>{
        if(!value)return;setSaving(true);setError(undefined);
        try{await offline.recoverApproachDraft(batchId,operationId,value.revisionKey,selected?.map(item=>{
          const split=item.indexOf(':');return {sectorId:item.slice(0,split),pathId:item.slice(split+1)};
        }));onClose();}
        catch(caught){setAck(false);setError(caught instanceof Error?caught.message:String(caught));}finally{setSaving(false);}
      }}>{t('Queue compared change')}</Button></Space>}>
    <Space direction="vertical" style={{width:'100%'}}>
      <Typography.Paragraph>{t('Review the current record and the proposed result. The earlier draft and receipt are retained. Changed geometry keeps its saved Follow evidence; new endpoint connectors are Free sections.')}</Typography.Paragraph>
      {error||comparison?.error?<Alert type="warning" showIcon message={error??comparison?.error}/>:null}
      {original&&isRockdevOfflineApproachOperation(original)&&original.kind==='APPROACH_SEGMENT'&&w?
        <Checkbox.Group value={selected??[]} onChange={ids=>{setSelected(ids.map(String));setAck(false);}} options={(w.access.approaches
          .find(approach=>approach.approachId===original.approachId)?.owners??[]).filter(owner=>!owner.retiredAt&&original.selectedPathIds.includes(owner.pathId))
          .map(owner=>{const value=ownerKey(owner),saved=w.placeHierarchy.places.find(place=>place.placeId===owner.sectorId&&place.kind==='SECTOR');
            const available=Boolean(saved&&w.access.ownerContext.some(context=>context.pathId===owner.pathId&&context.sectorId===owner.sectorId&&
              context.approachId===original.approachId));return {value,label:`${saved?.name??owner.sectorId} · ${owner.pathId.slice(0,8)}${available?'':` (${t('Save context or exclude this path')})`}`,
              disabled:!available&&!selected?.includes(value)};})}/>:null}
      {value&&w?<>
        <Typography.Text>{t('Change')}: {t(value.operation.kind.replace(/^APPROACH_/u,'').replaceAll('_',' ').toLowerCase())}</Typography.Text>
        <AccessComparison title={t('Current')} access={value.current} op={value.operation} w={w}/>
        <AccessComparison title={t('Proposed result')} access={value.access} op={value.operation} w={w}/>
        {center?<><Typography.Text type="secondary">{t('Current path: green. Proposed path: gold.')}</Typography.Text>
          <ApproachMap {...(w.mapCatalog?{catalog:w.mapCatalog}:{})} online={offline.online} center={center} readOnly onPick={()=>undefined}
            drawing={{anchors:[],sections:currentPaths.map(coordinates=>({mode:'FREE',coordinates}))}} comparisonPaths={proposedPaths}/></>:null}
        <Checkbox checked={ack} onChange={e=>setAck(e.target.checked)}>{t('I reviewed the affected Sectors, path geometry, notes and preferences.')}</Checkbox>
      </>:null}
    </Space>
  </Modal>;
}
