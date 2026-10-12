import {useState} from 'react';
import {Alert,Button,Checkbox,Slider,Space} from 'antd';
import type {useThematicLayers} from './use-thematic-layers.js';
import {overlayRequest} from './overlay-api.js';
import {useLanguage} from './language.js';
export function OverlayLayersPanel({model,online,canAdmin}:{model:ReturnType<typeof useThematicLayers>;online:boolean;canAdmin:boolean}){
  const {t,tm}=useLanguage(),[busy,setBusy]=useState(false),[error,setError]=useState<string>();
  const install=async()=>{setBusy(true);setError(undefined);try{await overlayRequest('/install-icnf',{});model.refresh();}
    catch(e){setError(e instanceof Error?e.message:'Map layer setup failed');}finally{setBusy(false);}};
  return <details className="thematic-layer-panel"><summary>{t('Protected areas and forest layers')}</summary>
    {!model.layers.length?<p>{t('ICNF layers have not been configured.')}</p>:null}
    {canAdmin&&model.layers.length<18?<Button disabled={!online||busy} onClick={()=>void install()}>{t('Set up ICNF layers')}</Button>:null}
    {model.layers.some(layer=>layer.status==='PENDING')?<p>{t('Layers become available after their first successful source download.')}</p>:null}
    {model.layers.map(layer=>{const state=model.states.find(s=>s.id===layer.id)!;return <div key={layer.id}>
      <Checkbox checked={state.visible} disabled={!online||!layer.tiles} onChange={e=>model.change({...state,visible:e.target.checked})}>{layer.title}</Checkbox>
      {state.visible&&layer.selectable?<Slider aria-label={t('Fill opacity')} min={0} max={1} step={.05} value={state.opacity} onChange={opacity=>model.change({...state,opacity})}/>:null}
      <details><summary>{t(layer.status==='PENDING'?'Waiting for first download':layer.status)}</summary><Space direction="vertical">
        <a href={layer.sourceUrl} target="_blank" rel="noreferrer">{t('Source')}</a><a href={layer.metadataUrl} target="_blank" rel="noreferrer">{t('Metadata')}</a>
        <small>{layer.attribution}</small><small>{layer.license}</small>
        {layer.acquiredAt?<small>{t('Downloaded')}: {layer.acquiredAt.slice(0,10)}</small>:null}
        <small>{t('Source date')}: {layer.sourceDate??t('Not reported')}</small>
        {layer.failure?<small>{layer.failure}</small>:null}
      </Space></details>
    </div>;})}
    {model.limited?<Alert type="info" message={t('Zoom in or show fewer layers to see all objects.')}/>:null}
    {error||model.error?<Alert type="error" message={tm(error??model.error??'')}/>:null}
  </details>;
}
