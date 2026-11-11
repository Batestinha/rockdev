import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,Form,Input,InputNumber,Modal,Select,Space,Typography} from 'antd';
import {RopedDetails,RopedSymbol} from '@topomare/rockexplorer';
import {type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {type ClimbingExplorerItem} from '@topomare/rockexplorer/climbing/explorer';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import {ropedCreationRecord} from '@topomare/rockexplorer/climbing/roped-command';
import {emptyRopedClimb} from '@topomare/rockexplorer/climbing/roped-model';
import {ROUTE_GRADE_SYSTEMS,convertRouteGrade} from '@topomare/rockexplorer/climbing/route-grades';
import {loadRopedChildren,loadRopedRecord,loadRopedSegments,saveRopedBatch} from './roped-api.js';
import {ropedEditorBatch,type RopedDraft as Draft} from './roped-editor-batch.js';
import {RockdevMediaPanel} from './DeferredMediaPanel.js';
import {useLanguage} from './language.js';

export function RopedEditor({id,create,onClose,onSaved}:{id?:string;create?:{kind:'CLIFF'|'ROUTE';parentId:string};onClose:()=>void;onSaved:()=>void}){
 const {t}=useLanguage(),[mediaOpen,setMediaOpen]=useState(false),[draft,setDraft]=useState<Draft>(),[pitches,setPitches]=useState<Draft[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false),[loaded,setLoaded]=useState(false),[revision,setRevision]=useState(0),[siblings,setSiblings]=useState<ClimbingExplorerItem[]>([]),[segments,setSegments]=useState<ClimbingExplorerItem[]>([]),[latitude,setLatitude]=useState<number|null>(null),[longitude,setLongitude]=useState<number|null>(null),[uncertainty,setUncertainty]=useState<number|null>(null);
 const pending=useRef<{payload:string;mutationId:string}|undefined>(undefined);
 useEffect(()=>{const controller=new AbortController();setError('');setDraft(undefined);setPitches([]);setLoaded(false);setMediaOpen(false);
  void(async()=>{
   const r=create?ropedCreationRecord(crypto.randomUUID(),create.kind,create.parentId,t(create.kind==='CLIFF'?'New cliff':'New route')):await loadRopedRecord(id!,controller.signal);
   setLatitude(r.spatial.point?.coordinates[1]??null);setLongitude(r.spatial.point?.coordinates[0]??null);setUncertainty(r.spatial.horizontalUncertaintyMetres);
   if(r.kind==='ROUTE'&&r.parentId){const peers=await loadRopedChildren(r.parentId,controller.signal);if(!controller.signal.aborted)setSiblings(peers.items.filter(p=>p.kind==='ROUTE'&&p.id!==r.id));}
   if(r.kind==='ROUTE'){const paths=await loadRopedSegments(controller.signal);if(!controller.signal.aborted)setSegments(paths.items);}
   setDraft({record:{...r,grade:r.gradeConversion?.source??r.grade,gradeConversion:undefined},original:create?null:r});
   const ids=r.route?.pitchIds??[],loaded:Draft[]=[];
   for(let i=0;i<ids.length;i+=4){const part=await Promise.all(ids.slice(i,i+4).map(id=>loadRopedRecord(id,controller.signal)));loaded.push(...part.map(record=>({record:{...record,grade:record.gradeConversion?.source??record.grade,gradeConversion:undefined},original:record})));}
   if(!controller.signal.aborted){setPitches(loaded);setLoaded(true);}
  })().catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:String(e));});
  return()=>controller.abort();
 },[id,create?.kind,create?.parentId,revision]);
 const update=(patch:Partial<ClimbingRecord>)=>setDraft(d=>d?{...d,record:{...d.record,...patch}}:d);
 const r=draft?.record,structure=r?.route;
 const save=async()=>{if(!draft||!loaded)return;setBusy(true);setError('');try{
  if((latitude===null)!==(longitude===null))throw Error('Enter both latitude and longitude');
  const position=latitude===null?null:{type:'Point' as const,coordinates:[longitude!,latitude] as [number,number]};
  const spatial=canonicalValue(position)===canonicalValue(draft.record.spatial.point)&&uncertainty===draft.record.spatial.horizontalUncertaintyMetres?draft.record.spatial:
    {...draft.record.spatial,point:position,horizontalUncertaintyMetres:uncertainty,precision:position?'APPROXIMATE' as const:'UNKNOWN' as const,evidenceIds:[]};
  const batch=ropedEditorBatch([{...draft,record:{...draft.record,spatial}},...pitches.filter(p=>p.record.parentId===draft.record.id&&(p.original||draft.record.route?.pitchIds.includes(p.record.id)))],crypto.randomUUID());
  const payload=canonicalValue(batch.commands);if(pending.current?.payload===payload)batch.mutationId=pending.current.mutationId;else pending.current={payload,mutationId:batch.mutationId};
  if(batch.commands.length)await saveRopedBatch(batch);onSaved();onClose();
 }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
 const field=(label:string,control:React.ReactNode)=><Form.Item label={t(label)}>{control}</Form.Item>;
 const climbFields=(record:ClimbingRecord,change:(patch:Partial<ClimbingRecord>)=>void)=>{
  const v=record.roped??emptyRopedClimb(),set=(patch:Partial<typeof v>)=>change({roped:{...v,...patch}}),grade=record.grade,converted=grade?convertRouteGrade(grade):null;
  return <>
   {field('Protection',<Select aria-label={t('Protection')} value={v.protectionStyle} onChange={protectionStyle=>set({protectionStyle})}
    options={['SPORT','TRAD','MIXED','UNKNOWN'].map(value=>({value,label:<Space><RopedSymbol protectionStyle={value} size={32}/>{t({SPORT:'Sport',TRAD:'Traditional',MIXED:'Mixed protection',UNKNOWN:'Not recorded'}[value]!)}</Space>}))}/>)}
   {field('Source grade',<Space.Compact style={{width:'100%'}}><Select aria-label={t('Grade system')} value={grade?.system??'FRENCH'} style={{minWidth:150}}
    options={ROUTE_GRADE_SYSTEMS.map(value=>({value,label:value}))} onChange={system=>change({grade:{system,value:grade?.value??''}})}/>
    <Input aria-label={t('Source grade')} value={grade?.value??''} maxLength={100} onChange={e=>change({grade:e.target.value?{system:grade?.system??'FRENCH',value:e.target.value}:null})}/></Space.Compact>)}
   {converted?<Typography.Paragraph type="secondary">{converted.french?`${t('French')}: ${converted.french.value}`:t('Conversion unavailable')}</Typography.Paragraph>:null}
   {field('Length (m)',<InputNumber<number> aria-label={t('Length (m)')} min={0.1} max={100000} value={v.lengthMetres} onChange={lengthMetres=>set({lengthMetres})}/>)}
   {field('Bolts',<InputNumber<number> aria-label={t('Bolts')} min={0} max={10000} precision={0} value={v.boltCount} onChange={boltCount=>set({boltCount})}/>)}
   {field('Gear',<Input.TextArea aria-label={t('Gear')} value={v.gearNotes} maxLength={10000} onChange={e=>set({gearNotes:e.target.value})}/>)}
   {field('First ascent',<Input aria-label={t('First ascent')} value={v.firstAscent} maxLength={2000} onChange={e=>set({firstAscent:e.target.value})}/>)}
   {field('Obligatory grade (French)',<Input aria-label={t('Obligatory grade (French)')} value={v.obligatoryGrade?.value??''} maxLength={100} onChange={e=>set({obligatoryGrade:e.target.value?{system:'French',value:e.target.value}:null})}/>)}
   {field('Aid grade',<Input aria-label={t('Aid grade')} value={v.aidGrade??''} maxLength={100} onChange={e=>set({aidGrade:e.target.value||null})}/>)}
   {field('Seriousness / commitment',<Input aria-label={t('Seriousness / commitment')} value={v.seriousness??''} maxLength={2000} onChange={e=>set({seriousness:e.target.value||null})}/>)}
   {v.equipmentObservations.map((o,i)=><Space key={i} align="start" wrap><Input type="date" aria-label={t('Observation date')} value={o.observedAt.slice(0,10)} onChange={e=>{if(e.target.value)set({equipmentObservations:v.equipmentObservations.map((x,j)=>j===i?{...x,observedAt:e.target.value+'T12:00:00Z'}:x)});}}/>
    <Input.TextArea aria-label={t('Equipment observation')} value={o.note} onChange={e=>set({equipmentObservations:v.equipmentObservations.map((x,j)=>j===i?{...x,note:e.target.value}:x)})}/></Space>)}
   <Button onClick={()=>set({equipmentObservations:[...v.equipmentObservations,{observedAt:new Date().toISOString(),note:''}]})} disabled={v.equipmentObservations.length>=100}>{t('Add equipment observation')}</Button>
  </>;
 };
 return <Modal open width={760} title={t(r?.kind==='CLIFF'?'Edit cliff':r?.kind==='PITCH'?'Edit pitch':'Edit route')} onCancel={onClose} onOk={()=>void save()} confirmLoading={busy} okButtonProps={{disabled:!draft||!loaded}} destroyOnHidden>
  {error?<Alert type="error" message={error} action={<Button onClick={()=>setRevision(v=>v+1)}>{t('Reload')}</Button>}/>:null}
  {r?<Form component="div" layout="vertical">
   {field('Name',<Input aria-label={t('Name')} value={r.name} maxLength={240} onChange={e=>update({name:e.target.value})}/>)}
   {field('Description',<Input.TextArea aria-label={t('Description')} value={r.description} autoSize={{minRows:2,maxRows:8}} onChange={e=>update({description:e.target.value})}/>)}
   {field('Visibility',<Select aria-label={t('Visibility')} value={r.visibility} options={['PRIVATE','MEMBERS','PUBLIC'].map(value=>({value,label:t(value.toLowerCase())}))} onChange={visibility=>update({visibility})}/>)}
   {field('Development stage',<Select aria-label={t('Development stage')} value={r.stage} options={['POTENTIAL_UNVISITED','SCOUTED','DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED','BUSTED','ARCHIVED'].map(value=>({value,label:t(value.toLowerCase().replaceAll('_',' '))}))} onChange={stage=>update({stage})}/>)}
   <Space wrap>{field('Latitude',<InputNumber<number> aria-label={t('Latitude')} min={-90} max={90} value={latitude} onChange={setLatitude}/>)}
     {field('Longitude',<InputNumber<number> aria-label={t('Longitude')} min={-180} max={180} value={longitude} onChange={setLongitude}/>)}
     {field('Position uncertainty (m)',<InputNumber<number> aria-label={t('Position uncertainty (m)')} min={0} max={20000000} value={uncertainty} onChange={setUncertainty}/>)}</Space>
   {r.kind==='CLIFF'?<>
    {field('Height (m)',<InputNumber<number> aria-label={t('Height (m)')} min={0.1} value={r.cliff?.heightMetres??null} onChange={heightMetres=>update({cliff:{schemaVersion:1,heightMetres,aspectDegrees:r.cliff?.aspectDegrees??null,notes:r.cliff?.notes??''}})}/>)}
    {field('Aspect (degrees)',<InputNumber<number> aria-label={t('Aspect (degrees)')} min={0} max={359.99} value={r.cliff?.aspectDegrees??null} onChange={aspectDegrees=>update({cliff:{schemaVersion:1,heightMetres:r.cliff?.heightMetres??null,aspectDegrees,notes:r.cliff?.notes??''}})}/>)}
    {field('Cliff notes',<Input.TextArea aria-label={t('Cliff notes')} value={r.cliff?.notes??''} maxLength={10000} onChange={e=>update({cliff:{schemaVersion:1,heightMetres:r.cliff?.heightMetres??null,aspectDegrees:r.cliff?.aspectDegrees??null,notes:e.target.value}})}/>)}
   </>:climbFields(r,update)}
   {structure?<>
    {field('Variant of',<Select allowClear aria-label={t('Variant of')} value={structure.variantOfId} options={siblings.filter(i=>!(i.details.route as {variantOfId?:string}|undefined)?.variantOfId).map(i=>({value:i.id,label:i.name}))} onChange={variantOfId=>update({route:{...structure,variantOfId:variantOfId??null}})}/>)}
    {structure.variantOfId?<Button onClick={()=>{void loadRopedRecord(structure.variantOfId!).then(async main=>{
      const ids=(main.route?.pitchIds??[]).filter(id=>!structure.pitchIds.includes(id)),shared:Draft[]=[];
      for(let i=0;i<ids.length;i+=4)shared.push(...(await Promise.all(ids.slice(i,i+4).map(id=>loadRopedRecord(id)))).map(record=>({record,original:record})));
      setPitches(current=>[...current,...shared]);update({route:{...structure,pitchIds:[...structure.pitchIds,...ids],pitchSequenceComplete:false}});
    }).catch(e=>setError(String(e)));}}>{t('Add shared pitches from main route')}</Button>:null}
    {field('Route start',<Input.TextArea aria-label={t('Route start')} value={structure.startDirections} onChange={e=>update({route:{...structure,startDirections:e.target.value}})}/>)}
    {field('Start walking segments',<Select mode="multiple" aria-label={t('Start walking segments')} value={structure.startSegmentIds} options={segments.map(i=>({value:i.id,label:i.name}))} onChange={startSegmentIds=>update({route:{...structure,startSegmentIds}})}/>)}
    <Typography.Title level={5}>{t('Pitches')}</Typography.Title>
    <Checkbox checked={structure.pitchSequenceComplete} disabled={!structure.pitchIds.length} onChange={e=>update({route:{...structure,pitchSequenceComplete:e.target.checked,statedPitchCount:e.target.checked?structure.pitchIds.length:structure.statedPitchCount}})}>{t('All pitches recorded in climbing order')}</Checkbox>
    {field('Stated pitch count',<InputNumber<number> aria-label={t('Stated pitch count')} min={1} max={100} precision={0} disabled={structure.pitchSequenceComplete} value={structure.statedPitchCount} onChange={statedPitchCount=>update({route:{...structure,statedPitchCount}})}/>)}
    {structure.pitchIds.map((id,index)=>{const p=pitches.find(p=>p.record.id===id);if(!p)return null;const owned=p.record.parentId===r.id;
     const set=(patch:Partial<ClimbingRecord>)=>setPitches(items=>items.map(x=>x.record.id===id?{...x,record:{...x.record,...patch}}:x));
     const move=(offset:number)=>{const ids=[...structure.pitchIds];[ids[index],ids[index+offset]]=[ids[index+offset]!,ids[index]!];update({route:{...structure,pitchIds:ids}});};
     return <details key={id}><summary>{index+1}. {p.record.name}{owned?'':` · ${t('Shared pitch')}`}</summary><Space wrap>
      <Button disabled={index===0} onClick={()=>move(-1)}>{t('Move up')}</Button><Button disabled={index===structure.pitchIds.length-1} onClick={()=>move(1)}>{t('Move down')}</Button>
      <Button onClick={()=>update({route:{...structure,pitchIds:structure.pitchIds.filter(p=>p!==id),pitchSequenceComplete:false}})}>{t('Remove from sequence')}</Button></Space>
      {owned?<>{field('Pitch name',<Input aria-label={t('Pitch name')} value={p.record.name} onChange={e=>set({name:e.target.value})}/>)}
       {field('Pitch visibility',<Select aria-label={t('Pitch visibility')} value={p.record.visibility} options={['PRIVATE','MEMBERS','PUBLIC'].map(value=>({value,label:t(value.toLowerCase())}))} onChange={visibility=>set({visibility})}/>)}
       {field('Pitch description',<Input.TextArea aria-label={t('Pitch description')} value={p.record.description} onChange={e=>set({description:e.target.value})}/>)}{climbFields(p.record,set)}
       {(['startBelayId','endBelayId'] as const).map(key=>field(key==='startBelayId'?'Start belay':'End belay',<Select key={key} allowClear aria-label={t(key==='startBelayId'?'Start belay':'End belay')} value={p.record.pitch?.[key]??null}
         options={structure.belays.map(b=>({value:b.id,label:b.name}))} onChange={value=>set({pitch:{schemaVersion:1,startBelayId:p.record.pitch?.startBelayId??null,endBelayId:p.record.pitch?.endBelayId??null,[key]:value??null}})}/>))}</>:<Typography.Paragraph>{t('Edit shared pitches on their owning route.')}</Typography.Paragraph>}
     </details>;})}
    <Button disabled={structure.pitchIds.length>=100} onClick={()=>{const pitch={...ropedCreationRecord(crypto.randomUUID(),'PITCH',r.id,`${t('Pitch')} ${structure.pitchIds.length+1}`),visibility:r.visibility,stage:r.stage};
      setPitches(p=>[...p,{record:pitch,original:null}]);update({route:{...structure,pitchIds:[...structure.pitchIds,pitch.id],pitchSequenceComplete:false}});}}>{t('Add pitch')}</Button>
    <Typography.Title level={5}>{t('Belays')}</Typography.Title>
    {structure.belays.map((b,i)=><Space key={b.id} align="start" wrap><Input aria-label={t('Belay name')} value={b.name} onChange={e=>update({route:{...structure,belays:structure.belays.map((x,j)=>j===i?{...x,name:e.target.value}:x)}})}/>
      <Select aria-label={t('Belay kind')} value={b.kind} options={['BOLTED','GEAR','NATURAL','MIXED','UNKNOWN'].map(value=>({value,label:t(value.toLowerCase())}))} onChange={kind=>update({route:{...structure,belays:structure.belays.map((x,j)=>j===i?{...x,kind}:x)}})}/>
      <Input.TextArea aria-label={t('Belay description')} value={b.description} onChange={e=>update({route:{...structure,belays:structure.belays.map((x,j)=>j===i?{...x,description:e.target.value}:x)}})}/></Space>)}
    <Button onClick={()=>update({route:{...structure,belays:[...structure.belays,{id:crypto.randomUUID(),name:`${t('Belay')} ${structure.belays.length+1}`,kind:'UNKNOWN',description:'',position:null,observations:[]}]}})}>{t('Add belay')}</Button>
    <Typography.Title level={5}>{t('Descent')}</Typography.Title>
    {structure.descents.map((d,di)=><div key={d.id}><Input aria-label={t('Descent name')} value={d.name} onChange={e=>update({route:{...structure,descents:structure.descents.map((x,i)=>i===di?{...x,name:e.target.value}:x)}})}/>
     {d.steps.map((step,si)=>{const set=(patch:Partial<typeof step>)=>update({route:{...structure,descents:structure.descents.map((x,i)=>i===di?{...x,steps:x.steps.map((s,j)=>j===si?{...s,...patch} as typeof s:s)}:x)}});
      return <Space key={si} align="start" wrap><strong>{t(step.kind==='WALK'?'Walk':'Rappel')}</strong><InputNumber<number> aria-label={t('Descent length (m)')} min={0.1} value={step.lengthMetres} onChange={lengthMetres=>set({lengthMetres})}/>
       <Input.TextArea aria-label={t('Descent directions')} value={step.directions} onChange={e=>set({directions:e.target.value})}/>
       {step.kind==='WALK'?<Select mode="multiple" aria-label={t('Descent walking segments')} value={step.segmentIds} options={segments.map(i=>({value:i.id,label:i.name}))} onChange={segmentIds=>set({segmentIds})}/>:null}
       {step.kind==='RAPPEL'?<>{(['fromBelayId','toBelayId'] as const).map(key=><Select key={key} allowClear aria-label={t(key==='fromBelayId'?'Rappel from belay':'Rappel to belay')} value={step[key]} options={structure.belays.map(b=>({value:b.id,label:b.name}))} onChange={value=>set({[key]:value??null})}/>)}</>:null}</Space>;})}
     {(['WALK','RAPPEL'] as const).map(kind=><Button key={kind} onClick={()=>update({route:{...structure,descents:structure.descents.map((x,i)=>i===di?{...x,steps:[...x.steps,kind==='WALK'?{kind,directions:'',segmentIds:[],lengthMetres:null}:{kind,directions:'',lengthMetres:null,fromBelayId:null,toBelayId:null}]}:x)}})}>{t(kind==='WALK'?'Add walk':'Add rappel')}</Button>)}
    </div>)}
    <Button onClick={()=>update({route:{...structure,descents:[...structure.descents,{id:crypto.randomUUID(),name:t('Descent'),steps:[{kind:'WALK',directions:'',segmentIds:[],lengthMetres:null}]}]}})}>{t('Add descent')}</Button>
   </>:null}
  {draft?.original&&['CLIFF','ROUTE'].includes(r.kind)?<details onToggle={event=>setMediaOpen(event.currentTarget.open)}><summary>{t('Photos & Topos')}</summary>{mediaOpen?<RockdevMediaPanel placeId={r.id} roped/>:null}</details>:null}
  </Form>:<Typography.Text>{t('Loading…')}</Typography.Text>}
 </Modal>;
}

