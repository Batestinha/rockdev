import {useRef,useState} from 'react';
import {Alert,Button,Input,Select,Space,Tag,Typography} from 'antd';
import {discoveryGeoJson,type DiscoverySources,type DiscoveryImportPreview,type DiscoveryAreaType} from '@topomare/rockdev-contracts';
import {discoveryPost} from './detector-review-api.js';
import {builtInSourceLabels} from './discovery-opportunities.js';
import {useLanguage} from './language.js';

export function ImportPreviewMap({features}:Pick<DiscoveryImportPreview,'features'>){
  const {t}=useLanguage();
  const shapes=features.flatMap(feature=>{
    const g=feature.geometry as {type?:string;coordinates?:unknown};
    const rings=g?.type==='Point'?[[g.coordinates as number[]]]:g?.type==='Polygon'?g.coordinates as number[][][]:[];
    return rings.length?[{...feature,rings,point:g.type==='Point'}]:[];
  });
  const points=shapes.flatMap(s=>s.rings.flat()).filter(p=>Number.isFinite(p[0])&&Number.isFinite(p[1]));
  if(!points.length)return null;
  const [west,east,south,north]=points.reduce(([w,e,s,n],p)=>[Math.min(w!,p[0]!),Math.max(e!,p[0]!),Math.min(s!,p[1]!),Math.max(n!,p[1]!)],
    [Infinity,-Infinity,Infinity,-Infinity]) as [number,number,number,number];
  const scale=Math.min(330/Math.max(east-west,.0001),180/Math.max(north-south,.0001));
  const project=(p:number[])=>[180+(p[0]!-(west+east)/2)*scale,100-(p[1]!-(south+north)/2)*scale];
  return <svg className="discovery-import-map" viewBox="0 0 360 200" role="img" aria-label={t('Import location preview')}>
    <rect width="360" height="200" fill="var(--workspace-panel-background, #182c24)"/>
    {shapes.map(shape=>{const [x,y]=project(shape.rings[0]![0]!);return <g key={shape.id}><title>{shape.label}</title>{shape.point?
      <circle cx={x} cy={y} r="4" fill="#80caff"/>:<path d={shape.rings.map(r=>'M'+r.map(p=>project(p).join(',')).join('L')+'Z').join(' ')}
        fill="#80caff55" fillRule="evenodd" stroke="#80caff" strokeWidth="1.5"/>}</g>;})}
    <text x="8" y="16" fill="white" fontSize="11">N ↑</text>
  </svg>;
}
const descriptions:Record<string,string>={
  LIDAR_SCANNER:'Terrain analysis suggests rock features and places to search. Measurements and detector evidence are available for review.',
  OSM_FEATURES:'Mapped rocks, cave entrances and bare-rock areas imported from OpenStreetMap.',
  ESPELEO_PT:'Cave and prospect records imported from espeleoPT. These records provide leads for field review.',
};
export function DiscoverySourcesPanel({value,error,online,canAdmin,canMark,onRefresh,onShow,onScanning,onMark,onChanged}:
  {value:DiscoverySources|undefined;error:string|undefined;online:boolean;canAdmin:boolean;canMark:boolean;onRefresh:()=>void;onShow:(key:string)=>void;
    onScanning:()=>void;onMark:()=>void;onChanged:()=>void}){
  const {t,dateLocale,tm}=useLanguage();
  const [busy,setBusy]=useState(false),[failure,setFailure]=useState<string>(),[editor,setEditor]=useState<{key?:string;revision:number;label:string;attribution:string;referenceUrl:string}>();
  const [upload,setUpload]=useState<string>(),[fileName,setFileName]=useState(''),[document,setDocument]=useState<unknown>();
  const [idField,setIdField]=useState(''),[nameField,setNameField]=useState(''),[areaType,setAreaType]=useState<DiscoveryAreaType>('UNCLASSIFIED');
  const [localPreview,setLocalPreview]=useState<ReturnType<typeof discoveryGeoJson>>();const fileRevision=useRef(0);
  const attempts=useRef(new Map<string,string>());
  const post=async(path:string,body:Record<string,unknown>)=>{
    const {requestId:_unused,...input}=body;
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify({path,input})));
    const key=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
    const requestId=attempts.current.get(key)??crypto.randomUUID();attempts.current.set(key,requestId);
    const result=await discoveryPost(path,{...input,requestId});attempts.current.delete(key);return result;
  };
  const run=async(fn:()=>Promise<void>)=>{setBusy(true);setFailure(undefined);try{await fn();onRefresh();onChanged();}catch(e){setFailure(e instanceof Error?e.message:'Source action failed.');}finally{setBusy(false);}};
  const disabled=!online||busy;
  const mapping={idField,nameField,areaType};
  return <section className="site-detail-stack discovery-sources" aria-label={t('Discovery sources')}>
    <Space wrap><Typography.Title level={4}>{t('Sources')}</Typography.Title><Button disabled={disabled} onClick={onRefresh}>{t('Refresh')}</Button>
      {canAdmin?<Button disabled={disabled} onClick={()=>setEditor({revision:0,label:'',attribution:'',referenceUrl:''})}>{t('Add source')}</Button>:null}</Space>
    <Typography.Paragraph>{t('Each source contributes opportunities. Review the evidence and record what you find in the field.')}</Typography.Paragraph>
    {!online?<Alert type="info" message={t('Connect to update sources. Last received information is shown.')}/>:null}
    {error||failure?<Alert type="warning" message={tm(failure??error??'')}/>:null}
    {!value&&!error?<p role="status">{t('Loading sources…')}</p>:null}
    {canAdmin&&editor?<section className="discovery-source-editor" aria-label={t('Source details')}>
      <label>{t('Source name')}<Input value={editor.label} maxLength={200} onChange={e=>setEditor({...editor,label:e.target.value})}/></label>
      <label>{t('Attribution')}<Input value={editor.attribution} maxLength={200} onChange={e=>setEditor({...editor,attribution:e.target.value})}/></label>
      <label>{t('Reference URL (optional)')}<Input type="url" value={editor.referenceUrl} maxLength={500} onChange={e=>setEditor({...editor,referenceUrl:e.target.value})}/></label>
      <Space><Button disabled={disabled||!editor.label.trim()||!editor.attribution.trim()} onClick={()=>void run(async()=>{
        const result=await post('/v1/rockdev/discovery/sources',{requestId:crypto.randomUUID(),...(editor.key?{key:editor.key}:{}),expectedRevision:editor.revision,
          label:editor.label,attribution:editor.attribution,referenceUrl:editor.referenceUrl||null}) as {key:string};setEditor(undefined);setUpload(result.key);
      })}>{t('Save source')}</Button><Button disabled={busy} onClick={()=>setEditor(undefined)}>{t('Cancel')}</Button></Space>
    </section>:null}
    <article className="discovery-source-card"><Typography.Title level={5}>{t('Marked by people')}</Typography.Title>
      <p>{t('Search areas marked directly on the map, with notes and records of boulders found inside.')}</p>
      <Space><Button onClick={()=>onShow('MANUAL')}>{t('Show opportunities')}</Button><Button disabled={!canMark} onClick={onMark}>{t('Mark search area')}</Button></Space>
    </article>
    {value?.sources.map(source=>{
      const title=builtInSourceLabels[source.key]??source.label,working=source.jobs.some(j=>['QUEUED','RUNNING','ACTIVATING'].includes(j.state));
      return <article className="discovery-source-card" key={source.key} aria-label={title}>
        <Space wrap><Typography.Title level={5}>{t(title)}</Typography.Title><Tag>{t(source.enabled?'Enabled':'Disabled')}</Tag></Space>
        <p>{t(descriptions[source.key]??'A custom dataset imported as opportunities for field review.')}</p>
        {source.attribution?<p>{source.attribution}</p>:null}
        {source.activeSnapshot?<><p>{t('{count} records in the active import',{count:source.activeSnapshot.records})}</p>
          <p>{t('Import activated')}: {new Date(source.activeSnapshot.activatedAt).toLocaleString(dateLocale)}</p>
          {source.activeSnapshot.sourcePublishedAt?<p>{t('Source published')}: {new Date(source.activeSnapshot.sourcePublishedAt).toLocaleString(dateLocale)}</p>:null}</>:
          source.key!=='LIDAR_SCANNER'?<p>{t('No active import yet.')}</p>:null}
        <Space wrap><Button onClick={()=>onShow(source.key)}>{t('Show opportunities')}</Button>
          {source.key==='LIDAR_SCANNER'?<Button onClick={onScanning}>{t('Open LiDAR scanning')}</Button>:canAdmin?<>
            <Button disabled={disabled||working||!source.enabled} onClick={()=>source.custom?(setUpload(source.key),setDocument(undefined),setLocalPreview(undefined),setFileName('')):
              void run(async()=>{await post(`/v1/rockdev/discovery/sources/${source.key}/imports`,{requestId:crypto.randomUUID(),expectedRevision:source.revision});})}>
              {t(source.custom?'Upload update':'Update now')}</Button>
            <Button disabled={disabled||working} onClick={()=>void run(async()=>{await post(`/v1/rockdev/discovery/sources/${source.key}/enabled`,
              {requestId:crypto.randomUUID(),expectedRevision:source.revision,enabled:!source.enabled});})}>{t(source.enabled?'Disable source':'Enable source')}</Button>
            {source.custom?<Button disabled={disabled} onClick={()=>setEditor({key:source.key,revision:source.revision,label:source.label,attribution:source.attribution??'',referenceUrl:source.referenceUrl??''})}>{t('Edit source')}</Button>:null}
          </>:null}</Space>
        {canAdmin&&upload===source.key?<section className="discovery-source-editor" aria-label={t('GeoJSON import')}>
          <p>{t('Upload a complete GeoJSON FeatureCollection with Points or Polygons. Maximum 32 MiB. Every record needs a stable ID.')}</p>
          <input aria-label={t('Opportunity GeoJSON file')} type="file" accept=".json,.geojson,application/geo+json,application/json" disabled={disabled} onChange={e=>{
            const file=e.target.files?.[0],revision=++fileRevision.current;setDocument(undefined);setLocalPreview(undefined);if(!file)return;
            if(file.size>32*1024**2){setFailure('GeoJSON files must be at most 32 MiB.');return;}
            void file.text().then(text=>{if(revision!==fileRevision.current)return;setDocument(JSON.parse(text));setFileName(file.name);setFailure(undefined);})
              .catch(()=>setFailure('Choose a valid GeoJSON file.'));
          }}/>
          <label>{t('ID field (blank uses feature ID)')}<Input value={idField} onChange={e=>{setIdField(e.target.value);setLocalPreview(undefined);}}/></label>
          <label>{t('Name field (optional)')}<Input value={nameField} onChange={e=>{setNameField(e.target.value);setLocalPreview(undefined);}}/></label>
          <label>{t('Area classification')}<Select value={areaType} style={{width:'100%'}} onChange={v=>{setAreaType(v);setLocalPreview(undefined);}}
            options={[['UNCLASSIFIED','Imported search area'],['COMPLEX_CLUSTER','Rock clusters'],['ROCKFALL_RECEIVING','Rockfall receiving areas'],['EXPOSED_BEDROCK','Exposed bedrock']].map(([value,label])=>({value,label:t(label!)}))}/></label>
          <Space><Button disabled={disabled||document===undefined} onClick={()=>{try{setLocalPreview(discoveryGeoJson(document,mapping));setFailure(undefined);}catch(e){setFailure(e instanceof Error?e.message:'Invalid GeoJSON.');}}}>{t('Check file')}</Button>
            <Button disabled={disabled||!localPreview||localPreview.invalid>0||working} onClick={()=>void run(async()=>{
              await post(`/v1/rockdev/discovery/sources/${source.key}/imports`,{requestId:crypto.randomUUID(),expectedRevision:source.revision,fileName,document,mapping});
              setUpload(undefined);setDocument(undefined);setLocalPreview(undefined);
            })}>{t('Prepare preview')}</Button><Button disabled={busy} onClick={()=>setUpload(undefined)}>{t('Cancel')}</Button></Space>
          {localPreview?<p role="status">{t('{count} records · {invalid} invalid',{count:localPreview.total,invalid:localPreview.invalid})}</p>:null}
          {localPreview?.errors.map((e,i)=><p key={i}>{e}</p>)}
        </section>:null}
        {source.jobs.map(importJob=><details key={importJob.id} open={['QUEUED','RUNNING','PREVIEW','ACTIVATING','FAILED'].includes(importJob.state)}>
          <summary>{t(importJob.stage)} · {new Date(importJob.createdAt).toLocaleString(dateLocale)}</summary>
          {importJob.total!==null?<p role="status">{importJob.processed} / {importJob.total}</p>:null}
          {importJob.failure?<Alert type="warning" message={tm(importJob.failure)}/>:null}
          {importJob.preview?<><p>{t('{added} added · {changed} changed · {removed} removed · {unchanged} unchanged',
            {added:importJob.preview.added,changed:importJob.preview.changed,removed:importJob.preview.removed,unchanged:importJob.preview.unchanged})}</p>
            <ImportPreviewMap features={importJob.preview.features}/>{importJob.preview.sampled?<p>{t('Preview shows up to 100 records. Complex outlines may be simplified.')}</p>:null}
            {importJob.preview.errors.map((e,i)=><p key={i}>{e}</p>)}
            <p>{t('Activation replaces this source’s current snapshot. Reviewed places and their evidence are preserved.')}</p></>:null}
          {canAdmin&&importJob.state==='PREVIEW'?<Button type="primary" disabled={disabled||working||!source.enabled||source.custom&&!!importJob.preview?.invalid}
            onClick={()=>void run(async()=>{await post(`/v1/rockdev/discovery/imports/${importJob.id}/activate`,{requestId:crypto.randomUUID(),expectedRevision:source.revision});})}>{t('Activate import')}</Button>:null}
          {canAdmin&&importJob.state==='FAILED'?<Button disabled={disabled||working||!source.enabled} onClick={()=>void run(async()=>{
            await post(`/v1/rockdev/discovery/imports/${importJob.id}/retry`,{requestId:crypto.randomUUID(),expectedRevision:source.revision});})}>{t('Retry import')}</Button>:null}
        </details>)}
      </article>;
    })}
  </section>;
}
