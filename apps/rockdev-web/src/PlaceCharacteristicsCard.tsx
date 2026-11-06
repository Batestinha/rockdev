import type {CharacteristicMutationValue,CharacteristicReadValue} from '@topomare/rockdev-contracts';
import type {RockdevPlaceV5} from './current-places.js';
import {Alert,Button,Card,Form,Input,InputNumber,Modal,Select,Typography} from 'antd';
import {Pencil} from 'lucide-react';
import {useEffect,useRef,useState} from 'react';
import {commitField,focusField,readField,releaseField} from './collaboration-api.js';
import {useLanguage} from './language.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import {CharacteristicTags} from '@topomare/rockexplorer';

interface TideFields {enabled:boolean;heightMetres?:number;referenceStation?:string}

function directMutation(value:CharacteristicReadValue):CharacteristicMutationValue|undefined{
  if(value.resolution!=="DIRECT")return undefined;
  return {key:value.key,valueSchemaVersion:value.valueSchemaVersion,value:value.value} as CharacteristicMutationValue;
}

export function PlaceCharacteristicsCard({place,online,onChanged}:{place:RockdevPlaceV5;online:boolean;onChanged:()=>void}){
  const {t,tm}=useLanguage(),offline=useRockdevOffline();
  const [characteristics,setCharacteristics]=useState<CharacteristicReadValue[]>(place.characteristics);
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[queued,setQueued]=useState(false);
  const [error,setError]=useState<string>(),[notice,setNotice]=useState<string>();
  const base=useRef<{revision:number;value:unknown}|undefined>(undefined),[form]=Form.useForm<TideFields>();
  const workspace=offline.snapshot?.workspace;
  const offlineRevision=(workspace?.schemaVersion===11||workspace?.schemaVersion===12||workspace?.schemaVersion===13)?workspace.fieldRevisions.find(field=>
    field.recordKind==="PLACE"&&field.recordId===place.placeId&&field.fieldKey==="CHARACTERISTIC_TIDE_DEPENDENT")?.revision:undefined;
  const canEdit=(["AREA","SECTOR","BOULDER"] as string[]).includes(place.kind)&&
    (online?place.management.renameMode!=="NONE":Boolean(offline.unlocked&&offlineRevision));
  const tide=characteristics.find(value=>value.key==="TIDE_DEPENDENT");
  useEffect(()=>{setCharacteristics(place.characteristics);setQueued(false);},[place.characteristics]);

  const begin=async()=>{
    try{
      const saved=online?await readField({recordKind:"PLACE",recordId:place.placeId,fieldKey:"CHARACTERISTIC_TIDE_DEPENDENT"}):undefined;
      base.current=saved?{revision:saved.fieldRevision,value:saved.value}:undefined;
      const source=saved?saved.value as {value?:{maximumUsableHeightMetres?:number;referenceStation?:string}}|null:
        tide?.key==="TIDE_DEPENDENT"?tide:null;
      form.resetFields();form.setFieldsValue({enabled:Boolean(source),
        ...(source?.value?.maximumUsableHeightMetres!==undefined?{heightMetres:source.value.maximumUsableHeightMetres}:{}),
        ...(source?.value?.referenceStation!==undefined?{referenceStation:source.value.referenceStation}:{})});
      setOpen(true);setError(undefined);setNotice(undefined);
    }catch(caught){setError(caught instanceof Error?caught.message:"Could not load the current tide value");}
  };
  const save=async()=>{
    const values=await form.validateFields();
    const desired:CharacteristicMutationValue|undefined=values.enabled?{key:"TIDE_DEPENDENT",valueSchemaVersion:1,value:{
      ...(values.heightMetres?{maximumUsableHeightMetres:values.heightMetres,referenceStation:values.referenceStation?.trim(),datum:"CHART_DATUM" as const}:{})}}:undefined;
    const current=online?base.current?.value??null:tide?directMutation(tide):undefined;
    if(JSON.stringify(current)===JSON.stringify(desired)){setOpen(false);return;}
    const observedAt=new Date().toISOString();setBusy(true);setError(undefined);
    try{
      if(online){
        const target={recordKind:"PLACE" as const,recordId:place.placeId,fieldKey:"CHARACTERISTIC_TIDE_DEPENDENT"};
        if(!base.current)throw new Error("Reload the current tide value before saving");
        const lease=await focusField(target);
        try{await commitField(target,{mutationId:crypto.randomUUID(),leaseId:lease.leaseId,
          expectedFieldRevision:base.current.revision,value:desired??null});}finally{await releaseField(target,lease.leaseId);}
      }else{
        if((workspace?.schemaVersion!==11&&workspace?.schemaVersion!==12&&workspace?.schemaVersion!==13)||!offlineRevision)
          throw new Error("Refresh and unlock the saved workspace");
        await offline.queueFieldOperation({recordKind:"PLACE",recordId:place.placeId,fieldKey:"CHARACTERISTIC_TIDE_DEPENDENT",
          mutationId:crypto.randomUUID(),expectedFieldRevision:offlineRevision,value:desired??null,observedAt});
        setQueued(true);setNotice("Characteristic draft queued for grant and revision checks");
      }
      setCharacteristics(current=>[
        ...current.filter(value=>value.key!=="TIDE_DEPENDENT"),
        ...(desired?[{...desired,resolution:"DIRECT" as const,sourceSubject:{kind:"PLACE" as const,subjectId:place.placeId},observedAt}]:[])
      ]);
      setOpen(false);onChanged();
    }catch(caught){const conflict=caught as Error&{code?:string;current?:{value?:unknown}};
      setError(conflict.code==="field_stale"?`Tide value changed. Current: ${JSON.stringify(conflict.current?.value)}. Your draft: ${JSON.stringify(desired??null)}.`:
        caught instanceof Error?caught.message:"Could not save the characteristic");
    }finally{setBusy(false);}
  };
  return <>
    <Card size="small" title={t("Characteristics")} extra={canEdit&&!queued?<Button size="small" icon={<Pencil size={14}/>} onClick={()=>void begin()}>{t("Edit")}</Button>:null}>
      <CharacteristicTags values={characteristics}/>
      <Typography.Paragraph type="secondary">{t("Absence means not recorded. Place characteristics do not automatically apply to descendants.")}</Typography.Paragraph>
    </Card>
    {notice?<Alert type="success" showIcon message={tm(notice)}/>:null}
    {error?<Alert type="error" showIcon message={t("Characteristic changes were not saved")} description={tm(error)}/>:null}
    <Modal title={t("Tide characteristic")} open={open} confirmLoading={busy} onOk={()=>void save()} onCancel={()=>setOpen(false)} destroyOnHidden>
      <Form<TideFields> form={form} layout="vertical"><Form.Item name="enabled" label={t("Recorded value")}><Select options={[{value:true,label:t("Tide dependent")},{value:false,label:t("Not recorded")}]}/></Form.Item>
        <Form.Item noStyle shouldUpdate>{({getFieldValue})=>getFieldValue("enabled")?<>
          <Form.Item name="heightMetres" label={t("Maximum usable tide height (metres)")} rules={[{type:"number",min:0.01,max:20}]}><InputNumber min={0.01} max={20} step={0.1}/></Form.Item>
          <Form.Item noStyle shouldUpdate>{({getFieldValue:read})=>read("heightMetres")?<Form.Item name="referenceStation" label={t("Reference station")} rules={[{required:true,whitespace:true,max:240}]}><Input suffix={t("chart datum")} placeholder={t("Cascais")}/></Form.Item>:null}</Form.Item>
        </>:null}</Form.Item>
      </Form>
    </Modal>
  </>;
}
