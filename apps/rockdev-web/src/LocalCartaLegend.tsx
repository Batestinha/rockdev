import {useLanguage} from './language.js';
import {Alert,Typography} from 'antd';
import type {z} from 'zod';
import type {LocalCartaResponseSchema} from '@topomare/rockdev-contracts';
import {cartaArtifactUrl} from './local-carta-api.js';
export function LocalCartaLegend({value}:{value:z.infer<typeof LocalCartaResponseSchema>}){
  const {t}=useLanguage();
  const url=cartaArtifactUrl;
  const {sheet,revision}=value,pdf=sheet.originals.find(o=>o.kind==='PDF'),notes=sheet.originals.find(o=>o.kind==='NOTES');
  return <div className="lneg-sheet-view"><div className="lneg-sheet-explanation">
    <Typography.Text>{t("LNEG · {value1} · {value2} · 1:50,000 · {value3}", {value1: sheet.code, value2: sheet.title, value3: sheet.year??'year unavailable'})}</Typography.Text>
    <Alert type={sheet.status==='VERIFIED'?'success':'info'} showIcon message={sheet.status==='UNPUBLISHED' ? t("Unpublished sheet") : sheet.status==='DOCUMENTS' ? t("Locally retained original · spatial interpretation pending") : sheet.status==='PROVISIONAL' ? t("Provisional local interpretation") : t("Verified local interpretation")}/>
    {sheet.diagnostics.map((message,i)=><p key={i}>{message}</p>)}
    {sheet.legend.length?<><Typography.Title level={5}>{t("Printed Portuguese legend")}</Typography.Title>
      <p>{t("Portuguese text is preserved separately from translations. OCR entries may contain transcription errors.")}</p>
      <ul>{sheet.legend.map(entry=><li key={entry.symbolId} id={`carta-symbol-${entry.symbolId}`}>
        {entry.swatch&&url(entry.swatch.sha256)?<img alt={t("Printed symbol")} width={48} src={url(entry.swatch.sha256)}/>:entry.colour?<span style={{display:'inline-block',width:24,height:16,background:entry.colour}}/>:null}
        <strong>{entry.symbolId} · {entry.originalPt}</strong>
        {entry.english?<div lang="en">{entry.english}</div>:null}
        <small>{entry.category.toLowerCase()} · {entry.status==='OCR' ? t("OCR · {value1}% confidence", {value1: Math.round(entry.confidence*100)}) : t("Reviewed transcription")}{entry.pattern?` · ${entry.pattern}`:''}</small>
      </li>)}</ul></>:sheet.status!=='UNPUBLISHED'?<p>{t("The retained PDF contains the complete legend. Printed symbols have not yet been associated with structured entries.")}</p>:null}
    {notes&&url(notes.artifact.sha256)?<p><a href={url(notes.artifact.sha256)} target="_blank" rel="noreferrer">{t("Retained explanatory notes")}</a></p>:null}
    <p><a href={sheet.sourcePage} target="_blank" rel="noreferrer">{t("LNEG source and attribution")}</a></p>
    <small>{t("Local release {value1} · {value2}", {value1: revision, value2: value.manifestSha256})}</small>
  </div>{pdf&&url(pdf.artifact.sha256)?<iframe title={t("Retained original LNEG sheet {value1}", {value1: sheet.code})} src={url(pdf.artifact.sha256)} referrerPolicy="no-referrer"/>:pdf?<Alert type="info" message={t('The original document is missing from this saved bundle. Its retained interpretation remains available.')}/>:null}</div>;
}
