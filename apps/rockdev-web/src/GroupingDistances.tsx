import {useLanguage} from './language.js';
import {memo,useEffect,useRef,useState} from 'react';
import {Alert,Button,InputNumber,Typography} from 'antd';
import {RockdevGroupingDistancesV1Schema,RockdevGroupingPolicyV1Schema,type RockdevGroupingDistancesV1,
  type RockdevGroupingPolicyV1,type RockdevGroupingPolicyPreviewV1} from '@topomare/rockdev-contracts';
import {applyGroupingPolicy,loadGroupingPolicy,previewGroupingPolicy} from './place-api.js';

const cacheKey='rockdev.geographic-grouping-policy.v1';
const fields=[{key:'sectorMetres',label:'Sector',maximum:10_000},{key:'areaMetres',label:'Area',maximum:100_000},
  {key:'regionMetres',label:'Region',maximum:500_000}] as const;
function cachedPolicy(){try{return RockdevGroupingPolicyV1Schema.parse(JSON.parse(localStorage.getItem(cacheKey)??'null'));}catch{return undefined;}}
function retainPolicy(policy:RockdevGroupingPolicyV1){try{localStorage.setItem(cacheKey,JSON.stringify(policy));}catch{/* The connected control still works without a cache. */}}

export const GroupingDistances=memo(function GroupingDistances({canEdit,online,onApplied}:{canEdit:boolean;online:boolean;onApplied:()=>void}){
  const {t,tm}=useLanguage();
  const [policy,setPolicy]=useState< RockdevGroupingPolicyV1|undefined>(cachedPolicy);
  const [values,setValues]=useState<Partial<Record<keyof RockdevGroupingDistancesV1,number|null>>>(policy?.distances??{});
  const [preview,setPreview]=useState<RockdevGroupingPolicyPreviewV1>();
  const attempt=useRef<string|undefined>(undefined);
  const [busy,setBusy]=useState(false),[error,setError]=useState<string>(),[saved,setSaved]=useState(false),[reload,setReload]=useState(0);
  useEffect(()=>{
    if(!online)return;
    const abort=new AbortController();setBusy(true);setError(undefined);setPreview(undefined);attempt.current=undefined;
    void loadGroupingPolicy(abort.signal).then(result=>{if(!abort.signal.aborted){setPolicy(result);setValues(result.distances);retainPolicy(result);}})
      .catch(error=>{if(!abort.signal.aborted)setError(error instanceof Error?error.message:'Grouping distances could not load');})
      .finally(()=>{if(!abort.signal.aborted)setBusy(false);});
    return()=>abort.abort();
  },[online,reload]);
  const valid=RockdevGroupingDistancesV1Schema.safeParse(values);
  const editable=canEdit&&online;
  return <section className="grouping-distances" aria-label={t("Geographic container distances")}>
    <Typography.Text strong>{t("Geographic grouping distances")}</Typography.Text>
    <p>{t("Nearby Boulders join a Sector. Sector footprints join an Area, and Area footprints join a Region. Chains of neighbours can make a container wider than its distance.")}</p>
    {!online?<Typography.Text type="secondary">{t("Last loaded distances. Connect to preview or apply changes.")}</Typography.Text>:null}
    {policy?fields.map(field=><label className="map-tool-toggle" key={field.key}>
      <span>{field.label}</span>{editable?<InputNumber<number> aria-label={t("{value1} distance in metres", {value1: field.label})} min={1} max={field.maximum} precision={0}
        value={values[field.key]??null} disabled={busy} addonAfter="m" onChange={value=>{
          setValues(current=>({...current,[field.key]:value}));setPreview(undefined);attempt.current=undefined;setSaved(false);setError(undefined);
        }}/>:<span>{t("{value1} m", {value1: policy.distances[field.key].toLocaleString()})}</span>}
    </label>):<Typography.Text type="secondary">{busy ? t("Loading distances…") : t("Grouping distances are unavailable.")}</Typography.Text>}
    {editable&&policy?<>
      <p>{t("Changes apply to automatic containers for everyone. Preview shows how existing memberships will change.")}</p>
      {!valid.success?<Alert type="error" message={valid.error.issues[0]?.message}/>:null}
      <Button size="small" disabled={busy||!valid.success} onClick={async()=>{
        if(!valid.success)return;setBusy(true);setError(undefined);setSaved(false);
        try{const result=await previewGroupingPolicy({expectedRevision:policy.revision,distances:valid.data});
          setPreview(result);attempt.current=crypto.randomUUID();}
        catch(error){setPreview(undefined);attempt.current=undefined;setError(error instanceof Error?error.message:'Grouping preview failed');}
        finally{setBusy(false);}
      }}>{t("Preview grouping changes")}</Button>
      {preview?<div role="region" aria-label={t("Grouping change preview")}>
        <table><thead><tr><th>{t("Container")}</th><th>{t("Create")}</th><th>{t("Retire")}</th><th>{t("Move members")}</th></tr></thead>
          <tbody>{(['SECTOR','AREA','REGION'] as const).map(kind=><tr key={kind}><th>{kind==='SECTOR' ? t("Sector") : kind==='AREA' ? t("Area") : t("Region")}</th>
            <td>{preview.changes[kind].created}</td><td>{preview.changes[kind].retired}</td><td>{preview.changes[kind].movedMembers}</td></tr>)}</tbody></table>
        <Button size="small" type="primary" disabled={busy||!online} onClick={async()=>{
          if(!attempt.current)return;setBusy(true);setError(undefined);
          try{const result=await applyGroupingPolicy({expectedRevision:preview.expectedRevision,distances:preview.distances,
            stateSha256:preview.stateSha256,mutationId:attempt.current});
            setPolicy(result.policy);setValues(result.policy.distances);retainPolicy(result.policy);setPreview(undefined);
            attempt.current=undefined;setSaved(true);onApplied();}
          catch(error){setError(error instanceof Error?error.message:'Grouping update failed');}
          finally{setBusy(false);}
        }}>{t("Apply grouping distances")}</Button>
      </div>:null}
    </>:null}
    {saved?<Typography.Text role="status">{t("Grouping distances saved.")}</Typography.Text>:null}
    {error?<Alert type="error" message={tm(error)} action={online?<Button size="small" disabled={busy} onClick={()=>setReload(value=>value+1)}>{t("Reload distances")}</Button>:undefined}/>:null}
  </section>;
});
