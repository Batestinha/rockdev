import {developmentStageLabel} from './presentation-registry.js';
import {ImportedClimbDetails} from './ImportedClimbDetails.js';
import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,Form,Input,InputNumber,Modal,Select,Space,Tag,Typography} from 'antd';
import {SourceAssessmentStatus,sourceAssessmentPending,GradeChip,RopedDetails,RopedSymbol,ClimbLinePending,climbLinePendingReason,UnverifiedTag,fieldVerification,unverifiedAccessibleName} from '@topomare/rockexplorer';
import {VerificationSchema,type VerificationEntry} from '@topomare/rockexplorer/climbing/unverified';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {type ClimbingExplorerItem} from '@topomare/rockexplorer/climbing/explorer';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import {ropedCreationRecord} from '@topomare/rockexplorer/climbing/roped-command';
import {emptyRopedClimb} from '@topomare/rockexplorer/climbing/roped-model';
import {ROCK_TYPE_LEAVES} from '@topomare/rockexplorer/map/rock-types';
import {ROUTE_GRADE_SYSTEMS,convertRouteGrade} from '@topomare/rockexplorer/climbing/route-grades';
import {useRopedSource} from './roped-source.js';
import type {RopedLocalStatus} from './offline-roped.js';
import {ropedEditorBatch,type RopedDraft as Draft} from './roped-editor-batch.js';
import {RockdevMediaPanel} from './DeferredMediaPanel.js';
import {useLanguage} from './language.js';
import {useRopedMapPick} from './roped-map-pick.js';
import {ropedGradeVerification} from './roped-grade-verification.js';
import {PendingReviewButton} from './PendingReviewButton.js';

