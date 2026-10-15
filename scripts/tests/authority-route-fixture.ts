import {AuthorityRouteSourceSchema,type AuthorityRouteProperties} from '@topomare/rockdev-contracts';
export function authorityRouteFixture(key:'icnf'|'mirandela'|'cantanhede'='icnf'){
  const snapshot={contract:'topomare.rockdev.authority-routes.v1',sourceKey:key,authority:'Fixture authority '+key,evidenceUrl:'https://example.test/'+key,
    checkedAt:'2026-10-15T12:00:00.000Z',publishedAt:null,featureCount:1,snapshotSha256:'a'.repeat(64),reuseTerms:'Fixture attribution licence',
    evidence:{url:'https://example.test/maps/authority-routes-'+('b'.repeat(64))+'.zip',sha256:'b'.repeat(64),byteSize:120}};
  const source=AuthorityRouteSourceSchema.parse({sourceId:'authority-routes-'+key,sourceVersion:'authority-fixture-'+key,title:'Official routes',
    kind:'VECTOR_PMTILES',role:'AUTHORITY_ROUTES',vectorSchema:'ROCKDEV_AUTHORITY_ROUTES_V1',sourceLayer:'authority_routes',
    coverage:{type:'Polygon',coordinates:[[[-9,39],[-7,39],[-7,42],[-9,42],[-9,39]]]},minimumZoom:0,maximumZoom:14,defaultPriority:70,
    archiveUrl:'https://example.test/maps/authority-routes-'+('c'.repeat(64))+'.pmtiles',archiveSha256:'c'.repeat(64),archiveByteSize:500,
    attribution:{text:'Fixture authority',url:snapshot.evidenceUrl},rights:{viewAllowed:true,offlineAllowed:true,analysisAllowed:false,redistributionAllowed:true,
      licenseUrl:'https://example.test/licence',reviewedAt:snapshot.checkedAt,basisSha256:'a'.repeat(64),useRestrictions:[]},authorityRouteSnapshot:snapshot});
  const properties:AuthorityRouteProperties={sourceId:source.sourceId,routeId:key+':PR1',name:'Fixture PR1',reference:'PR1',authority:snapshot.authority,
    evidenceUrl:snapshot.evidenceUrl,checkedAt:snapshot.checkedAt,publishedAt:null,homologation:null,attribution:source.attribution.text,reuseTerms:snapshot.reuseTerms,snapshotSha256:snapshot.snapshotSha256};
  return {source,properties};
}
