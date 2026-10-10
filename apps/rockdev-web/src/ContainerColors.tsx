import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Input,Space,Typography} from 'antd';
import {ContainerBoundaryColorSchema,ContainerBoundaryColorsSchema,DEFAULT_CONTAINER_BOUNDARY_COLORS,
  type RockdevMapAppearanceV1,type RockdevMapAppearanceUpdateV1} from '@topomare/rockdev-contracts';
import {useLanguage} from './language.js';

const fields=[['REGION','Region'],['AREA','Area'],['SECTOR','Sector']] as const;
export function ContainerColors({policy,online,loading,error,onReload,onSave}:{
  policy:RockdevMapAppearanceV1|undefined;online:boolean;loading:boolean;error:string|undefined;
  onReload:()=>Promise<void>;onSave:(input:RockdevMapAppearanceUpdateV1)=>Promise<RockdevMapAppearanceV1>;
}){
  const {t,tm}=useLanguage();
  const [draft,setDraft]=useState({...DEFAULT_CONTAINER_BOUNDARY_COLORS}),[revision,setRevision]=useState<number>();
  const [dirty,setDirty]=useState(false),[busy,setBusy]=useState(false),[saved,setSaved]=useState(false),[saveError,setSaveError]=useState<string>();
  const attempt=useRef<string|undefined>(undefined);
  useEffect(()=>{if(policy&&!dirty&&!busy){setDraft(policy.containerColors);setRevision(policy.revision);}},[policy,dirty,busy]);
  const parsed=ContainerBoundaryColorsSchema.safeParse(draft),stale=dirty&&policy?.revision!==revision;
  const change=(key:keyof typeof draft,value:string)=>{
    setDraft(current=>({...current,[key]:value}));setDirty(true);setSaved(false);setSaveError(undefined);attempt.current=undefined;
  };
  return <section className="container-colors" aria-label={t('Container overlay colors')}>
    <Typography.Text strong>{t('Container overlay colors')}</Typography.Text>
    <p>{t('Shared by everyone across 2D and 3D maps. Changes affect outlines, fills and highlights, not object badges or OSM paths.')}</p>
    {!policy&&loading?<Typography.Text role="status">{t('Loading container colors…')}</Typography.Text>:null}
    {fields.map(([kind,label])=><div className="container-color-row" key={kind}>
      <span>{t(label)}</span>
      <input type="color" aria-label={t('{kind} overlay color',{kind:t(label)})} disabled={!online||!policy||busy}
        value={ContainerBoundaryColorSchema.safeParse(draft[kind]).success?draft[kind]:policy?.containerColors[kind]??DEFAULT_CONTAINER_BOUNDARY_COLORS[kind]}
        onChange={event=>change(kind,event.target.value.toUpperCase())}/>
      <Input aria-label={t('{kind} overlay hex color',{kind:t(label)})} value={draft[kind]} maxLength={7} disabled={!online||!policy||busy}
        status={ContainerBoundaryColorSchema.safeParse(draft[kind]).success?'':'error'} onChange={event=>change(kind,event.target.value)}/>
    </div>)}
    {!online?<Typography.Text type="secondary">{t('Last loaded colors. Connect to change shared settings.')}</Typography.Text>:null}
    {dirty&&!parsed.success?<Alert type="error" message={t('Enter a six-digit hex color for each container level.')}/>:null}
    {dirty&&parsed.success&&new Set(Object.values(parsed.data)).size<3?<Alert type="warning" message={t('Some container levels share a color and may be harder to distinguish.')}/>:null}
    {stale?<Alert type="warning" message={t('Container colors changed elsewhere. Reload colors before saving.')}/>:null}
    <Space wrap>
      <Button type="primary" disabled={!online||!policy||!revision||!dirty||!parsed.success||stale||busy} loading={busy} onClick={async()=>{
        if(!parsed.success||!revision)return;setBusy(true);setSaveError(undefined);setSaved(false);attempt.current??=crypto.randomUUID();
        try{await onSave({expectedRevision:revision,mutationId:attempt.current,containerColors:parsed.data});setDirty(false);setSaved(true);attempt.current=undefined;}
        catch(error){setSaveError(error instanceof Error?error.message:'Container colors could not save');}
        finally{setBusy(false);}
      }}>{t('Save container colors')}</Button>
      <Button disabled={!online||!policy||busy} onClick={()=>{setDraft({...DEFAULT_CONTAINER_BOUNDARY_COLORS});setDirty(true);setSaved(false);setSaveError(undefined);attempt.current=undefined;}}>{t('Reset defaults')}</Button>
      <Button disabled={!online||busy} onClick={()=>{setDirty(false);setSaved(false);setSaveError(undefined);attempt.current=undefined;void onReload();}}>{t('Reload colors')}</Button>
    </Space>
    {saved?<p role="status">{t('Container colors saved for everyone.')}</p>:null}
    {error||saveError?<Alert type="error" message={tm(saveError??error!)}/>:null}
  </section>;
}
