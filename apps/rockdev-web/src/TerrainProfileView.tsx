import type {TerrainProfileSample} from './terrain-sampler.js';

export function TerrainProfileView({samples}:Pick<TerrainProfileSample,'samples'>) {
  const values=samples.flatMap(s=>s.elevationMetres===undefined?[]:[s.elevationMetres]);
  const minimum=Math.min(...values),range=Math.max(1,Math.max(...values)-minimum),distance=samples.at(-1)?.distanceMetres??0;
  const segments:string[][]=[];
  for(const sample of samples){
    if(sample.elevationMetres===undefined){if(segments.at(-1)?.length)segments.push([]);continue;}
    if(!segments.length)segments.push([]);
    segments.at(-1)!.push(`${8+sample.distanceMetres/Math.max(1,distance)*384},${88-(sample.elevationMetres-minimum)/range*76}`);
  }
  return <div className="terrain-profile-view">
    {values.length?<svg role="img" aria-label="Elevation profile; gaps have no published value" viewBox="0 0 400 100">
      {segments.map((points,index)=>points.length>1?<polyline key={index} points={points.join(' ')} fill="none" stroke="#236747" strokeWidth="2"/>:null)}
    </svg>:null}
    <details><summary>Samples & source information</summary>
      <p>Gaps have no published value. Each sample retains its source; displayed zoom does not increase accuracy.</p>
      <div style={{maxHeight:240,overflow:'auto'}}><table><thead><tr><th>Distance / height</th><th>Source / resolution</th></tr></thead>
        <tbody>{samples.map((sample,i)=><tr key={i}><td>{sample.distanceMetres.toFixed(0)} m<br/>{sample.elevationMetres===undefined?'No value':`${sample.elevationMetres.toFixed(2)} m`}</td>
          <td>{sample.sourceId??'Unavailable'}<br/>{sample.sourceVersion} {sample.sourceSha256?.slice(0,12)}<br/>
            {sample.nativeResolutionMetres!==undefined?`${sample.nativeResolutionMetres} m native · ${sample.samplingResolutionMetres?.toFixed(2)??'unknown'} m sampled`:null}<br/>
            {sample.acquiredAt?new Date(sample.acquiredAt).toLocaleDateString():null} {sample.verticalDatum??''}</td></tr>)}</tbody></table></div>
    </details>
  </div>;
}
