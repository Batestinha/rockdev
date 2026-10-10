import type {RockdevCoverageV4} from '@topomare/rockdev-contracts';

export const ORTHOPHOTO_DELIVERY_POLICY='dgt-qualified-scales-v1';
export const DGT_ONLINE_SCALES=[
  {sourceId:'dgt-ortofotos-2018-overview',minimumZoom:5,sourceVersion:'2018-rgb-wms-gsd25cm-scale5-v3',
    predecessors:['2018-rgb-wms-gsd25cm-v2'],baseUrl:'https://cartografia.dgterritorio.gov.pt/ortos2018/service',layers:'Ortos2018-RGB'},
  {sourceId:'dgt-ortofotos-2021',minimumZoom:5,sourceVersion:'2021-rgb-wms-gsd25cm-scale5-v2',
    predecessors:['2021-rgb-wms-gsd25cm-v1'],baseUrl:'https://cartografia.dgterritorio.gov.pt/ortos2021/service',layers:'Ortos2021-RGB'},
  {sourceId:'dgt-ortofotos-2004-2006',minimumZoom:14,sourceVersion:'2004-2006-rgb-wms-gsd50cm-scale14-v2',
    predecessors:['2004-2006-rgb-wms-gsd50cm-v1'],baseUrl:'https://cartografia.dgterritorio.gov.pt/wms/ortos2004-2006',layers:'Ortos2004-2006-RGB'},
] as const;
/** Eligibility changes get new immutable source identities, not an in-place edit. */
export function applyReviewedDgtScales(sources:readonly RockdevCoverageV4[]):RockdevCoverageV4[]{
  for(const policy of DGT_ONLINE_SCALES)if(sources.filter(source=>source.sourceId===policy.sourceId).length!==1)
    throw Error('Reviewed DGT source missing or duplicated: '+policy.sourceId);
  return sources.map(source=>{
    const policy=DGT_ONLINE_SCALES.find(policy=>policy.sourceId===source.sourceId);if(!policy)return source;
    if(!source.online||source.online.baseUrl!==policy.baseUrl||source.online.layers!==policy.layers||source.online.spatialReference!=='EPSG:3857'||
      !(policy.predecessors as readonly string[]).includes(source.sourceVersion)||source.hosted.length)
      throw Error('DGT source binding changed; requalification required: '+source.sourceId);
    return {...source,sourceVersion:policy.sourceVersion,online:{...source.online,minimumZoom:policy.minimumZoom}};
  });
}
