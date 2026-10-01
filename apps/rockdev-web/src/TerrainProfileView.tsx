import {useLanguage} from './language.js';
import type {TerrainProfileSample} from './terrain-sampler.js';

export function TerrainProfileView({samples}:Pick<TerrainProfileSample,'samples'>) {
  const {t,dateLocale}=useLanguage();
  const values=samples.flatMap(s=>s.elevationMetres===undefined?[]:[s.elevationMetres]);
  const minimum=Math.min(...values),range=Math.max(1,Math.max(...values)-minimum),distance=samples.at(-1)?.distanceMetres??0;
  const segments:string[][]=[];
  for(const sample of samples){
    if(sample.elevationMetres===undefined){if(segments.at(-1)?.length)segments.push([]);continue;}
    if(!segments.length)segments.push([]);
    segments.at(-1)!.push(`${8+sample.distanceMetres/Math.max(1,distance)*384},${88-(sample.elevationMetres-minimum)/range*76}`);
  }
  return <div className="terrain-profile-view">
    {values.length?<svg role="img" aria-label={t("Elevation profile; gaps have no published value")} viewBox="0 0 400 100">
      {segments.map((points,index)=>points.length>1?<polyline key={index} points={points.join(' ')} fill="none" stroke="#236747" strokeWidth="2"/>:null)}
    </svg>:null}
    <details><summary>{t("Samples & source information")}</summary>
      <p>{t("Gaps have no published value. Each sample retains its source; displayed zoom does not increase accuracy.")}</p>
      <div style={{maxHeight:240,overflow:'auto'}}><table><thead><tr><th>{t("Distance / height")}</th><th>{t("Source / resolution")}</th></tr></thead>
        <tbody>{samples.map((sample,i)=><tr key={i}><td>{sample.distanceMetres.toFixed(0)}{t(" m")}<br/>{sample.elevationMetres===undefined ? t("No value") : t("{value1} m", {value1: sample.elevationMetres.toFixed(2)})}</td>
          <td>{sample.sourceId??t('Unavailable')}<br/>{sample.sourceVersion} {sample.sourceSha256?.slice(0,12)}<br/>
            {sample.nativeResolutionMetres!==undefined ? t("{value1} m native · {value2} m sampled", {value1: sample.nativeResolutionMetres, value2: sample.samplingResolutionMetres?.toFixed(2)??t('unknown')}) : null}<br/>
            {sample.acquiredAt?new Date(sample.acquiredAt).toLocaleDateString(dateLocale):null} {sample.verticalDatum??''}</td></tr>)}</tbody></table></div>
    </details>
  </div>;
}
