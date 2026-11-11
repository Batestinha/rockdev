import {useEffect,useState} from 'react';
import {Alert,Button,Checkbox,Input,Space,Tag,Typography} from 'antd';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {ScannerDetectorStatusV1Schema,ScannerBenchmarkManifestV1Schema,type ScannerBenchmarkManifestV1,
  type ScannerDetectorIdSchema} from '@topomare/rockdev-contracts';
import type {z} from 'zod';
import {useLanguage} from './language.js';
type DetectorId=z.infer<typeof ScannerDetectorIdSchema>;
export const detectorLabels:Record<DetectorId,string>={CLIFF_FACES:'Cliff faces',STEEP_FACES:'Steep faces',HEIGHT_DISCONTINUITIES:'Height discontinuities',
  ISOLATED_RELIEF:'Isolated relief features',COMPLEX_CLUSTERS:'Complex rock clusters',ROCKFALL_RECEIVING:'Rockfall receiving areas',WEATHERED_BEDROCK:'Weathered bedrock landscapes'};
const descriptions:Record<DetectorId,string>={
  CLIFF_FACES:'Supported cliff faces at least 8 m high and 6 m wide; climbing suitability remains unverified.',
  STEEP_FACES:'Supported steep rock surfaces.',HEIGHT_DISCONTINUITIES:'Sharp elevation changes and crest-to-toe relief.',
  ISOLATED_RELIEF:'Protruding blocks, tors and isolated rock masses.',COMPLEX_CLUSTERS:'Dense rock assemblages; individual blocks may remain unresolved.',
  ROCKFALL_RECEIVING:'Connected receiving terrain below potential rockfall sources.',WEATHERED_BEDROCK:'Rounded residual relief and possible weathered bedrock landscapes.',
};
export const detectorGroups:readonly {label:string;ids:readonly DetectorId[]}[]=[
  {label:'Direct feature detection',ids:['CLIFF_FACES','STEEP_FACES','HEIGHT_DISCONTINUITIES','ISOLATED_RELIEF','COMPLEX_CLUSTERS']},
  {label:'Boulder-forming environments',ids:['ROCKFALL_RECEIVING','WEATHERED_BEDROCK']},
];
async function request(path:string,body?:unknown){const r=await apiRequest(`/v1/rockdev/${path}`,body===undefined?{cache:'no-store'}:
  {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const value=await r.json();if(!r.ok)throw Error(value.error??`Request failed (${r.status})`);return value;}
export function ScannerDetectorsPanel({online,canAdmin}:{online:boolean;canAdmin:boolean}){
  const {t,tm}=useLanguage();
  const [status,setStatus]=useState<ReturnType<typeof ScannerDetectorStatusV1Schema.parse>>(),[error,setError]=useState<string>(),[busy,setBusy]=useState(false);
  const [reason,setReason]=useState(''),[confirmed,setConfirmed]=useState(false),[manifest,setManifest]=useState<ScannerBenchmarkManifestV1>();
  const refresh=async()=>setStatus(ScannerDetectorStatusV1Schema.parse(await request('scanner-detectors')));
  useEffect(()=>{let active=true;setStatus(undefined);setError(undefined);
    if(online)void request('scanner-detectors').then(value=>{if(active)setStatus(ScannerDetectorStatusV1Schema.parse(value));}).catch(e=>{if(active)setError(e.message);});
    return()=>{active=false;};},[online]);
  const run=async(fn:()=>Promise<void>)=>{setBusy(true);setError(undefined);try{await fn();await refresh();}catch(e){setError(e instanceof Error?e.message:'Could not update detector');}finally{setBusy(false);}};
  const enabled=status?.detectors.filter(d=>d.enabled).length;
  return <section aria-label={t('Detector readiness')} className="scanner-detectors-panel"><Space direction="vertical" style={{width:'100%'}}>
    <Space wrap><Typography.Title level={5}>{t('LiDAR detectors')}</Typography.Title><Button size="small" disabled={!online||busy} onClick={()=>void run(async()=>{})}>{t('Refresh')}</Button></Space>
    <Typography.Paragraph>{t('Four direct detectors find observable geometry. Two environment detectors add scouting prospects where individual features are unresolved. The paths are independent and can overlap.')}</Typography.Paragraph>
    <Typography.Paragraph>{t('These detectors are the LiDAR pipeline. espeleoPT and OpenStreetMap are separate imported pipelines. An imported record names its source and shows that source\'s attribution. It is a lead, not measured geometry.')}</Typography.Paragraph>
    {error?<Alert type="warning" message={t('Detector readiness unavailable')} description={tm(error)} action={<Button disabled={!online||busy} onClick={()=>void run(async()=>{})}>{t('Retry')}</Button>}/>:null}
    {!online?<Alert type="info" message={t('Connect to check which detectors are enabled.')}/>:!status&&!error?<Typography.Text role="status">{t('Checking detector readiness…')}</Typography.Text>:null}
    {status?<Alert type={enabled?'success':'info'} message={enabled?t('{count} of 6 detectors enabled',{count:enabled}):t('No new detector is enabled')}
      description={t('Each detector needs its own independent field qualification. Earlier scanner results remain available and do not establish readiness for these detectors.')}/>:null}
    <details><summary>{t('Detection paths and evaluation')}</summary>
    {detectorGroups.map(group=><section key={group.label} aria-label={t(group.label)}>
      <Typography.Text strong>{t(group.label)}</Typography.Text>
      {group.ids.map(id=>{const d=status?.detectors.find(item=>item.id===id);return <div key={id} className="scanner-detector-row">
        <Space wrap><strong>{t(detectorLabels[id])}</strong>{d?<><Tag color={d.enabled?'green':'default'}>{t(d.enabled?'Enabled':'Disabled')}</Tag>
          <Tag>{t(d.qualification?.passed?'Field qualification passed':'Field qualification required')}</Tag></>:null}</Space>
        <Typography.Paragraph type="secondary">{t(descriptions[id])}</Typography.Paragraph>
        {d?.qualification?<Typography.Paragraph type="secondary">{t('Precision')} {(100*d.qualification.precision).toFixed(1)}% · {t('Recall')} {(100*d.qualification.recall).toFixed(1)}% · {d.qualification.positiveExamples} {t('field positives')} · {d.qualification.negativeExamples} {t('reviewed negatives')}
          {!d.qualification.passed?` · ${d.qualification.reasons.map(v=>v.toLowerCase().replaceAll('_',' ')).join(' · ')}`:''}</Typography.Paragraph>:null}
      </div>;})}
    </section>)}
    <Typography.Text strong>{t('Shared candidate evaluation')}</Typography.Text>
    <Typography.Paragraph>{t('Height, face geometry, landings, concentration, observation confidence and access are evaluated together. Unresolved measurements stay unknown; a missing face or landing is not a universal rejection.')}</Typography.Paragraph>
    <Typography.Paragraph>{t('RockDB boulder and sector records can guide scouting. A sector position does not locate its individual boulders or define a surveyed field boundary.')}</Typography.Paragraph>
    </details>
    {canAdmin?<details><summary>{t('Field qualification and activation')}</summary><Space direction="vertical" style={{width:'100%'}}>
      <Typography.Paragraph>{t('Use independent field surveys and retained shadow evaluations. Each detector needs at least 100 field positives, 50 reviewed negatives and 5 separated geographic groups. Precision must reach 90% and recall 80% in both validation and test partitions.')}</Typography.Paragraph>
      <Typography.Paragraph>{t('Ordinary place feedback and source coordinates are useful scouting evidence. They do not replace surveyed boundaries or qualify a detector.')}</Typography.Paragraph>
      {status?.detectors.some(d=>d.enabled||d.qualification?.passed)?<>
        <Input.TextArea aria-label={t('Detector activation reason')} disabled={!online||busy} value={reason} maxLength={2000} onChange={e=>{setReason(e.target.value);setConfirmed(false);}} placeholder={t('Reason for changing the active detector set')}/>
        <Checkbox checked={confirmed} disabled={!online||busy} onChange={e=>setConfirmed(e.target.checked)}>{t('I reviewed the field qualification and the detector change')}</Checkbox>
        {status.detectors.filter(d=>d.enabled||d.qualification?.passed).map(d=><Button key={d.id} disabled={!online||busy||!confirmed||!reason.trim()} onClick={()=>void run(async()=>{
          await request('scanner-detectors/activation',{detector:d.id,enabled:!d.enabled,qualificationSha256:d.qualificationSha256,reason:reason.trim()});setConfirmed(false);setReason('');
        })}>{t(d.enabled?'Disable {detector}':'Enable {detector}',{detector:t(detectorLabels[d.id])})}</Button>)}
      </>:null}
      <details><summary>{t('Retain a field benchmark')}</summary><Typography.Paragraph>{t('Import reviewed survey annotations. Known locations without surveyed boundaries remain prospecting evidence and cannot qualify a detector.')}</Typography.Paragraph>
        <input type="file" accept="application/json,.json" aria-label={t('Field benchmark file')} disabled={!online||busy} onChange={e=>{const f=e.target.files?.[0];if(!f)return;setManifest(undefined);setError(undefined);
          if(f.size>2*1024**2){setError(t('Choose a benchmark smaller than 2 MB'));return;}
          void f.text().then(v=>setManifest(ScannerBenchmarkManifestV1Schema.parse(JSON.parse(v)))).catch(e=>setError(e.message));}}/>
        {manifest?<><p>{manifest.name} · {manifest.cases.length} {t('survey cases')} · {manifest.cases.filter(v=>v.fullyReviewedCoverage).length} {t('fully reviewed')}</p>
          <Button disabled={!online||busy} onClick={()=>void run(async()=>{await request('scanner-benchmarks',manifest);setManifest(undefined);})}>{t('Retain reviewed benchmark')}</Button></>:null}
      </details>
    </Space></details>:null}
  </Space></section>;
}