export function RopedEditor({id,create,onClose,onSaved}:{id?:string|undefined;create?:{kind:'CLIFF'|'ROUTE';parentId:string}|undefined;onClose:()=>void;onSaved:()=>void}){
 const {t,language}=useLanguage(),[mediaOpen,setMediaOpen]=useState(false),[draft,setDraft]=useState<Draft>(),[pitches,setPitches]=useState<Draft[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false),[loaded,setLoaded]=useState(false),[revision,setRevision]=useState(0),[siblings,setSiblings]=useState<ClimbingExplorerItem[]>([]),[segments,setSegments]=useState<ClimbingExplorerItem[]>([]),[latitude,setLatitude]=useState<number|null>(null),[longitude,setLongitude]=useState<number|null>(null),[uncertainty,setUncertainty]=useState<number|null>(null);
 const pending=useRef<{payload:string;mutationId:string}|undefined>(undefined);
 // Connected, the owner; offline, the saved snapshot with this device's queued batches (saved for replay).
 const source=useRopedSource(),{loadRecord,loadChildren,loadSegments}=source;
 // While a position is picked on the workspace map the dialog steps aside; its draft stays here.
 const mapPick=useRopedMapPick(),[picking,setPicking]=useState(false);
 const pickOnMap=async(label:string)=>{if(!mapPick)return undefined;setPicking(true);try{return await mapPick(label);}finally{setPicking(false);}};
 const setBelayPosition=(belayId:string,position:{type:'Point';coordinates:[number,number]}|null)=>setDraft(d=>d?.record.route?{...d,record:{...d.record,
   route:{...d.record.route,belays:d.record.route.belays.map(b=>b.id===belayId?{...b,position}:b)}}}:d);
 useEffect(()=>{const controller=new AbortController();setError('');setDraft(undefined);setPitches([]);setLoaded(false);setMediaOpen(false);
  void(async()=>{
   const r=create?ropedCreationRecord(crypto.randomUUID(),create.kind,create.parentId,t(create.kind==='CLIFF'?'New cliff':'New route')):await loadRecord(id!,controller.signal);
   setLatitude(r.spatial.point?.coordinates[1]??null);setLongitude(r.spatial.point?.coordinates[0]??null);setUncertainty(r.spatial.horizontalUncertaintyMetres);
   if(r.kind==='ROUTE'&&r.parentId){const peers=await loadChildren(r.parentId,controller.signal);if(!controller.signal.aborted)setSiblings(peers.items.filter(p=>p.kind==='ROUTE'&&p.id!==r.id));}
   if(r.kind==='ROUTE'){const paths=await loadSegments(controller.signal);if(!controller.signal.aborted)setSegments(paths.items);}
   setDraft({record:{...r,grade:r.ratings?.grade.editableInRockDev?r.gradeConversion?.source??r.grade:r.grade,gradeConversion:undefined},original:create?null:r});
   const ids=r.route?.pitchIds??[],loaded:Draft[]=[];
   for(let i=0;i<ids.length;i+=4){const part=await Promise.all(ids.slice(i,i+4).map(id=>loadRecord(id,controller.signal)));loaded.push(...part.map(record=>({record:{...record,grade:record.ratings?.grade.editableInRockDev?record.gradeConversion?.source??record.grade:record.grade,gradeConversion:undefined},original:record})));}
   if(!controller.signal.aborted){setPitches(loaded);setLoaded(true);}
  })().catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:String(e));});
  return()=>controller.abort();
 },[id,create?.kind,create?.parentId,revision,loadRecord,loadChildren,loadSegments]);
 const update=(patch:Partial<ClimbingRecord>)=>setDraft(d=>d?{...d,record:{...d.record,...patch}}:d);
 const r=draft?.record,structure=r?.route;
 const save=async()=>{if(!draft||!loaded)return;setBusy(true);setError('');try{
  if((latitude===null)!==(longitude===null))throw Error('Enter both latitude and longitude');
  const position=latitude===null?null:{type:'Point' as const,coordinates:[longitude!,latitude] as [number,number]};
  const spatial=canonicalValue(position)===canonicalValue(draft.record.spatial.point)&&uncertainty===draft.record.spatial.horizontalUncertaintyMetres?draft.record.spatial:
    {...draft.record.spatial,point:position,horizontalUncertaintyMetres:uncertainty,precision:position?'APPROXIMATE' as const:'UNKNOWN' as const,evidenceIds:[]};
  const batch=ropedEditorBatch([{...draft,record:{...draft.record,spatial}},...pitches.filter(p=>p.record.parentId===draft.record.id&&(p.original||draft.record.route?.pitchIds.includes(p.record.id)))],crypto.randomUUID());
  const payload=canonicalValue(batch.commands);if(pending.current?.payload===payload)batch.mutationId=pending.current.mutationId;else pending.current={payload,mutationId:batch.mutationId};
  // Offline the same batch is kept on this device with the exact revisions it edits, and replayed when connected.
  const bases=[draft,...pitches].flatMap(d=>d.original?[d.original]:[]);
  if(batch.commands.length)await source.save(batch,bases.filter(base=>batch.commands.some(c=>c.operation==='EDIT'&&c.id===base.id)));onSaved();onClose();
 }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}};
 const field=(label:string,control:React.ReactNode,mark?:VerificationEntry)=>
  <Form.Item label={<>{t(label)} {mark?<UnverifiedTag entry={mark}/>:null}</>}>{control}</Form.Item>;
 // A climb's rating and rock are shared characteristics: stars on the author's scale, and the rock in words
 // and/or the shared rock-type taxonomy. Clearing a value removes the characteristic.
 const qualityAndRock=(record:ClimbingRecord,change:(patch:Partial<ClimbingRecord>)=>void)=>{
  const others=(key:string)=>record.characteristics.filter(c=>c.key!==key);
  const quality=record.characteristics.find(c=>c.key==='QUALITY')?.value as {stars:number;outOf?:number}|undefined;
  const rock=record.characteristics.find(c=>c.key==='ROCK_TYPE')?.value as {printed?:string;rockTypeIds?:string[]}|undefined;
  const setRock=(next:{printed?:string;rockTypeIds?:string[]})=>{const printed=next.printed?.trim(),ids=next.rockTypeIds?.length?next.rockTypeIds:undefined;
   change({characteristics:[...others('ROCK_TYPE'),...(printed||ids?[{key:'ROCK_TYPE' as const,valueSchemaVersion:1 as const,value:{...(printed?{printed}:{}),...(ids?{rockTypeIds:ids}:{})}}]:[])]});};
  const traits:Record<string,string>={'Quality (stars)':'QUALITY','Rock type':'ROCK_TYPE','Rock type (shared taxonomy)':'ROCK_TYPE'};
  const trait=(label:string,control:React.ReactNode)=>field(label,control,fieldVerification(record,'characteristics',traits[label]));
  return <Space wrap align="start">
   {trait('Quality (stars)',<Typography.Text>{quality?`${quality.stars}${quality.outOf?` / ${quality.outOf}`:t(' · scale unknown')}`:t('Not recorded')}</Typography.Text>)}
   {trait('Rock type',<Input aria-label={t('Rock type')} value={rock?.printed??''} maxLength={240} onChange={e=>setRock({...rock,printed:e.target.value})}/>)}
   {trait('Rock type (shared taxonomy)',<Select mode="multiple" allowClear aria-label={t('Rock type (shared taxonomy)')} style={{minWidth:220}} value={rock?.rockTypeIds??[]} maxCount={8}
    optionFilterProp="label" options={ROCK_TYPE_LEAVES.map(leaf=>({value:leaf.id,label:language==='pt'?leaf.portuguese:leaf.name}))} onChange={rockTypeIds=>setRock({...rock,rockTypeIds})}/>)}
  </Space>;
 };
 const climbFields=(record:ClimbingRecord,change:(patch:Partial<ClimbingRecord>)=>void)=>{
  const v=record.roped??emptyRopedClimb(),set=(patch:Partial<typeof v>)=>change({roped:{...v,...patch}}),grade=record.grade,converted=grade?convertRouteGrade(grade):null;
  const gradeEditable=![draft,...pitches].find(d=>d?.record.id===record.id)?.original||record.ratings?.grade.editableInRockDev===true;
  const keys:Record<string,string>={'Protection':'protectionStyle','Length (m)':'lengthMetres','Bolts':'boltCount',
   'Quickdraws':'quickdrawCount','Rope length (m)':'ropeLengthMetres','Gear':'gearNotes','Obligatory grade (French)':'obligatoryGrade',
   'Aid grade':'aidGrade','Seriousness / commitment':'seriousness','Equipment observation':'equipmentObservations'};
  const climbField=(label:string,control:React.ReactNode)=>field(label,control,label==='Grade'?fieldVerification(record,'grade'):fieldVerification(record,'roped',keys[label]));
  return <>
   {climbField('Protection',<Select aria-label={t('Protection')} value={v.protectionStyle} onChange={protectionStyle=>set({protectionStyle})}
    options={['SPORT','TRAD','MIXED','UNKNOWN'].map(value=>({value,label:<Space><RopedSymbol protectionStyle={value} size={32}/>{t({SPORT:'Sport',TRAD:'Traditional',MIXED:'Mixed protection',UNKNOWN:'Not recorded'}[value]!)}</Space>}))}/>)}
   {climbField('Grade',<Space.Compact style={{width:'100%'}}><Select disabled={!gradeEditable} aria-label={t('Grade system')} value={grade?.system??'FRENCH'} style={{minWidth:150}}
    options={ROUTE_GRADE_SYSTEMS.map(value=>({value,label:value}))} onChange={system=>change({grade:{system,value:grade?.value??''}})}/>
    <Input disabled={!gradeEditable} aria-label={t('Source grade')} value={grade?.value??''} maxLength={100} onChange={e=>change({grade:e.target.value?{system:grade?.system??'FRENCH',value:e.target.value}:null})}/></Space.Compact>)}
   {converted?<><Typography.Paragraph type="secondary">{converted.french?`${t('French')}: ${converted.french.value}`:t('Conversion unavailable')}</Typography.Paragraph><UnverifiedTag entry={fieldVerification(record,'grade')} subject={t('Source grade')}/></>:null}
   {climbField('Length (m)',<InputNumber<number> aria-label={t('Length (m)')} min={0.1} max={100000} value={v.lengthMetres} onChange={lengthMetres=>set({lengthMetres})}/>)}
   {climbField('Bolts',<InputNumber<number> aria-label={t('Bolts')} min={0} max={10000} precision={0} value={v.boltCount} onChange={boltCount=>set({boltCount})}/>)}
   <Space wrap>{climbField('Quickdraws',<InputNumber<number> aria-label={t('Quickdraws')} min={0} max={200} precision={0} value={v.quickdrawCount??null} onChange={quickdrawCount=>set({quickdrawCount})}/>)}
    {climbField('Rope length (m)',<InputNumber<number> aria-label={t('Rope length (m)')} min={1} max={200} value={v.ropeLengthMetres??null} onChange={ropeLengthMetres=>set({ropeLengthMetres})}/>)}</Space>
   {qualityAndRock(record,change)}
   {climbField('Gear',<Input.TextArea aria-label={t('Gear')} value={v.gearNotes} maxLength={10000} onChange={e=>set({gearNotes:e.target.value})}/>)}
   {climbField('Obligatory grade (French)',<Input aria-label={t('Obligatory grade (French)')} value={v.obligatoryGrade?.value??''} maxLength={100} onChange={e=>set({obligatoryGrade:e.target.value?{system:'French',value:e.target.value}:null})}/>)}
   {climbField('Aid grade',<Input aria-label={t('Aid grade')} value={v.aidGrade??''} maxLength={100} onChange={e=>set({aidGrade:e.target.value||null})}/>)}
   {climbField('Seriousness / commitment',<Input aria-label={t('Seriousness / commitment')} value={v.seriousness??''} maxLength={2000} onChange={e=>set({seriousness:e.target.value||null})}/>)}
   {v.equipmentObservations.length?<UnverifiedTag entry={fieldVerification(record,'roped','equipmentObservations')} subject={t('Equipment observation')}/>:null}
   {v.equipmentObservations.map((o,i)=><Space key={i} align="start" wrap><Input type="date" aria-label={t('Observation date')} value={o.observedAt.slice(0,10)} onChange={e=>{if(e.target.value)set({equipmentObservations:v.equipmentObservations.map((x,j)=>j===i?{...x,observedAt:e.target.value+'T12:00:00Z'}:x)});}}/>
    <Input.TextArea aria-label={t('Equipment observation')} value={o.note} onChange={e=>set({equipmentObservations:v.equipmentObservations.map((x,j)=>j===i?{...x,note:e.target.value}:x)})}/></Space>)}
   <Button onClick={()=>set({equipmentObservations:[...v.equipmentObservations,{observedAt:new Date().toISOString(),note:''}]})} disabled={v.equipmentObservations.length>=100}>{t('Add equipment observation')}</Button>
  </>;
 };
 return <Modal open={!picking} width={760} title={t(r?.kind==='CLIFF'?'Edit cliff':r?.kind==='PITCH'?'Edit pitch':'Edit route')} onCancel={onClose} onOk={()=>void save()} confirmLoading={busy} okButtonProps={{disabled:!draft||!loaded}} destroyOnHidden>
  {error?<Alert type="error" message={error} action={<Button onClick={()=>setRevision(v=>v+1)}>{t('Reload')}</Button>}/>:null}
  {r?<Form component="div" layout="vertical">
   <ImportedClimbDetails id={r.id} record={r} online={source.online} onDraftChange={patch=>update(ClimbingRecordSchema.parse({...r,...patch}))}>{section=><>
   {section==='details'?<>
   {field('Name',<Input aria-label={t('Name')} value={r.name} maxLength={240} onChange={e=>update({name:e.target.value})}/>,fieldVerification(r,'name'))}
   {field('Description',<Input.TextArea aria-label={t('Description')} value={r.description} autoSize={{minRows:2,maxRows:8}} onChange={e=>update({description:e.target.value})}/>,fieldVerification(r,'description'))}
   {field('Development stage',<Select aria-label={t('Development stage')} value={r.stage} options={['DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED','ARCHIVED'].map(value=>({value,label:t(developmentStageLabel(value))}))} onChange={stage=>update({stage})}/>)}
   <Space wrap>{field('Latitude',<InputNumber<number> aria-label={t('Latitude')} min={-90} max={90} value={latitude} onChange={setLatitude}/>)}
     {field('Longitude',<InputNumber<number> aria-label={t('Longitude')} min={-180} max={180} value={longitude} onChange={setLongitude}/>)}
     {field('Position uncertainty (m)',<InputNumber<number> aria-label={t('Position uncertainty (m)')} min={0} max={20000000} value={uncertainty} onChange={setUncertainty}/>)}
     {mapPick?<Button onClick={()=>void pickOnMap(r.name||t(r.kind==='CLIFF'?'New cliff':'New route')).then(c=>{if(c){setLongitude(c[0]);setLatitude(c[1]);}})}>{t('Place on map')}</Button>:null}</Space>
   </>:null}
   {section==='climbing'?<>
   {r.kind==='CLIFF'?<>
    {field('Height (m)',<InputNumber<number> aria-label={t('Height (m)')} min={0.1} value={r.cliff?.heightMetres??null} onChange={heightMetres=>update({cliff:{schemaVersion:1,heightMetres,aspectDegrees:r.cliff?.aspectDegrees??null,notes:r.cliff?.notes??''}})}/>,fieldVerification(r,'cliff','heightMetres'))}
    {field('Aspect (degrees)',<InputNumber<number> aria-label={t('Aspect (degrees)')} min={0} max={359.99} value={r.cliff?.aspectDegrees??null} onChange={aspectDegrees=>update({cliff:{schemaVersion:1,heightMetres:r.cliff?.heightMetres??null,aspectDegrees,notes:r.cliff?.notes??''}})}/>,fieldVerification(r,'cliff','aspectDegrees'))}
    {field('Cliff notes',<Input.TextArea aria-label={t('Cliff notes')} value={r.cliff?.notes??''} maxLength={10000} onChange={e=>update({cliff:{schemaVersion:1,heightMetres:r.cliff?.heightMetres??null,aspectDegrees:r.cliff?.aspectDegrees??null,notes:e.target.value}})}/>,fieldVerification(r,'cliff','notes'))}
   </>:climbFields(r,update)}
   {structure?<>
    {field('Variant of',<Select allowClear aria-label={t('Variant of')} value={structure.variantOfId} options={siblings.filter(i=>!(i.details.route as {variantOfId?:string}|undefined)?.variantOfId).map(i=>({value:i.id,label:i.name}))} onChange={variantOfId=>update({route:{...structure,variantOfId:variantOfId??null}})}/>)}
    {structure.variantOfId?<Button onClick={()=>{void loadRecord(structure.variantOfId!).then(async main=>{
      const ids=(main.route?.pitchIds??[]).filter(id=>!structure.pitchIds.includes(id)),shared:Draft[]=[];
      for(let i=0;i<ids.length;i+=4)shared.push(...(await Promise.all(ids.slice(i,i+4).map(id=>loadRecord(id)))).map(record=>({record,original:record})));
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
     return <details key={id}><summary>{index+1}. {p.record.name} <UnverifiedTag entry={fieldVerification(p.record,'name')}/>{owned?'':` · ${t('Shared pitch')}`}</summary><Space wrap>
      <Button disabled={index===0} onClick={()=>move(-1)}>{t('Move up')}</Button><Button disabled={index===structure.pitchIds.length-1} onClick={()=>move(1)}>{t('Move down')}</Button>
      <Button onClick={()=>update({route:{...structure,pitchIds:structure.pitchIds.filter(p=>p!==id),pitchSequenceComplete:false}})}>{t('Remove from sequence')}</Button></Space>
      {owned?<>{field('Pitch name',<Input aria-label={t('Pitch name')} value={p.record.name} onChange={e=>set({name:e.target.value})}/>,fieldVerification(p.record,'name'))}
       {field('Pitch description',<Input.TextArea aria-label={t('Pitch description')} value={p.record.description} onChange={e=>set({description:e.target.value})}/>,fieldVerification(p.record,'description'))}{climbFields(p.record,set)}
       {(['startBelayId','endBelayId'] as const).map(key=>field(key==='startBelayId'?'Start belay':'End belay',<Select key={key} allowClear aria-label={t(key==='startBelayId'?'Start belay':'End belay')} value={p.record.pitch?.[key]??null}
         options={structure.belays.map(b=>({value:b.id,label:b.name}))} onChange={value=>set({pitch:{schemaVersion:1,startBelayId:p.record.pitch?.startBelayId??null,endBelayId:p.record.pitch?.endBelayId??null,[key]:value??null}})}/>))}</>:<Typography.Paragraph>{t('Edit shared pitches on their owning route.')}</Typography.Paragraph>}
     </details>;})}
    <Button disabled={structure.pitchIds.length>=100} onClick={()=>{const pitch={...ropedCreationRecord(crypto.randomUUID(),'PITCH',r.id,`${t('Pitch')} ${structure.pitchIds.length+1}`),visibility:r.visibility,stage:r.stage};
      setPitches(p=>[...p,{record:pitch,original:null}]);update({route:{...structure,pitchIds:[...structure.pitchIds,pitch.id],pitchSequenceComplete:false}});}}>{t('Add pitch')}</Button>
    <Typography.Title level={5}>{t('Belays')}</Typography.Title>
    {structure.belays.map((b,i)=><Space key={b.id} align="start" wrap><Input aria-label={t('Belay name')} value={b.name} onChange={e=>update({route:{...structure,belays:structure.belays.map((x,j)=>j===i?{...x,name:e.target.value}:x)}})}/>
      <Select aria-label={t('Belay kind')} value={b.kind} options={['BOLTED','GEAR','NATURAL','MIXED','UNKNOWN'].map(value=>({value,label:t(value.toLowerCase())}))} onChange={kind=>update({route:{...structure,belays:structure.belays.map((x,j)=>j===i?{...x,kind}:x)}})}/>
      <Input.TextArea aria-label={t('Belay description')} value={b.description} onChange={e=>update({route:{...structure,belays:structure.belays.map((x,j)=>j===i?{...x,description:e.target.value}:x)}})}/>
      {mapPick?<Button aria-label={t('Place {value1} on map',{value1:b.name||t('Belay')})} onClick={()=>void pickOnMap(b.name||t('Belay')).then(c=>{if(c)setBelayPosition(b.id,{type:'Point',coordinates:c});})}>
        {t(b.position?'Move on map':'Place on map')}</Button>:null}
      {b.position?<Typography.Text type="secondary">{`${b.position.coordinates[1].toFixed(6)}, ${b.position.coordinates[0].toFixed(6)}`}
        <Button type="link" size="small" onClick={()=>setBelayPosition(b.id,null)}>{t('Clear position')}</Button></Typography.Text>:null}</Space>)}
    <Button onClick={()=>update({route:{...structure,belays:[...structure.belays,{id:crypto.randomUUID(),name:`${t('Belay')} ${structure.belays.length+1}`,kind:'UNKNOWN',description:'',position:null,observations:[]}]}})}>{t('Add belay')}</Button>
    <Typography.Title level={5}>{t('Descent / Downclimb')}</Typography.Title>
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
  {draft?.original&&['CLIFF','ROUTE'].includes(r.kind)?<details onToggle={event=>setMediaOpen(event.currentTarget.open)}><summary>{t('Photos & Topos')}</summary>{mediaOpen?<RockdevMediaPanel placeId={r.id} roped placeKind={r.kind} ownerRecord={draft.original}/>:null}</details>:null}
  </>:null}
  {/* The ascent history sits in Details (2.7.0). */}
  {section==='details'?<>
    {r.roped?field('First ascent',<Input aria-label={t('First ascent')} value={r.roped.firstAscent} maxLength={2000} onChange={e=>update({roped:{...r.roped!,firstAscent:e.target.value}})}/>):null}
    {pitches.filter(p=>p.record.parentId===r.id&&p.record.roped).map(p=><div key={p.record.id}><strong>{p.record.name}</strong>{field('First ascent',<Input aria-label={t('First ascent')} value={p.record.roped!.firstAscent} onChange={e=>setPitches(items=>items.map(item=>item.record.id===p.record.id?{...item,record:{...item.record,roped:{...item.record.roped!,firstAscent:e.target.value}}}:item))}/>)}</div>)}
  </>:null}
  </>}</ImportedClimbDetails>
  </Form>:<Typography.Text>{t('Loading…')}</Typography.Text>}
 </Modal>;
}

/** Scouted was retired on 2026-11-12 (user: a dead concept); it is offered nowhere. */
const STAGES=['DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED'] as const;
const pointOf=(item:ClimbingExplorerItem):[number,number]|undefined=>item.geometry?.type==='Point'?[item.geometry.coordinates[0]!,item.geometry.coordinates[1]!]:undefined;
export type RopedPositionRequest={id:string;kind:'CLIFF'|'ROUTE';name:string};
/** Routes of a sector or cliff. Each route's stage changes here as a boulder's does on the map; its start point is
 * placed on the map, and a positioned route can be offered to OpenStreetMap as a route bottom. */
export function RopedRoutesPanel({placeId,kind,online,onChanged,onPosition,onAddCliff,onOsm,editId,onEditId}:{placeId:string;kind:string;online:boolean;onChanged:()=>void;
  onPosition?:((request:RopedPositionRequest)=>void)|undefined;onAddCliff?:(()=>void)|undefined;
  onOsm?:((route:{id:string;name:string;coordinate:[number,number]})=>void)|undefined;editId?:string|undefined;onEditId?:((id:string|undefined)=>void)|undefined}){
 const {t,tm}=useLanguage(),[items,setItems]=useState<ClimbingExplorerItem[]>([]),[error,setError]=useState(''),[version,setVersion]=useState(0),
 [editor,setEditor]=useState<{id?:string;create?:{kind:'CLIFF'|'ROUTE';parentId:string}}>(),[busy,setBusy]=useState<string>();
 const pendingStage=useRef<{key:string;mutationId:string}|undefined>(undefined);
 const source=useRopedSource(),[status,setStatus]=useState<ReadonlyMap<string,RopedLocalStatus>>(new Map());
 const canRoute=source.canCreate('ROUTE'),canCliff=source.canCreate('CLIFF');
 // Offline the panel reads the saved owner snapshot with this device's queued changes laid over it.
 useEffect(()=>{const controller=new AbortController();void source.loadChildren(placeId,controller.signal).then(p=>{setItems(p.items);setStatus(p.status??new Map());setError('');})
  .catch(e=>{if(!controller.signal.aborted){setItems([]);setError(e instanceof Error?e.message:String(e));}});return()=>controller.abort();},[placeId,source,version]);
 useEffect(()=>{if(editId){setEditor({id:editId});onEditId?.(undefined);}},[editId,onEditId]);
 if(!['SECTOR','CLIFF'].includes(kind))return null;
 const changed=()=>{setVersion(v=>v+1);onChanged();};
 const changeStage=async(id:string,stage:typeof STAGES[number])=>{
  if(busy)return;setBusy(id);setError('');
  try{const current=await source.loadRecord(id);if(current.stage===stage)return;
   const batch=ropedEditorBatch([{record:{...current,stage},original:current}],crypto.randomUUID());batch.reason='Change a route stage';
   const key=canonicalValue(batch.commands);if(pendingStage.current?.key===key)batch.mutationId=pendingStage.current.mutationId;else pendingStage.current={key,mutationId:batch.mutationId};
   await source.save(batch,[current]);pendingStage.current=undefined;changed();
  }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(undefined);}
 };
 return <section aria-label={t('Roped climbing')}><Typography.Title level={5}>{t('Routes')}</Typography.Title>
  {error?<Alert type="warning" message={tm(error)}/>:null}
  <Space wrap><Button disabled={!canRoute} onClick={()=>setEditor({create:{kind:'ROUTE',parentId:placeId}})}>{t('Add route')}</Button>
   {kind==='SECTOR'?<Button disabled={!canCliff} onClick={()=>online&&onAddCliff?onAddCliff():setEditor({create:{kind:'CLIFF',parentId:placeId}})}>{t('Add cliff')}</Button>:kind==='CLIFF'?<Button disabled={!canCliff} onClick={()=>setEditor({id:placeId})}>{t('Edit cliff')}</Button>:null}</Space>
  {!online?<Typography.Paragraph type="secondary">{t('Offline: changes are saved on this device and sent when you reconnect.')}</Typography.Paragraph>:null}
  {items.filter(i=>i.kind==='ROUTE').map(i=>{const point=pointOf(i),record=i.view?.record;
   const verification=(record?record.verification:VerificationSchema.safeParse(i.details.verification).data),nameMark=fieldVerification({verification},'name');return <div key={i.id}><Space wrap>
   <Button type="link" aria-label={unverifiedAccessibleName(i.name,nameMark,t)} onClick={()=>setEditor({id:i.id})}>{i.name}</Button>
   <UnverifiedTag entry={nameMark}/>
   {/* The route's shown grade (a project reads "Proj"; a2, 2026-11-20), as on every row that lists a climb. */}
   {typeof i.details.gradeValue==='string'&&i.details.gradeValue?<><GradeChip grade={i.details.gradeValue}/> <UnverifiedTag entry={ropedGradeVerification(i)}/></>:null}
   {status.get(i.id)==='ON_DEVICE'?<Tag color="gold">{t('Saved on this device')}</Tag>:status.get(i.id)==='NEEDS_REVIEW'?<Tag color="red">{t('Needs review in Offline & Sync')}</Tag>:null}
   <ClimbLinePending reason={climbLinePendingReason(record?.climb)}/><SourceAssessmentStatus items={sourceAssessmentPending(record??{...i.details,id:i.id,kind:i.kind},i.view?.ancestors??i.path??[])}/>
   <UnverifiedTag entry={fieldVerification({verification},'climb','rockId')} subject={t('Physical cliff placement')}/>
   {String(record?.review)==='MARKED_PENDING'?<Tag color="gold">{t('Awaiting human review')}</Tag>:null}
   {i.view?.record.review==='PENDING'?<Tag color="gold">{t('Pending review')}</Tag>:null}
   {i.view?.record.review==='PENDING'?<PendingReviewButton id={i.id} revision={i.view.record.revision} onAccepted={changed}/>:null}
   <Select size="small" aria-label={t('Stage of {value1}',{value1:i.name})} value={i.lifecycle} disabled={!canRoute||busy!==undefined||status.get(i.id)!==undefined&&status.get(i.id)!=='SAVED'} style={{minWidth:170}}
    options={[...STAGES,...(STAGES.includes(i.lifecycle as typeof STAGES[number])?[]:[i.lifecycle])].map(value=>({value,label:t(developmentStageLabel(value))}))}
    onChange={stage=>void changeStage(i.id,stage as typeof STAGES[number])}/>
   {onPosition?<Button size="small" disabled={!online} onClick={()=>onPosition({id:i.id,kind:'ROUTE',name:i.name})}>{t(point?'Move start on map':'Place start on map')}</Button>:null}
   {onOsm&&point?<Button size="small" disabled={!online} onClick={()=>onOsm({id:i.id,name:i.name,coordinate:point})}>{t('Add to OpenStreetMap')}</Button>:null}</Space>
   <RopedDetails item={i} related={items} onSelect={id=>setEditor({id})}/></div>;})}
  {editor?<RopedEditor {...editor} onClose={()=>setEditor(undefined)} onSaved={changed}/>:null}
 </section>;
}
