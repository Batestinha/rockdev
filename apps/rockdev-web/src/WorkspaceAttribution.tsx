import {MapAttribution} from './MapAttribution.js';
import {useLanguage} from './language.js';

/** Keep renderer credits mounted, inside the initially collapsed map menu section. */
export function WorkspaceAttribution({cesium,attributions,onContainer}:{cesium:boolean;
  attributions:{text:string;url:string}[];onContainer:(element:HTMLDivElement|null)=>void}){
  const {t}=useLanguage();
  return <details className="map-data-credits map-unified-attribution" aria-label={t('Map data credits')}>
    <summary>{t('Credits')}</summary>
    <div ref={onContainer} hidden={!cesium} className="cesium-map-credits"/>
    {!cesium&&<MapAttribution attributions={attributions}/>}
  </details>;
}
