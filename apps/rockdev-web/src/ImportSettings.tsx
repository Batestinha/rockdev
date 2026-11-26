import {useEffect,useState} from 'react';
import {Alert,Button,Form,InputNumber,Select,Spin} from 'antd';
import {z} from 'zod';
import {readImports,jsonBody} from './imports-api.js';
import {useLanguage} from './language.js';

const scope=z.enum(['page','section','website']);
const defaults=z.object({revision:z.number().int().positive(),sourceDefaults:z.object({scope,checkIntervalMinutes:z.number().int()})});
const monitoring=z.object({url:z.string().nullable(),minutes:z.number().nullable(),scope:z.string().nullable(),retired:z.boolean()});
export function ImportSettings({source,active=true,editable=true}:{source?:string;active?:boolean;editable?:boolean}) {
  const {t}=useLanguage(),[minutes,setMinutes]=useState<number|null>(null),[range,setRange]=useState<z.infer<typeof scope>>('page');
  const [revision,setRevision]=useState(0),[isWeb,setIsWeb]=useState(false),[ready,setReady]=useState(false);
  const [working,setWorking]=useState(false),[result,setResult]=useState(''),[reload,setReload]=useState(0);
  useEffect(()=>{
    if(!active)return;
    const controller=new AbortController();setReady(false);
    const load=async()=>{
      if(source) {
        const data=await readImports('/sources/'+source+'/monitoring',monitoring,{signal:controller.signal});
        if(controller.signal.aborted)return;
        setIsWeb(!!data.url&&!data.retired);setMinutes(data.minutes);
      } else {
        const data=await readImports('/settings',defaults,{signal:controller.signal});
        if(controller.signal.aborted)return;
        setRevision(data.revision);setRange(data.sourceDefaults.scope);setMinutes(data.sourceDefaults.checkIntervalMinutes);
      }
      setReady(true);
    };
    void load().catch(()=>{if(!controller.signal.aborted)setResult('Unable to load source information.');});
    return ()=>controller.abort();
  },[source,active,reload]);
  const save=async()=>{
    setWorking(true);setResult('');
    try{
      if(source)await readImports('/sources/'+source+'/monitoring',z.object({}).passthrough(),jsonBody('PUT',{minutes}));
      else await readImports('/source-defaults',z.object({revision:z.number()}),jsonBody('PUT',{expectedRevision:revision,sourceDefaults:{checkIntervalMinutes:minutes,scope:range}}));
      setResult('Settings saved');setReload(n=>n+1);
    }catch{setResult('Could not save settings. Refresh and try again.');}finally{setWorking(false);}
  };
  if(!ready)return result?<Alert type="error" message={t(result)}/>:<Spin/>;
  if(source&&!isWeb)return null;
  return <Form layout="vertical" onFinish={()=>void save()}>
    {!source?<Form.Item label={t('Default import scope')}><Select aria-label={t('Default import scope')} value={range} disabled={!editable} onChange={setRange}
      options={scope.options.map((value,i)=>({value,label:t(['This page','This section','Whole website'][i]!)}))}/></Form.Item>:null}
    <Form.Item label={t('Check interval in minutes')}><InputNumber aria-label={t('Check interval in minutes')} min={5} max={525600}
      value={minutes} disabled={!editable} onChange={setMinutes}/></Form.Item>
    {editable?<Button htmlType="submit" loading={working} disabled={minutes==null&&!source}>{t('Save settings')}</Button>:null}
    {result?<div role="status">{t(result)}</div>:null}
  </Form>;
}
