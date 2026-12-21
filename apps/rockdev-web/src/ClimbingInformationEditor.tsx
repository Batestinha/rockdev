import { ActionMenu, Alert, BodyText, Button, ComboBox, ConfirmationDialog, Field, Form, Input, InputNumber, Space, TextArea, useFormController, useFormValue } from "@topomare/ui";
import {useEffect,useState} from 'react';

import {apiRequest} from '@topomare/rockdev-web-ui';
import {ApproachWalkSummary,ClimbingInformation,UnverifiedSummary,UnverifiedTag,unverifiedFieldLabel,approachDisplayCharacteristics,characteristicLabels,ACCESS_CHARACTERISTICS,APPROACH_CHARACTERISTICS,CLIMBING_CHARACTERISTICS,type VerificationEntry} from '@topomare/rockexplorer';
import {ClimbingCommandBatchSchema} from '@topomare/rockexplorer/climbing/record-state';
import {ClimbingRecordSchema,type ClimbingRecord,type RecordPatch} from '@topomare/rockexplorer/climbing/model';
import {FieldEditSchema,fieldPatch,type FieldTarget} from '@topomare/rockexplorer/climbing/fields';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import {AdditionalCharacteristicKeySchema} from '@topomare/rockexplorer/climbing/characteristic-details';
import {informationAppliesTo,type RecordInformationField} from '@topomare/rockexplorer/climbing/record-information';
import type {CharacteristicKey} from '@topomare/rockexplorer/climbing/characteristics';
import {climbingCharacteristicAppliesTo} from '@topomare/rockexplorer/climbing/characteristic-registry';
import {ROCK_TYPE_LEAVES} from '@topomare/rockexplorer/map/rock-types';
import {loadClimbingRecord,loadRopedChildren} from './climbing-record-api.js';
import {useLanguage} from './language.js';

const choices:Record<string,readonly string[]>={
 WALL_ANGLE:['SLAB','VERTICAL','OVERHANG','ROOF'],HOLD_TYPES:['CRIMP','EDGE','SLOPER','POCKET','JUG','PINCH','CRACK','HUECO'],
 MOVEMENT_STYLE:['COMPRESSION','DYNAMIC','POWERFUL','TECHNICAL','BALANCE','ENDURANCE','MANTLE','LAYBACK','JAMMING'],
 ROCK_STABILITY:['SOLID','FRIABLE','LOOSE','FRAGILE'],SEA_EXPOSURE:['WAVES','SWELL','SEA_SPRAY','CALM_SEA_REQUIRED'],
 SUN_EXPOSURE:['MORNING_SUN','AFTERNOON_SUN','ALL_DAY_SUN','SHADE','MIXED'],WIND_EXPOSURE:['EXPOSED','SHELTERED','WIND_CORRIDOR'],
 START_POSITION:['SIT','CROUCH','STAND','HANG','LYING'],FINISH_RULE:['TOP_OUT','DROP_OFF','MATCH','JOIN_CLIMB','ELIMINATE'],
 accessRules:['CLOSURE','CAPACITY_LIMIT','PERMISSION','SITE_PRACTICE'],history:['FIRST_ASCENT','OPENED','EQUIPPED','FIRST_FREE_ASCENT','REBOLTED','DEVELOPMENT'],
 equipment:['BOLTS','BELAY','ANCHOR','OTHER'],descents:['DOWNCLIMB','WALK','RAPPEL','LOWER_OFF'],
 classifications:['STYLE','TYPE'],gradeReadings:['TABLE','PHOTO_CAPTION'],
};
const headings:Record<RecordInformationField,string>={
 accessRules:'Access restrictions and site rules',history:'Ascent and development history',equipment:'Equipment observations',descents:'Descent / Downclimb',
 classifications:'Guide classifications',gradeReadings:'Grades as printed',
};
type Target=Extract<FieldTarget,{field:'CHARACTERISTIC'|'INFORMATION'}>;
type Row=Record<string,unknown>;
function optionalValues(value:unknown):unknown{
 if(value===undefined||value===null||value==='')return undefined;
 if(Array.isArray(value))return value.length?value.map(optionalValues).filter(v=>v!==undefined):undefined;
 if(typeof value==='object'){
  const entries=Object.entries(value).flatMap(([key,value])=>{const clean=optionalValues(value);return clean===undefined?[]:[[key,clean]];});
  return entries.length?Object.fromEntries(entries):undefined;
 }
 return value;
}
/** The adapter submits the owner's field command. Saving one entry group never
 * overwrites an unrelated characteristic or changes retained source evidence. */
