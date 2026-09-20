import {useRockdevOffline} from './RockdevOfflineContext.js';
import {Alert,Typography} from 'antd';
import type {z} from 'zod';
import type {LocalCartaResponseSchema} from '@topomare/rockdev-contracts';
import {cartaArtifactUrl} from './local-carta-api.js';
export function LocalCartaLegend({value}:{value:z.infer<typeof LocalCartaResponseSchema>}){
  const {online}=useRockdevOffline();
  const url=(sha:string)=>cartaArtifactUrl(value.revision,sha,!online);
  const {sheet,revision}=value,pdf=sheet.originals.find(o=>o.kind==='PDF'),notes=sheet.originals.find(o=>o.kind==='NOTES');
  return <div className="lneg-sheet-view"><div className="lneg-sheet-explanation">
    <Typography.Text>LNEG · {sheet.code} · {sheet.title} · 1:50,000 · {sheet.year??'year unavailable'}</Typography.Text>
    <Alert type={sheet.status==='VERIFIED'?'success':'info'} showIcon message={sheet.status==='UNPUBLISHED'?'Unpublished sheet':
      sheet.status==='DOCUMENTS'?'Locally retained original · spatial interpretation pending':sheet.status==='PROVISIONAL'?'Provisional local interpretation':'Verified local interpretation'}/>
    {sheet.diagnostics.map((message,i)=><p key={i}>{message}</p>)}
    {sheet.legend.length?<><Typography.Title level={5}>Printed Portuguese legend</Typography.Title>
      <p>Portuguese text is preserved separately from translations. OCR entries may contain transcription errors.</p>
      <ul>{sheet.legend.map(entry=><li key={entry.symbolId} id={`carta-symbol-${entry.symbolId}`}>
        {entry.swatch?<img alt="Printed symbol" width={48} src={url(entry.swatch.sha256)}/>:entry.colour?<span style={{display:'inline-block',width:24,height:16,background:entry.colour}}/>:null}
        <strong>{entry.symbolId} · {entry.originalPt}</strong>
        {entry.english?<div lang="en">{entry.english}</div>:null}
        <small>{entry.category.toLowerCase()} · {entry.status==='OCR'?`OCR · ${Math.round(entry.confidence*100)}% confidence`:'Reviewed transcription'}{entry.pattern?` · ${entry.pattern}`:''}</small>
      </li>)}</ul></>:sheet.status!=='UNPUBLISHED'?<p>The retained PDF contains the complete legend. Printed symbols have not yet been associated with structured entries.</p>:null}
    {notes?<p><a href={url(notes.artifact.sha256)} target="_blank" rel="noreferrer">Retained explanatory notes</a></p>:null}
    <p><a href={sheet.sourcePage} target="_blank" rel="noreferrer">LNEG source and attribution</a></p>
    <small>Local release {revision} · {value.manifestSha256}</small>
  </div>{pdf?<iframe title={`Retained original LNEG sheet ${sheet.code}`} src={url(pdf.artifact.sha256)} referrerPolicy="no-referrer"/>:null}</div>;
}
