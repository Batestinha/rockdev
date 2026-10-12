import {Button,Space} from 'antd';
import {distanceSegments,formatDistance,type MapCoordinate} from './map-distance.js';
import {useLanguage} from './language.js';
export function DistanceMeasurePanel({points,measuring,onUndo,onFinish,onClear}:{points:readonly MapCoordinate[];measuring:boolean;onUndo:()=>void;onFinish:()=>void;onClear:()=>void}){
  const {t}=useLanguage(),segments=distanceSegments(points);
  return <section className="map-distance-panel" aria-label={t('Measure distance')}>
    <strong>{t('Distance')}: {formatDistance(segments.reduce((a,b)=>a+b,0))}</strong>
    <p>{t(measuring?'Click or tap to add points. Escape finishes.':'Measurement finished.')} {t('Horizontal distance')}</p>
    {measuring&&points.length>=200?<p role="status">{t('200-point limit reached. Finish or undo to continue.')}</p>:null}
    {segments.length?<ol>{segments.map((n,i)=><li key={i}>{i+1} → {i+2}: {formatDistance(n)}</li>)}</ol>:null}
    <Space><Button onClick={onUndo} disabled={!measuring||points.length<2}>{t('Undo')}</Button>
      <Button onClick={onFinish} disabled={!measuring}>{t('Finish')}</Button><Button onClick={onClear}>{t('Clear')}</Button></Space>
  </section>;
}
