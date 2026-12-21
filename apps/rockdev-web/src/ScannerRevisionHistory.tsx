import { Accordion, Alert, BodyParagraph, BodyText, Button, Checkbox, Space } from "@topomare/ui";

import type {DiscoveryScannerHistory} from '@topomare/rockdev-contracts';
import {useLanguage} from './language.js';
export function ScannerRevisionHistory({history,selected,onChange,error,online}:{history:DiscoveryScannerHistory|undefined;
 selected:string[]|undefined;onChange:(ids:string[]|undefined)=>void;error:string|undefined;online:boolean}){
 const {t,dateLocale}=useLanguage();
 const enabled=selected??(history?.currentRevision?[history.currentRevision]:[]);
 const older=history?.revisions.some(r=>!r.current&&enabled.includes(r.id));
 return <Accordion className="scanner-revision-history" sections={[{key:'revisions',label:t('Scanner history'),children:<Space direction="vertical" className="site-detail-stack">
  <BodyParagraph>{t('Only the current scanner revision is shown by default. A rescan uses the same revision unless the scanner changes.')}</BodyParagraph>
  {error?<Alert tone="warning" title={error} />:null}
  {!online?<BodyText>{t('Connect to load scanner history.')}</BodyText>:null}
  {!history&&online&&!error?<BodyText role="status">{t('Loading scanner history…')}</BodyText>:null}
  {history?.revisions.map(r=><div key={r.id} className="scanner-revision-row">
   <Checkbox value={r.id} checked={enabled.includes(r.id)} disabled={!online||(!enabled.includes(r.id)&&enabled.length>=16)} onChange={event=>onChange(event.target.checked?[...enabled,r.id]:enabled.filter(id=>id!==r.id))}>
    {t(r.label)} · {r.id.slice(0,12)} · {t(r.current?'Current revision':'Older revision')}
   </Checkbox>
   <BodyText type="secondary">{new Date(r.firstSeenAt).toLocaleDateString(dateLocale)} · {t('{count} retained detections · {superseded} superseded',{count:r.candidates,superseded:r.superseded})}</BodyText>
  </div>)}
  {older?<Alert tone="warning" title={t('Older scanner results are visible. Prefer a current scan before creating a place.')} />:null}
  <Button onClick={()=>onChange(undefined)} disabled={selected===undefined}>{t('Show current revision only')}</Button>
 </Space>}]} />;
}
