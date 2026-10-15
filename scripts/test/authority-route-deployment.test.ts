import {readFile} from 'node:fs/promises';
import {describe,it,expect} from 'vitest';
import {RockdevGeospatialDeploymentV5Schema,RockdevGeospatialDeploymentV7Schema,mapCatalogV4,mapCatalogV5,canonicalJson} from '@topomare/rockdev-contracts';
import {prepareAuthorityRouteDeployment} from '../prepare-authority-route-deployment.js';
import {authorityRouteFixture} from '../tests/authority-route-fixture.js';
import {validateNationalGeospatialDeployment} from '../../ops/production/national-deployment-contract.mjs';
import {retireLocalMapRasters} from '../retire-local-map-rasters.mjs';
const fixture=retireLocalMapRasters(JSON.parse(await readFile(new URL('../../ops/production/test-fixtures/discovery-geospatial.json',import.meta.url),'utf8'))).manifest;
const retired=fixture.artifacts.filter((a:{fileName:string})=>a.fileName.endsWith('.pbf'));
const previous=RockdevGeospatialDeploymentV5Schema.parse({...fixture,schemaVersion:5,contract:'topomare.rockdev.geospatial-deployment.v5',environment:'PRODUCTION',
  catalog:{...fixture.catalog,trailRoutingGraph:undefined},previousManifestSha256:'f'.repeat(64),retiredArtifacts:retired,
  artifacts:fixture.artifacts.filter((a:{fileName:string})=>!a.fileName.endsWith('.pbf')),changedArtifactIds:retired.map((a:{artifactId:string})=>a.artifactId)});
function receipt(key:'icnf'|'mirandela'='icnf'){
 const f=authorityRouteFixture(key),hash=key==='icnf'?'c':'d',proof=key==='icnf'?'b':'e';
 const evidence={fileName:'authority-routes-'+proof.repeat(64)+'.zip',sha256:proof.repeat(64),byteSize:120};
 return {schemaVersion:1,contract:'topomare.rockdev.authority-route-import.v1',snapshot:{...f.source.authorityRouteSnapshot,evidence:{url:previous.publicMapOrigin+'/maps/'+evidence.fileName,sha256:evidence.sha256,byteSize:120}},
  archive:{fileName:'authority-routes-'+hash.repeat(64)+'.pmtiles',sha256:hash.repeat(64),byteSize:500},evidence,
  bounds:{west:-9,south:39,east:-7,north:42},attribution:'Fixture authority',licenseUrl:'https://example.test/licence',implementationSha256:'f'.repeat(64),featureDropping:false};
}
const prepare=(prior:unknown,receipts:unknown[])=>prepareAuthorityRouteDeployment({previous:prior,receipts,generatedAt:'2026-10-15T13:00:00Z',deploymentId:'10000000-0000-4000-8000-000000000001'});
describe('authority route publication and old readers',()=>{
 it('binds every archive and original evidence, retains failed-source snapshots and projects v4/v5 safely',()=>{
  const first=prepare(previous,[receipt()]);expect(first.schemaVersion).toBe(7);expect(first.catalog.schemaVersion).toBe(6);
  expect(first.artifacts.slice(-2).map(a=>a.sourceId)).toEqual(['authority-routes-icnf','authority-routes-icnf:evidence']);
  for(const catalog of [mapCatalogV4(first.catalog),mapCatalogV5(first.catalog)])expect(catalog.sources.some(s=>String(s.role)==='AUTHORITY_ROUTES')).toBe(false);
  const second=prepare(first,[receipt('mirandela')]);expect(canonicalJson(second.catalog.sources.find(s=>s.sourceId==='authority-routes-icnf'))).toBe(canonicalJson(first.catalog.sources.find(s=>s.sourceId==='authority-routes-icnf')));
  expect(()=>validateNationalGeospatialDeployment(first)).not.toThrow();expect(()=>validateNationalGeospatialDeployment(second)).not.toThrow();
  expect(()=>prepare(first,[])).toThrow();
 });
 it('rejects evidence, check dates, source origins and receipts changed independently',()=>{
  const next=prepare(previous,[receipt()]);
  for(const change of [
    (v:typeof next)=>{v.artifacts=v.artifacts.filter(a=>!a.sourceId.endsWith(':evidence'));},
    (v:typeof next)=>{const s=v.catalog.sources.find(s=>s.role==='AUTHORITY_ROUTES')!;if(s.role==='AUTHORITY_ROUTES')s.authorityRouteSnapshot.checkedAt='2020-01-01T00:00:00Z';},
    (v:typeof next)=>{v.nationalDerivations.at(-1)!.outputs.pop();},
  ]){const copy=structuredClone(next);change(copy);expect(RockdevGeospatialDeploymentV7Schema.safeParse(copy).success).toBe(false);expect(()=>validateNationalGeospatialDeployment(copy)).toThrow();}
 });
});