export function RopedRoutesPanel({placeId,kind,online,onChanged}:{placeId:string;kind:string;online:boolean;onChanged:()=>void}){
 const {t}=useLanguage(),[items,setItems]=useState<ClimbingExplorerItem[]>([]),[error,setError]=useState(''),[version,setVersion]=useState(0),
 [editor,setEditor]=useState<{id?:string;create?:{kind:'CLIFF'|'ROUTE';parentId:string}}>();
 useEffect(()=>{if(!online)return;const controller=new AbortController();void loadRopedChildren(placeId,controller.signal).then(p=>{setItems(p.items);setError('');}).catch(e=>{if(!controller.signal.aborted)setError(String(e));});return()=>controller.abort();},[placeId,online,version]);
 if(!['SECTOR','CLIFF'].includes(kind))return null;
 const changed=()=>{setVersion(v=>v+1);onChanged();};
 return <section aria-label={t('Roped climbing')}><Typography.Title level={5}>{t('Routes')}</Typography.Title>
  {error?<Alert type="warning" message={error}/>:null}
  <Space wrap><Button disabled={!online} onClick={()=>setEditor({create:{kind:'ROUTE',parentId:placeId}})}>{t('Add route')}</Button>
   {kind==='SECTOR'?<Button disabled={!online} onClick={()=>setEditor({create:{kind:'CLIFF',parentId:placeId}})}>{t('Add cliff')}</Button>:<Button disabled={!online} onClick={()=>setEditor({id:placeId})}>{t('Edit cliff')}</Button>}</Space>
  {items.filter(i=>i.kind==='ROUTE').map(i=><div key={i.id}><Button type="link" onClick={()=>setEditor({id:i.id})}>{i.name}</Button>
   <RopedDetails item={i} related={items} onSelect={id=>setEditor({id})}/></div>)}
  {editor?<RopedEditor {...editor} onClose={()=>setEditor(undefined)} onSaved={changed}/>:null}
 </section>;
}
