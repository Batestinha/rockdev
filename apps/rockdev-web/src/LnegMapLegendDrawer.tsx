import {useLanguage} from './language.js';
import {useEffect,useState} from 'react';
import {Alert,Drawer,Typography} from 'antd';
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
  return <Drawer title={map?.title??'LNEG map'} open={!!map} onClose={onClose} width="min(1020px, 94vw)" destroyOnHidden>
    {error?<Alert type="error" showIcon message={tm(error)}/>:null}
    {value&&map?<div className="lneg-map-legend">
      <Typography.Paragraph>{t("LNEG · 1:")}{value.map.scale.toLocaleString()} · <a href={value.map.sourcePage} target="_blank" rel="noreferrer">{t("Official source")}</a></Typography.Paragraph>
      <Typography.Paragraph>{value.map.rights.attribution} · {value.map.rights.expression}</Typography.Paragraph>
      <Typography.Paragraph>{t("Georeference: ")}{value.map.georeference.sourceCrs} · {value.map.georeference.checkedControlPoints}{t(" checked control points · ")}{value.map.alignmentErrorMetres}{t(" m maximum error · ")}<a href={artifact(value.map.georeference.report.sha256)} target="_blank" rel="noreferrer">{t("validation report")}</a></Typography.Paragraph>
      <Typography.Title level={5}>{t("Printed legend")}</Typography.Title>
      {value.map.printedLegends.map(legend=>{const url=artifact(legend.sha256);return url?<img key={legend.sha256} alt={t("Printed legend of {value1}", {value1: value.map.title})}
        src={url} className="lneg-printed-legend"/>:null;})}
      <Typography.Title level={5}>{t("Retained originals")}</Typography.Title>
      <ul>{value.map.originals.filter(original=>online||offlineCartaArtifact(original.artifact.sha256)).map(original=><li key={`${original.kind}-${original.artifact.sha256}`}>
        <a href={artifact(original.artifact.sha256)} target="_blank" rel="noreferrer">{original.kind}</a>
        {' · '}{t("SHA-256 ")}{original.artifact.sha256.slice(0,16)} · {new Date(original.acquiredAt).toLocaleDateString()}
      </li>)}</ul>
    </div>:!error&&map?<Typography.Text>{t("Loading printed map…")}</Typography.Text>:null}
  </Drawer>;
}
