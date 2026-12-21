import { Alert, BodyParagraph, BodyText, DrawerPanel, Heading } from "@topomare/ui";
import {useLanguage} from './language.js';
import {useEffect,useState} from 'react';

import type {LnegMapSummary} from '@topomare/rockdev-contracts';
import {lnegArtifactUrl,loadLnegMap} from './lneg-map-api.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import {offlineCartaArtifact,offlineLnegMap} from './offline-geology.js';

export function LnegMapLegendDrawer({map,onClose}:{map:LnegMapSummary|undefined;onClose:()=>void}){
  const {t,tm}=useLanguage();
  const {online}=useRockdevOffline();
  const [value,setValue]=useState<Awaited<ReturnType<typeof loadLnegMap>>>(),[error,setError]=useState<string>();
  useEffect(()=>{setValue(undefined);setError(undefined);if(!map)return;
    if(!online){const local=offlineLnegMap(map);if(local)setValue(local);else setError('This map is not included in the open bundle');return;}
    const controller=new AbortController();
    void loadLnegMap(map,controller.signal).then(result=>{if(!controller.signal.aborted)setValue(result);})
      .catch(caught=>{if(!controller.signal.aborted)setError(caught instanceof Error?caught.message:'Map unavailable');});
    return()=>controller.abort();},[map?.id,map?.revision,online]);
  const artifact=(sha256:string)=>online?lnegArtifactUrl(map!,sha256):offlineCartaArtifact(sha256);
  return <DrawerPanel title={map?.title??'LNEG map'} open={!!map} onDismiss={onClose} width="min(1020px, 94vw)" unmountOnClose>
    {error?<Alert tone="error" withIcon title={tm(error)} />:null}
    {value&&map?<div className="lneg-map-legend">
      <BodyParagraph>{t("LNEG · 1:")}{value.map.scale.toLocaleString()} · <a href={value.map.sourcePage} target="_blank" rel="noreferrer">{t("Official source")}</a></BodyParagraph>
      <BodyParagraph>{value.map.rights.attribution} · {value.map.rights.expression}</BodyParagraph>
      <BodyParagraph>{t("Georeference: ")}{value.map.georeference.sourceCrs} · {value.map.georeference.checkedControlPoints}{t(" checked control points · ")}{value.map.alignmentErrorMetres}{t(" m maximum error · ")}<a href={artifact(value.map.georeference.report.sha256)} target="_blank" rel="noreferrer">{t("validation report")}</a></BodyParagraph>
      <Heading level={5}>{t("Printed legend")}</Heading>
      {value.map.printedLegends.map(legend=>{const url=artifact(legend.sha256);return url?<img key={legend.sha256} alt={t("Printed legend of {value1}", {value1: value.map.title})}
        src={url} className="lneg-printed-legend"/>:null;})}
      <Heading level={5}>{t("Retained originals")}</Heading>
      <ul>{value.map.originals.filter(original=>online||offlineCartaArtifact(original.artifact.sha256)).map(original=><li key={`${original.kind}-${original.artifact.sha256}`}>
        <a href={artifact(original.artifact.sha256)} target="_blank" rel="noreferrer">{original.kind}</a>
        {' · '}{t("SHA-256 ")}{original.artifact.sha256.slice(0,16)} · {new Date(original.acquiredAt).toLocaleDateString()}
      </li>)}</ul>
    </div>:!error&&map?<BodyText>{t("Loading printed map…")}</BodyText>:null}
  </DrawerPanel>;
}
