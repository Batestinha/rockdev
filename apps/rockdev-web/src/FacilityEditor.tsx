import {useEffect,useRef,useState,type ReactNode} from 'react';
import {Alert,Button,Form,Input,InputNumber,Modal,Select,Space,Typography} from 'antd';
import {PlaceSymbol} from '@topomare/rockexplorer';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {canonicalValue,type ClimbingCommandBatch} from '@topomare/rockexplorer/climbing/record-state';
import {facilityCreationRecord} from '@topomare/rockexplorer/climbing/facility-command';
import {FacilityDetailsSchema,facilityAccessLabels,facilityStatusLabels,facilityBoardLabels,publicClimbingFacility,facilityVerification,type FacilityDetails} from '@topomare/rockexplorer/climbing/facility';
import {loadClimbingRecord,saveClimbingBatch} from './climbing-record-api.js';
import {useLanguage} from './language.js';

export function FacilityEditor({id,coordinate,canPublish,onClose,onSaved}:{id?:string;coordinate?:[number,number];canPublish:boolean;onClose:()=>void;onSaved:(id:string)=>void}){
 const {t}=useLanguage(),[record,setRecord]=useState<ClimbingRecord>(),[original,setOriginal]=useState<ClimbingRecord>(),[error,setError]=useState(''),[busy,setBusy]=useState(false),[reload,setReload]=useState(0);
 const [latitude,setLatitude]=useState<number|null>(null),[longitude,setLongitude]=useState<number|null>(null),[uncertainty,setUncertainty]=useState<number|null>(null);
 const pending=useRef<{payload:string;mutationId:string}|undefined>(undefined);
 useEffect(()=>{const controller=new AbortController();setRecord(undefined);setError('');
  void (id?loadClimbingRecord(id,controller.signal):Promise.resolve(facilityCreationRecord(crypto.randomUUID(),t('New climbing gym')))).then(r=>{
   if(controller.signal.aborted)return;if(r.kind!=='CLIMBING_FACILITY')throw Error('This record is not a climbing gym');
   setOriginal(id?r:undefined);setRecord(r);setLatitude(r.spatial.point?.coordinates[1]??coordinate?.[1]??null);setLongitude(r.spatial.point?.coordinates[0]??coordinate?.[0]??null);setUncertainty(r.spatial.horizontalUncertaintyMetres);
  }).catch(e=>{if(!controller.signal.aborted)setError(String(e));});return()=>controller.abort();
 },[id,reload]);
 const f=record?.facility,update=(patch:Partial<ClimbingRecord>)=>setRecord(r=>r?{...r,...patch}:r);
 const verification=facilityVerification(f);
 const change=(patch:Partial<FacilityDetails>)=>{if(!f||!record)return;const facility={...f,...patch};update({facility,...(!publicClimbingFacility(facility)&&record.visibility==='PUBLIC'?{visibility:'PRIVATE' as const}:{})});};
 const save=async()=>{if(!record||!f)return;setBusy(true);setError('');try{
  if((latitude===null)!==(longitude===null))throw Error(t('Enter both latitude and longitude'));
  const point=latitude===null?null:{type:'Point' as const,coordinates:[longitude!,latitude] as [number,number]};
  const spatial=canonicalValue(point)===canonicalValue(record.spatial.point)&&uncertainty===record.spatial.horizontalUncertaintyMetres?record.spatial:
   {...record.spatial,point,horizontalUncertaintyMetres:point?uncertainty:null,precision:point?'APPROXIMATE' as const:'UNKNOWN' as const,evidenceIds:[]};
  const next=ClimbingRecordSchema.parse({...record,name:record.name.trim(),facility:FacilityDetailsSchema.parse(f),spatial});
  const fields=['name','description','visibility','facility','spatial'] as const;
  const patch=Object.fromEntries(fields.filter(key=>canonicalValue(next[key])!==canonicalValue(original?.[key])).map(key=>[key,next[key]]));
  if(original&&!Object.keys(patch).length){onClose();return;}
  const commands:ClimbingCommandBatch['commands']=original?[{operation:'EDIT',id:next.id,edit:{expectedRevision:original.revision,patch,reset:[]}}]:[{operation:'CREATE',record:next}];
  const payload=canonicalValue(commands);if(pending.current?.payload!==payload)pending.current={payload,mutationId:crypto.randomUUID()};
  await saveClimbingBatch({mutationId:pending.current.mutationId,reason:'Edit climbing gym',commands});onSaved(next.id);onClose();
 }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
 const field=(label:string,control:ReactNode)=><Form.Item label={t(label)}>{control}</Form.Item>;
 const text=(label:string,key:'address'|'accessNotes'|'openingHours')=>field(label,<Input.TextArea aria-label={t(label)} value={f?.[key]} maxLength={key==='accessNotes'?2000:1000} autoSize={{minRows:1,maxRows:5}} onChange={e=>change({[key]:e.target.value})}/>);
 return <Modal open width={680} title={t(id?'Edit climbing gym':'Add climbing gym')} onCancel={onClose} onOk={()=>void save()} confirmLoading={busy} okButtonProps={{disabled:!record||!record.name.trim()}} destroyOnHidden>
  {error?<Alert type="error" message={error} action={<Button onClick={()=>setReload(n=>n+1)}>{t('Reload')}</Button>}/>:null}
  {record&&f?<Form component="div" layout="vertical">
   <PlaceSymbol kind="CLIMBING_FACILITY" facility={f} size={64}/>
   {field('Name',<Input aria-label={t('Name')} value={record.name} maxLength={240} onChange={e=>update({name:e.target.value})}/>)}
   {text('Address','address')}
   <Space wrap>{field('Latitude',<InputNumber<number> aria-label={t('Latitude')} min={-90} max={90} value={latitude} onChange={setLatitude}/>)}
    {field('Longitude',<InputNumber<number> aria-label={t('Longitude')} min={-180} max={180} value={longitude} onChange={setLongitude}/>)}
    {field('Position uncertainty (m)',<InputNumber<number> aria-label={t('Position uncertainty (m)')} min={0} max={20000000} value={uncertainty} onChange={setUncertainty}/>)}</Space>
   {field('Operating status',<Select aria-label={t('Operating status')} value={f.status} options={Object.entries(facilityStatusLabels).map(([value,label])=>({value,label:t(label)}))} onChange={status=>change({status})}/>)}
   {field('Public access',<Select aria-label={t('Public access')} value={f.access} options={Object.entries(facilityAccessLabels).map(([value,label])=>({value,label:t(label)}))} onChange={access=>change({access})}/>)}
   {text('Access notes','accessNotes')}
   {field('Website',<Input type="url" aria-label={t('Website')} value={f.website??''} maxLength={2048} onChange={e=>change({website:e.target.value||null})}/>)}
   {text('Opening hours','openingHours')}
   {(['bouldering','lead','topRope','autoBelay'] as const).map(key=><div key={key}>{field({bouldering:'Bouldering',lead:'Lead climbing',topRope:'Top rope',autoBelay:'Auto belay'}[key],<Select aria-label={t({bouldering:'Bouldering',lead:'Lead climbing',topRope:'Top rope',autoBelay:'Auto belay'}[key])} value={f[key]===null?'UNKNOWN':f[key]?'YES':'NO'} options={['UNKNOWN','YES','NO'].map(value=>({value,label:t(value==='UNKNOWN'?'Not recorded':value==='YES'?'Yes':'No')}))} onChange={value=>change({[key]:value==='UNKNOWN'?null:value==='YES'})}/>)}</div>)}
   {field('Training boards',<Select mode="multiple" aria-label={t('Training boards')} value={f.boards} options={Object.entries(facilityBoardLabels).map(([value,label])=>({value,label:t(label)}))} onChange={boards=>change({boards,...(boards.length?{bouldering:true}:{})})}/>)}
   {field('Description',<Input.TextArea aria-label={t('Description')} value={record.description} maxLength={10000} autoSize={{minRows:2,maxRows:6}} onChange={e=>update({description:e.target.value})}/>)}
   {field('Last verified',<Input type="date" aria-label={t('Last verified')} value={f.verifiedAt?.slice(0,10)??''} onChange={e=>change({verifiedAt:e.target.value?e.target.value+'T12:00:00Z':null})}/>)}
   <Alert type={verification.due?'warning':'info'} message={t(verification.due?'Verification due':'Next verification')+(verification.due?'':': '+verification.dueAt!.slice(0,10))}
    description={<>{t('Gyms are reverified every three months. Reported changes can be corrected immediately.')}<br/>{t('Confirm operating status and public access before marking verified.')}</>}/>
   <Button onClick={()=>change({verifiedAt:new Date().toISOString()})}>{t('Mark verified today')}</Button>
   <Typography.Title level={5}>{t('Sources')}</Typography.Title>
   {f.references.map((ref,i)=><div key={i}>
    {field('Source URL',<Input type="url" aria-label={t('Source URL')} value={ref.url} maxLength={2048} onChange={e=>change({references:f.references.map((r,j)=>j===i?{...r,url:e.target.value}:r)})}/>)}
    {field('Source notes',<Input aria-label={t('Source notes')} value={ref.note} maxLength={2000} onChange={e=>change({references:f.references.map((r,j)=>j===i?{...r,note:e.target.value}:r)})}/>)}
    <Button onClick={()=>change({references:f.references.filter((_,j)=>j!==i)})}>{t('Remove source')}</Button>
   </div>)}
   <Button disabled={f.references.length>=32} onClick={()=>change({references:[...f.references,{url:'',note:'',checkedAt:new Date().toISOString()}]})}>{t('Add source')}</Button>
   {field('Visibility',<Select aria-label={t('Visibility')} value={record.visibility} disabled={!canPublish} options={[{value:'PRIVATE',label:t('Private draft')},{value:'PUBLIC',label:t('Public'),disabled:!publicClimbingFacility(f)}]} onChange={visibility=>update({visibility})}/>)}
   {!publicClimbingFacility(f)?<Typography.Paragraph type="secondary">{t('Public listings require an open facility with public access, booking or public membership.')}</Typography.Paragraph>:null}
  </Form>:null}
 </Modal>;
}
