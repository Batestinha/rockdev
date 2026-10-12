import {Alert,Button,Checkbox,Slider,Space} from 'antd';
import type {useThematicLayers} from './use-thematic-layers.js';
import {useLanguage} from './language.js';
import {landOverlayDefinition} from '@topomare/rockdev-contracts';
import {availableMapOverlays} from './map-overlay-policy.js';
export function OverlayLayersPanel({model,online,canAdmin}:{model:ReturnType<typeof useThematicLayers>;online:boolean;canAdmin:boolean}){
  const {t,tm}=useLanguage(),available=availableMapOverlays(model.layers);
  const render=(layers:typeof model.layers)=>{
    return <>{layers.map(layer=>{const state=model.states.find(s=>s.id===layer.id)!,land=landOverlayDefinition(layer.key);return <div key={layer.id} className="thematic-layer-row">
      <Checkbox checked={state.visible} disabled={!online||!layer.tiles} onChange={e=>model.change({...state,visible:e.target.checked})}>{t(layer.title)}</Checkbox>
      {state.visible?<Slider aria-label={t('Fill opacity')} min={0} max={1} step={.05} value={state.opacity} onChange={opacity=>model.change({...state,opacity})}/>:null}
      {state.visible&&model.statuses[layer.id]==='LOADING'?<p role="status">{t('Loading map layer…')}</p>:null}
      {state.visible&&model.statuses[layer.id]==='ZOOM_IN'?<p role="status">{t('Zoom in to see {layer}.',{layer:t(layer.title).toLowerCase()})}
        {land?<Button size="small" onClick={()=>model.zoomIn(layer.id)}>{t('Show on map')}</Button>:null}</p>:null}
      {state.visible&&model.statuses[layer.id]==='EMPTY'?<p role="status">{t(land?.key==='land.ownership'?
        'No ownership evidence in this area. Ownership remains unknown.':'No mapped data in this area.')}</p>:null}
      {state.visible&&model.statuses[layer.id]==='ERROR'?<p role="alert">{t('Map layer could not load.')}
        <Button size="small" onClick={model.retry}>{t('Retry')}</Button></p>:null}
      {state.visible?<details><summary>{t(land?'Legend & source':'Source details')}</summary><Space direction="vertical">
        {land?<><div className="land-overlay-legend">{Object.entries(land.colors).map(([key,color])=><span key={key}><i aria-hidden="true" style={{background:color}}/>{t((land.labels as Record<string,string>)[key]??key)}</span>)}</div>
          <small>{t(land.key==='land.ownership'?'Uncoloured areas have unknown ownership. Colours show available evidence, not access permission.':'COS land use and cover. Open coordinate details for the full classification.')}</small></>:null}
        {layer.sourceUrl?<a href={layer.sourceUrl} target="_blank" rel="noreferrer">{t('Source')}</a>:null}{layer.metadataUrl?<a href={layer.metadataUrl} target="_blank" rel="noreferrer">{t('Metadata')}</a>:null}
        <small>{layer.attribution}</small><small>{layer.license}</small>
        {layer.acquiredAt?<small>{t('Downloaded')}: {layer.acquiredAt.slice(0,10)}</small>:null}
        <small>{t('Source date')}: {layer.sourceDate??t('Not reported')}</small>
      </Space></details>:null}
    </div>;})}</>;
  };
  return <div className="thematic-layer-panel">
    {!available.length?<p>{t('No map overlays are available.')}</p>:null}
    {canAdmin&&!available.length?<small>{t('Configure sources in Administration → Datasets.')}</small>:null}
    {render(available.filter(l=>l.key==='icnf.composite'))}
    {render(available.filter(l=>!l.key.startsWith('icnf.')))}
    {available.some(l=>l.key.startsWith('icnf.')&&l.key!=='icnf.composite')?<details><summary>{t('Advanced · individual datasets')}</summary>{render(available.filter(l=>l.key.startsWith('icnf.')&&l.key!=='icnf.composite'))}</details>:null}
    {model.limited?<Alert type="info" message={t('Zoom in or show fewer layers to see all objects.')}/>:null}
    {model.error?<Alert type="error" message={tm(model.error)}/>:null}
  </div>;
}