/** Rockexplorer 2.7.0 panel sections: "details" (everything but, for a sector, how it is reached), "approach" (a sector's
 * approach statements and access rules), "sources". The earlier tab keys stay for the imported-climb and roped editors. */
type EditorSection='details'|'approach'|'sources'|'climbing'|'access'|'history';
const sectionCharacteristics=(section:EditorSection,approachElsewhere:boolean):readonly CharacteristicKey[]=>section==='details'?
  [...CLIMBING_CHARACTERISTICS,...ACCESS_CHARACTERISTICS.filter(key=>!(approachElsewhere&&APPROACH_CHARACTERISTICS.includes(key)))]:
  section==='approach'?APPROACH_CHARACTERISTICS:section==='climbing'?CLIMBING_CHARACTERISTICS:section==='access'?ACCESS_CHARACTERISTICS:[];
const sectionFields=(section:EditorSection,approachElsewhere:boolean):readonly RecordInformationField[]=>section==='details'?
  ['gradeReadings','classifications','equipment','descents','history',...(approachElsewhere?[]:['accessRules' as const])]:section==='approach'?['accessRules']:
  section==='climbing'?['equipment','descents']:section==='access'?['accessRules']:section==='history'?['history']:[];
export function ClimbingInformationEditor({record,section,online,onChanged,onDraftChange,omitCharacteristics=[],approachElsewhere=false,cliffPlacementName}:{record:ClimbingRecord;section:EditorSection;
 /** With "details": a sector edits how it is reached in its approach section. */
 approachElsewhere?:boolean;online:boolean;onChanged:()=>void;onDraftChange?:((patch:RecordPatch)=>void)|undefined;omitCharacteristics?:readonly string[];
 cliffPlacementName?:string|undefined}){
 const {t,tm,dateLocale}=useLanguage(),[current,setCurrent]=useState(record),[target,setTarget]=useState<Target>(),[basis,setBasis]=useState<ClimbingRecord>(),
  [busy,setBusy]=useState(false),[error,setError]=useState<string>(),form=useFormController<{entries:Row[]}>();
 const [related,setRelated]=useState<{value:string;label:string}[]>([]),[belays,setBelays]=useState<{value:string;label:string}[]>([]);
 useEffect(()=>setCurrent(record),[record]);
 const fields = useFormValue('entries',form) ?? [];
 const add = (row:Row) => form.setValue('entries',[...fields,row]);
 const remove = (index:number) => form.setValue('entries',fields.filter((_,i)=>i!==index));
 const begin=async(next:Target)=>{
  setError(undefined);setBusy(true);
  try{let fresh=current;
   if(!onDraftChange)fresh=await loadClimbingRecord(current.id);
   setCurrent(fresh);setBasis(fresh);setTarget(next);
   const characteristic=next.field==='CHARACTERISTIC'?fresh.characteristics.find(value=>value.key===next.key):undefined;
   const entries=next.field==='INFORMATION'?fresh.information?.[next.key]??[]:characteristic?.key==='ROCK_TYPE'
    ?[{text:characteristic.value.printed??'',rockTypeIds:characteristic.value.rockTypeIds}]:characteristic&&'observations' in characteristic.value?characteristic.value.observations:[];
   form.setValue('entries',structuredClone(entries));
   setRelated([]);setBelays((fresh.route?.belays??[]).map(b=>({value:b.id,label:b.name||t('Belay')})));
   if(online&&['START_POSITION','FINISH_RULE'].includes(next.key)){
    const parent=fresh.climb?.rockId??fresh.parentId;
    if(parent){const rock=await loadClimbingRecord(parent);
     if(rock.kind==='BOULDER'){const children=await loadRopedChildren(parent);setRelated(children.items.filter(item=>item.kind==='PROBLEM'&&item.id!==fresh.id).map(item=>({value:item.id,label:item.name})));}}
   }
   if(online&&fresh.kind==='PITCH'&&['history','equipment'].includes(next.key)){
    const routeId=fresh.climb?.routeId??fresh.parentId;
    if(routeId){const route=await loadClimbingRecord(routeId);setBelays((route.route?.belays??[]).map(b=>({value:b.id,label:b.name||t('Belay')})));}
   }
  }catch(caught){setError(caught instanceof Error?caught.message:String(caught));}finally{setBusy(false);}
 };
 const save=async()=>{
  if(!basis||!target)return;
  setBusy(true);setError(undefined);
  try{const values=await form.validate();
   const original=target.field==='INFORMATION'?basis.information?.[target.key]??[]:(()=>{const v=basis.characteristics.find(value=>value.key===target.key);return v&&'observations' in v.value?v.value.observations:[];})();
   const entries=values.entries.map(entry=>{
    const cleaned=optionalValues(entry) as Row;
    // A human rewrite is a correction; it must not impersonate the source.
    if(!original.some(value=>canonicalValue(value)===canonicalValue(cleaned))){delete cleaned.sourceId;delete cleaned.evidenceIds;delete cleaned.sourceDate;}
    return cleaned;
   });
   const value=target.field==='INFORMATION'?entries:!entries.length?null:target.key==='ROCK_TYPE'
    ?{key:'ROCK_TYPE',valueSchemaVersion:1,value:{printed:entries[0]!.text,rockTypeIds:entries[0]!.rockTypeIds}}
    :{key:target.key,valueSchemaVersion:1,value:{observations:entries}};
   const command=FieldEditSchema.parse({...target,mutationId:crypto.randomUUID(),expectedRevision:basis.revision,value});
   if(onDraftChange){const patch=fieldPatch(current,basis,command);onDraftChange(patch);setCurrent(ClimbingRecordSchema.parse({...current,...patch}));setTarget(undefined);return;}
   const response=await apiRequest(`/v1/rockdev/climbing/records/${encodeURIComponent(basis.id)}/fields`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(command)});
   if(!response.ok)throw Error(response.status===409?t('This record changed. Refresh before saving.'):t('Could not save changes'));
   const receipt=await response.json() as {record:unknown};setCurrent(ClimbingRecordSchema.parse(receipt.record));
   setTarget(undefined);onChanged();
  }catch(caught){setError(caught instanceof Error?caught.message:String(caught));}finally{setBusy(false);}
 };
 // Unverified readings (core 2.6.0): the values this section shows that the owner marks. A person who checked one confirms
 // it as shown (CONFIRM, bound to the shown value, never freezing it); editing it clears the mark through the correction.
 // Online only: CONFIRM needs the record's current revision.
 const sectionKeys=new Set<string>(sectionCharacteristics(section,approachElsewhere));
 const sectionInformation=new Set<string>(sectionFields(section,approachElsewhere));
 const marked=(record:ClimbingRecord):VerificationEntry[]=>(record.verification?.unverified??[]).filter(entry=>
  entry.field==='characteristics'?sectionKeys.has(entry.key??''):entry.field==='information'?sectionInformation.has(entry.key??''):section==='climbing'||section==='details');
 const confirm=async(selected?:VerificationEntry)=>{
  setBusy(true);setError(undefined);
  try{const fresh=await loadClimbingRecord(current.id);
   if(fresh.revision!==current.revision)throw Error(t('This record changed. Refresh before saving.'));
   const paths=marked(fresh).filter(entry=>!selected||entry.field===selected.field&&entry.key===selected.key);
   if(selected&&!paths.some(entry=>canonicalValue(entry)===canonicalValue(selected)))
     throw Error(t('This record changed. Refresh before saving.'));
   if(paths.length){
    const batch=ClimbingCommandBatchSchema.parse({mutationId:crypto.randomUUID(),commands:[{operation:'CONFIRM',id:fresh.id,expectedRevision:fresh.revision,
     paths:paths.map(entry=>entry.key===undefined?{field:entry.field}:{field:entry.field,key:entry.key})}]});
    const response=await apiRequest('/v1/rockdev/climbing/commands',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(batch)});
    if(!response.ok)throw Error(response.status===409?t('This record changed. Refresh before saving.'):response.status===403?t('You cannot confirm this record.'):t('Could not save changes'));
   }
   setCurrent(await loadClimbingRecord(fresh.id));onChanged();
  }catch(caught){setError(caught instanceof Error?caught.message:String(caught));}finally{setBusy(false);}
 };
 const shownMarks=marked(current);
 const publicReview=current.review==='MARKED_PENDING';
 const key=target?.key??'',isInfo=target?.field==='INFORMATION';
 const label=target?.field==='INFORMATION'?headings[target.key]:target?characteristicLabels[target.key]:'';
 const maxTextLength=key==='ROCK_TYPE'||key==='classifications'?240:key==='gradeReadings'?2000:4000;
 const options=(items:readonly string[])=>items.map(value=>({value,label:t(value.toLowerCase().replaceAll('_',' '))}));
 const text=(index:number,name:string,label:string)=> <Field name={['entries',index,name]} label={t(label)}><Input maxLength={2000} /></Field>;
 const available:Target[]=[...sectionCharacteristics(section,approachElsewhere)
  .filter(key=>(key==='ROCK_TYPE'||AdditionalCharacteristicKeySchema.safeParse(key).success)&&climbingCharacteristicAppliesTo(key,current.kind))
  .map(key=>({field:'CHARACTERISTIC' as const,key:key as Exclude<typeof key,'APPROACH_DISTANCE'>})),
  ...sectionFields(section,approachElsewhere)
  .filter(key=>informationAppliesTo(key,current.kind)).map(key=>({field:'INFORMATION' as const,key}))];
 // An approach shows the owner's derived distance, steepness and safety beside its own values, labelled "Computed" only
 // where the owner measured them from the walk and the terrain (core approachDisplayCharacteristics, as on RockDB).
 const shown=current.kind==='APPROACH'?approachDisplayCharacteristics(current):undefined;
 return <>
  {(online||onDraftChange)&&available.length?<ActionMenu actions={available.map(value=>({key:value.key,label:t(value.field==='INFORMATION'?headings[value.key]:characteristicLabels[value.key]),onClick:()=>void begin(value)}))} activation="click">
   <Button disabled={busy}>{t('Add information')}</Button>
  </ActionMenu>:null}
  {shownMarks.length?<div className="unverified-confirm" data-unverified-section={section}>
   <UnverifiedSummary record={{verification:{unverified:shownMarks as [VerificationEntry,...VerificationEntry[]]}}}/>
   <Space wrap>{shownMarks.map(entry=>{
      const placement=entry.field==='climb'&&entry.key==='rockId';
      const exactCliff=placement&&cliffPlacementName&&current.climb?.rockId===current.parentId;
      const literal=entry.field==='name'?current.name:entry.field==='description'?current.description:
        entry.field==='grade'&&current.grade?`${current.grade.value} (${current.grade.system})`:
        entry.field==='printedLabel'?current.printedLabel:undefined;
      const canShowValue=Boolean(exactCliff||literal||entry.field==='characteristics'||entry.field==='information');
      return <Space key={entry.field+':'+(entry.key??'')}>
        {exactCliff?<BodyText>{t('Physical cliff placement')} · {cliffPlacementName}</BodyText>:null}
        {literal?<BodyText>{literal}</BodyText>:null}
        <UnverifiedTag entry={entry} subject={exactCliff?undefined:t(unverifiedFieldLabel(entry))}/>
        {publicReview&&!onDraftChange&&canShowValue?<Button size="small" disabled={busy||!online} aria-label={t('Confirm {field}',{field:t(unverifiedFieldLabel(entry))})} onClick={()=>void confirm(entry)}>
          {t('Confirm {field}',{field:t(unverifiedFieldLabel(entry))})}
        </Button>:null}
      </Space>;})}
    {!onDraftChange&&!publicReview?<Button size="small" disabled={busy||!online} title={online?undefined:t('Confirming needs a connection')} onClick={()=>void confirm()}>{t('Confirm shown values')}</Button>:null}</Space>
  </div>:null}
  {shown?.walk&&(section==='access'||section==='approach'||section==='details')?<ApproachWalkSummary walk={shown.walk}/>:null}
  <ClimbingInformation kind={current.kind} characteristics={(shown?.characteristics??current.characteristics).filter(value=>!omitCharacteristics.includes(value.key))}
   {...(shown?{computed:shown.computed}:{})} {...(current.verification?{verification:current.verification}:{})} information={current.information} section={section} approachElsewhere={approachElsewhere} sources={current.sources}
   characteristicAction={(online||onDraftChange)&&section!=='sources'?key=>key==='ROCK_TYPE'||AdditionalCharacteristicKeySchema.safeParse(key).success?<Button size="small" disabled={busy} onClick={()=>void begin({field:'CHARACTERISTIC',key:key as Exclude<typeof key,'APPROACH_DISTANCE'>})}>{t('Edit')}</Button>:null:undefined}
   informationAction={(online||onDraftChange)&&section!=='sources'?key=><Button size="small" disabled={busy} onClick={()=>void begin({field:'INFORMATION',key})}>{t('Edit')}</Button>:undefined}/>
  {/* The shared Details shows the ascent history as one line; the editor lists its entries so each can be edited. */}
  {section==='details'&&current.information?.history?.length?<ClimbingInformation kind={current.kind} information={current.information} section="history"
   {...(current.verification?{verification:current.verification}:{})}
   informationAction={online||onDraftChange?key=><Button size="small" disabled={busy} onClick={()=>void begin({field:'INFORMATION',key})}>{t('Edit')}</Button>:undefined}/>:null}
  {!target&&error?<Alert tone="error" title={tm(error)} />:null}
  <ConfirmationDialog title={t(label)} open={Boolean(target)} onDismiss={()=>{if(!busy)setTarget(undefined);}} unmountOnClose confirm={{ onPress: ()=>void save(), busy: busy }}>
   <Form controller={form} layout="vertical">
    {fields.map((row,index)=><section key={String(row.id??index)} style={{borderBottom:'1px solid var(--rd-border)',marginBottom:16}}>
     {isInfo?<Field name={['entries',index,'id']} hidden><Input /></Field>:null}
     {choices[key]?<Field name={['entries',index,isInfo?(key==='equipment'?'component':'kind'):key==='START_POSITION'?'position':key==='FINISH_RULE'?'kind':'types']} label={t('Type')} rules={isInfo&&['accessRules','history','classifications','gradeReadings'].includes(key)?[{required:true}]:[]}>
      <ComboBox clearable {...(!isInfo&&!['START_POSITION','FINISH_RULE'].includes(key)?{multiple:true}:{})} options={options(choices[key]!)} /></Field>:null}
     <Field name={['entries',index,'text']} label={t(key==='ROCK_TYPE'?'Rock type':'Description')} rules={[{required:key!=='ROCK_TYPE',whitespace:true,max:maxTextLength}]}><TextArea rows={3} maxLength={maxTextLength} /></Field>
     {key==='ROCK_TYPE'?<Field name={['entries',index,'rockTypeIds']} label={t('Rock types')}><ComboBox multiple selectionLimit={8} options={ROCK_TYPE_LEAVES.map(leaf=>({value:leaf.id,label:dateLocale.startsWith('pt')?leaf.portuguese:leaf.name}))} /></Field>:null}
     {['START_POSITION','FINISH_RULE'].includes(key)?<Field name={['entries',index,'relatedClimbId']} label={t('Related problem')}><ComboBox clearable options={related} /></Field>:null}
     {['history','equipment'].includes(key)&&belays.length?<Field name={['entries',index,'belayId']} label={t('Belay')}><ComboBox clearable options={belays} /></Field>:null}
     {key==='DRYING_TIME'?<><Field name={['entries',index,'minimumHours']} label={t('Minimum hours')}><InputNumber min={0} max={8760} /></Field><Field name={['entries',index,'maximumHours']} label={t('Maximum hours')}><InputNumber min={0} max={8760} /></Field>{text(index,'conditions','Conditions')}</>:null}
     {key==='WET_SENSITIVE'?<Field name={['entries',index,'sensitive']} label={t('Sensitive when wet')}><ComboBox clearable options={[{value:true,label:t('Yes')},{value:false,label:t('No')}]} /></Field>:null}
     {key==='WIND_EXPOSURE'?text(index,'direction','Wind direction'):null}
     {key==='START_POSITION'?text(index,'holds','Starting holds'):null}
     {key==='SEASONAL_SUITABILITY'?<Field name={['entries',index,'months']} label={t('Months')}><ComboBox multiple options={Array.from({length:12},(_,i)=>({value:i+1,label:new Intl.DateTimeFormat(dateLocale,{month:'long'}).format(new Date(2000,i,1))}))} /></Field>:null}
     {key==='accessRules'?<>
      <Field name={['entries',index,'mandatory']} label={t('Mandatory')}><ComboBox clearable options={[{value:true,label:t('Yes')},{value:false,label:t('No')}]} /></Field>
      {text(index,'reason','Reason')}{text(index,'validFrom','Valid from (YYYY-MM-DD)')}{text(index,'validUntil','Valid until (YYYY-MM-DD)')}
      <Field name={['entries',index,'recurrence','start']} label={t('Annual start (MM-DD)')}><Input placeholder="01-01" /></Field>
      <Field name={['entries',index,'recurrence','end']} label={t('Annual end (MM-DD)')}><Input placeholder="07-14" /></Field>
      <Field name={['entries',index,'capacity','maximum']} label={t('Maximum people or vehicles')}><InputNumber min={0} max={100000} /></Field>
      <Field name={['entries',index,'capacity','unit']} label={t('Limit applies to')}><ComboBox clearable options={options(['CLIMBERS_PER_SECTOR','CLIMBERS_PER_PLACE','PEOPLE_PER_GROUP','VEHICLES'])} /></Field>
     </>:null}
     {key==='history'?<>{text(index,'dateText','Date or period')}<Field name={['entries',index,'people']} label={t('People')}><ComboBox multiple allowCustomValues /></Field>
       {text(index,'from','From (YYYY-MM-DD)')}{text(index,'until','Until (YYYY-MM-DD)')}{text(index,'material','Material')}</>:null}
     {key==='equipment'?<><Field name={['entries',index,'condition']} label={t('Condition')}><ComboBox clearable options={options(['GOOD','WORN','CORRODED','MISSING','UNSAFE','UNKNOWN'])} /></Field>{text(index,'material','Material')}</>:null}
     {key==='descents'?<Field name={['entries',index,'lengthMetres']} label={t('Length (metres)')}><InputNumber min={0.01} max={100000} /></Field>:null}
     <Field name={['entries',index,'observedAt']} label={t('Observed at')}>
      <ObservationTime />
     </Field>
     <Button destructive variant="text" onClick={()=>remove(index)}>{t('Remove')}</Button>
    </section>)}
    <Button disabled={key==='ROCK_TYPE'&&fields.length>0} onClick={()=>add(isInfo?{id:crypto.randomUUID(),text:''}:{text:''})}>{t('Add observation')}</Button>
   </Form>
   {error?<Alert tone="error" title={tm(error)} />:null}
  </ConfirmationDialog>
 </>;
}

function ObservationTime({value,onChange,id}:{
  value?:string; onChange?:(value:string|undefined)=>void; id?:string;
}) {
  const instant = value ? new Date(value) : undefined;
  const local = instant && Number.isFinite(instant.getTime())
    ? new Date(instant.getTime()-instant.getTimezoneOffset()*60000).toISOString().slice(0,16) : '';
  return <Input id={id} type="datetime-local" value={local}
    onChange={event=>onChange?.(event.target.value ? new Date(event.target.value).toISOString() : undefined)} />;
}
