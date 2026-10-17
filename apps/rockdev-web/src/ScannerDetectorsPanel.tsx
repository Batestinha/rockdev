import {useEffect,useState} from 'react';
import {Alert,Button,Checkbox,Input,Space,Tag,Typography} from 'antd';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {ScannerDetectorStatusV1Schema,ScannerBenchmarkManifestV1Schema,type ScannerBenchmarkManifestV1,
  type ScannerDetectorIdSchema} from '@topomare/rockdev-contracts';
import type {z} from 'zod';
import {useLanguage} from './language.js';
export const detectorLabels:Record<z.infer<typeof ScannerDetectorIdSchema>,string>={STEEP_FACES:'Steep faces',HEIGHT_DISCONTINUITIES:'Height discontinuities',
  ISOLATED_RELIEF:'Isolated relief features',COMPLEX_CLUSTERS:'Complex rock clusters',ROCKFALL_RECEIVING:'Rockfall receiving areas',WEATHERED_BEDROCK:'Weathered bedrock landscapes'};
async function request(path:string,body?:unknown){const r=await apiRequest(`/v1/rockdev/${path}`,body===undefined?{cache:'no-store'}:
  {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const value=await r.json();if(!r.ok)throw Error(value.error??`Request failed (${r.status})`);return value;}
export function ScannerDetectorsPanel({online,canAdmin}:{online:boolean;canAdmin:boolean}){
  const {t}=useLanguage();
  const [status,setStatus]=useState<ReturnType<typeof ScannerDetectorStatusV1Schema.parse>>(),[error,setError]=useState<string>(),[busy,setBusy]=useState(false);
  const [reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false),[manifest,setManifest]=useState<ScannerBenchmarkManifestV1>();
  const refresh=async()=>setStatus(ScannerDetectorStatusV1Schema.parse(await request('scanner-detectors')));
  useEffect(()=>{if(online)void refresh().catch(e=>setError(e.message));},[online]);
  const run=async(fn:()=>Promise<void>)=>{setBusy(true);setError(undefined);try{await fn();await refresh();}catch(e){setError(e instanceof Error?e.message:'Could not update detector');}finally{setBusy(false);}};
  return <details><summary>{t('Climbing-feature detectors')}</summary><Space direction="vertical" style={{width:'100%'}}>
    <Typography.Paragraph>{t('Direct geometry and environment prospects are evaluated separately. Each detector needs independent field qualification before it can publish results.')}</Typography.Paragraph>
    {error?<Alert type="error" message={error}/>:null}
    {status?.detectors.map(d=><div key={d.id}><Space wrap><strong>{t(detectorLabels[d.id])}</strong><Tag color={d.enabled?'green':'default'}>{t(d.enabled?'Enabled':'Disabled')}</Tag>
      <Tag>{t(d.qualification?.passed?'Field qualification passed':'Field qualification required')}</Tag>
      {canAdmin&&(d.enabled||d.qualification?.passed)?<Button size="small" disabled={!online||busy||!confirmed||!reason.trim()} onClick={()=>void run(async()=>{
        await request('scanner-detectors/activation',{detector:d.id,enabled:!d.enabled,qualificationSha256:d.qualificationSha256,reason:reason.trim()});setConfirmed(false);setReason('');
      })}>{t(d.enabled?'Disable':'Enable qualified detector')}</Button>:null}</Space>
      {d.qualification?<Typography.Paragraph type="secondary">{t('Precision')} {(100*d.qualification.precision).toFixed(1)}% · {t('Recall')} {(100*d.qualification.recall).toFixed(1)}% · {d.qualification.positiveExamples} {t('field positives')} · {d.qualification.negativeExamples} {t('reviewed negatives')}
        {!d.qualification.passed?` · ${d.qualification.reasons.map(v=>v.toLowerCase().replaceAll('_',' ')).join(' · ')}`:''}</Typography.Paragraph>:null}
    </div>)}
    {canAdmin?<><Input.TextArea aria-label={t('Detector activation reason')} value={reason} maxLength={2000} onChange={e=>{setReason(e.target.value);setConfirmed(false);}} placeholder={t('Reason for changing the active detector set')}/>
      <Checkbox checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}>{t('I reviewed the field qualification and the detector change')}</Checkbox>
      <details><summary>{t('Retain a field benchmark')}</summary><Typography.Paragraph>{t('Import reviewed survey annotations. Known locations without surveyed boundaries remain prospecting evidence and cannot qualify a detector.')}</Typography.Paragraph>
        <input type="file" accept="application/json,.json" aria-label={t('Field benchmark file')} disabled={busy} onChange={e=>{const f=e.target.files?.[0];if(!f)return;setManifest(undefined);setError(undefined);
          if(f.size>2*1024**2){setError(t('Choose a benchmark smaller than 2 MB'));return;}
          void f.text().then(v=>setManifest(ScannerBenchmarkManifestV1Schema.parse(JSON.parse(v)))).catch(e=>setError(e.message));}}/>
        {manifest?<><p>{manifest.name} · {manifest.cases.length} {t('survey cases')} · {manifest.cases.filter(v=>v.fullyReviewedCoverage).length} {t('fully reviewed')}</p>
          <Button disabled={!online||busy} onClick={()=>void run(async()=>{await request('scanner-benchmarks',manifest);setManifest(undefined);})}>{t('Retain reviewed benchmark')}</Button></>:null}
      </details></>:null}
  </Space></details>;
}
