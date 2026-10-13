import {Alert,Button,Checkbox,Collapse,Space,Typography} from 'antd';
import type {DiscoveryScannerHistory} from '@topomare/rockdev-contracts';
import {useLanguage} from './language.js';
export function ScannerRevisionHistory({history,selected,onChange,error,online}:{history:DiscoveryScannerHistory|undefined;
 selected:string[]|undefined;onChange:(ids:string[]|undefined)=>void;error:string|undefined;online:boolean}){
 const {t,dateLocale}=useLanguage();
 const enabled=selected??(history?.currentRevision?[history.currentRevision]:[]);
 const older=history?.revisions.some(r=>!r.current&&enabled.includes(r.id));
 return <Collapse className="scanner-revision-history" items={[{key:'revisions',label:t('Scanner history'),children:<Space direction="vertical" className="site-detail-stack">
  <Typography.Paragraph>{t('Only the current scanner revision is shown by default. A rescan uses the same revision unless the scanner changes.')}</Typography.Paragraph>
  {error?<Alert type="warning" message={error}/>:null}
  {!online?<Typography.Text>{t('Connect to load scanner history.')}</Typography.Text>:null}
  {!history&&online&&!error?<Typography.Text role="status">{t('Loading scanner history…')}</Typography.Text>:null}
  {history?.revisions.map(r=><div key={r.id} className="scanner-revision-row">
   <Checkbox value={r.id} checked={enabled.includes(r.id)} disabled={!online||(!enabled.includes(r.id)&&enabled.length>=16)}
    onChange={event=>onChange(event.target.checked?[...enabled,r.id]:enabled.filter(id=>id!==r.id))}>
    {t(r.label)} · {r.id.slice(0,12)} · {t(r.current?'Current revision':'Older revision')}
   </Checkbox>
   <Typography.Text type="secondary">{new Date(r.firstSeenAt).toLocaleDateString(dateLocale)} · {t('{count} retained detections · {superseded} superseded',{count:r.candidates,superseded:r.superseded})}</Typography.Text>
  </div>)}
  {older?<Alert type="warning" message={t('Older scanner results are visible. Prefer a current scan before creating a place.')}/>:null}
  <Button onClick={()=>onChange(undefined)} disabled={selected===undefined}>{t('Show current revision only')}</Button>
 </Space>}]} />;
}
