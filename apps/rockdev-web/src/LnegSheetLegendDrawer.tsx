import {useLanguage} from './language.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import {useEffect,useState} from 'react';
import {Alert,Drawer,Typography} from 'antd';
import type {LnegSheetLegendResponse} from '@topomare/rockdev-contracts';
import {LocalCartaLegend} from './LocalCartaLegend.js';
import {loadLocalCarta} from './local-carta-api.js';
import {loadLnegSheetLegend} from './lneg-sheet-legend-api.js';

const categoryLabels={UNIT:'Geological units',STRUCTURE:'Structures',CARTOGRAPHIC:'Map symbols'} as const;
export function LnegSheetLegendDrawer({code,onClose}:{code:string|undefined;onClose:()=>void}){
  const {t,tm}=useLanguage();
  const {online}=useRockdevOffline();
  const [local,setLocal]=useState<Awaited<ReturnType<typeof loadLocalCarta>>>();
  const [sheet,setSheet]=useState<LnegSheetLegendResponse>(),[error,setError]=useState<string>();
  useEffect(()=>{
    setSheet(undefined);setLocal(undefined);setError(undefined);
    if(!code)return;
    const controller=new AbortController();
    void loadLocalCarta(code,controller.signal,!online).then(async value=>{if(controller.signal.aborted)return;
      if(value)setLocal(value);else setSheet(await loadLnegSheetLegend(code,controller.signal));})
      .catch(caught=>{if(!controller.signal.aborted)setError(caught instanceof Error?caught.message:'Sheet legend unavailable');});
    return()=>controller.abort();
  },[code,online]);
  return <Drawer title={local?.sheet.title??sheet?.title??(code?t("LNEG sheet {value1}",{value1:code}):t('LNEG sheet'))} open={!!code} onClose={onClose}
    width="min(1020px, 94vw)" destroyOnHidden className="lneg-sheet-drawer">
    {error?<Alert type="error" showIcon message={tm(error)}/>:null}
    {local?<LocalCartaLegend value={local}/>:sheet?<div className="lneg-sheet-view">
      <div className="lneg-sheet-explanation">
        <Typography.Text type="secondary">{t("LNEG · Carta Geológica de Portugal · 1:50,000 · {value1}", {value1: sheet.year??t('year unavailable')})}</Typography.Text>
        {sheet.status==='REVIEWED'&&sheet.legend?<>
          <Alert type="success" showIcon message={t("Reviewed sheet legend · version {value1}", {value1: sheet.legend.version})}/>
          {(['UNIT','STRUCTURE','CARTOGRAPHIC'] as const).map(category=>{
            const entries=sheet.legend!.entries.filter(entry=>entry.category===category);
            return entries.length?<section key={category}><Typography.Title level={5}>{t(categoryLabels[category])}</Typography.Title>
              <ul>{entries.map(entry=><li key={entry.symbolId}><strong>{entry.symbolId} · {entry.originalPt}</strong>
                <div>{entry.english}</div><small>{entry.symbolDescriptionPt} · {entry.symbolDescriptionEn}</small></li>)}</ul>
            </section>:null;
          })}
          <small>{t("Reviewed against source PDF SHA-256 {value1}. {value2}.", {value1: sheet.legend.sourcePdfSha256, value2: sheet.legend.rights.expression})}</small>
        </>:sheet.status==='UNPUBLISHED'?<Alert type="info" showIcon message={t("Sheet PDF not published by LNEG")}
          description={t("This sheet has an index entry, but LNEG does not currently provide a map PDF for it.")}/>:<Alert type="info" showIcon message={t("Structured legend awaiting source review")}
          description={t("The complete published sheet is shown below. Its symbols have not yet been checked and translated for the searchable legend.")}/>}
        <p><a href={sheet.sourcePage} target="_blank" rel="noreferrer">{t("LNEG source and attribution")}</a></p>
      </div>
      {sheet.sourcePdf?<iframe title={t("Original LNEG geological sheet {value1}", {value1: sheet.code})} src={sheet.sourcePdf} referrerPolicy="no-referrer"/>:null}
    </div>:!error?<Typography.Text>{t("Loading sheet…")}</Typography.Text>:null}
  </Drawer>;
}
