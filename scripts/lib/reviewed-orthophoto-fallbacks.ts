import {RockdevCoverageV4Schema,rectangle} from '@topomare/rockdev-contracts';
const reviewedAt='2026-10-09T19:36:00.000Z';
/** Official technical table + exact SNIG XML reviewed in the adjacent release
 * evidence. Public viewing is not treated as a downloadable-image licence. */
export function reviewedOrthophotoFallbacks(){
  return [
    {id:'dgt-ortofotos-2021',version:'2021-rgb-wms-gsd25cm-v1',title:'Portugal norte · DGT Ortofotos 2021',gsd:.25,
      acquiredAt:'2021-01-01T00:00:00.000Z',datePrecision:'YEAR',bounds:[-9.51,39.55,-6.19,42.15],horizontalCrs:'EPSG:3763',
      uuid:'d70dd232-aaee-4e6b-a804-5a0b70c537be',sha256:'f45c5b2838e65c76023397e4b5f253a69114269fa66fd925f72d2fcda1cfe223',
      baseUrl:'https://cartografia.dgterritorio.gov.pt/ortos2021/service',layers:'Ortos2021-RGB'},
    {id:'dgt-ortofotos-2004-2006',version:'2004-2006-rgb-wms-gsd50cm-v1',title:'Portugal continental · DGT Ortofotos 2004–2006',gsd:.5,
      acquiredAt:null,datePrecision:'UNKNOWN',bounds:[-9.51,36.96,-6.19,42.15],horizontalCrs:'EPSG:3763',
      uuid:'5fd2c1e18f5f4c3f814a3e7212937ce7',sha256:'5367c3e75e69ae9aafc896baee313861f8e25e4c822bd9fa7f8d721ff18a94b2',
      baseUrl:'https://cartografia.dgterritorio.gov.pt/wms/ortos2004-2006',layers:'Ortos2004-2006-RGB'},
  ].map(source=>{
    const metadataUrl=`https://snig.dgterritorio.gov.pt/rndg/srv/api/records/${source.uuid}/formatters/xml`;
    return RockdevCoverageV4Schema.parse({sourceId:source.id,sourceVersion:source.version,title:source.title,territory:'MAINLAND',product:'ORTHOPHOTO',
      coverage:rectangle(source.bounds as [number,number,number,number]),acquiredAt:source.acquiredAt,datePrecision:source.datePrecision,
      resolutionMetres:source.gsd,horizontalCrs:source.horizontalCrs,verticalDatum:null,
      attribution:{text:'Informação geográfica cedida pela Direção-Geral do Território',url:metadataUrl},
      rights:{viewAllowed:true,offlineAllowed:false,analysisAllowed:false,redistributionAllowed:false,licenseUrl:metadataUrl,reviewedAt,
        basisSha256:source.sha256,useRestrictions:[]},metadataUrl,minimumZoom:0,maximumZoom:22,state:'READY',
      stateReason:'Online RGB fallback. Offline redistribution rights are not established.',detectorEligible:false,hosted:[],
      online:{kind:'WMS_RASTER',baseUrl:source.baseUrl,version:'1.3.0',spatialReference:'EPSG:3857',layers:source.layers,styles:'',format:'image/png',tileSize:256}});
  });
}
