import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {describe,expect,it} from 'vitest';
import {canonicalJson,RockdevGeospatialDeploymentV5Schema} from '@topomare/rockdev-contracts';
import {prepareOrthophotoCatalogRepair} from '../prepare-orthophoto-catalog-repair.js';
import {assertOrthophotoMosaicBindings} from '../lib/orthophoto-mosaic-binding.js';
import {nationalCoverageSeed} from '../tests/national-map-catalog-fixture.js';
const sha=(value:unknown)=>createHash('sha256').update(canonicalJson(value)).digest('hex');
const fixture=JSON.parse(await readFile(new URL('../tests/discovery-geospatial-fixture.json',import.meta.url),'utf8'));
function input(){
  const data=structuredClone(fixture),dgt=nationalCoverageSeed()[0]!;
  const previous=RockdevGeospatialDeploymentV5Schema.parse({...data,schemaVersion:5,contract:'topomare.rockdev.geospatial-deployment.v5',
    previousManifestSha256:'f'.repeat(64),retiredArtifacts:[{artifactId:'retired-graph',sourceId:'retired-graph',fileName:'retired.pbf',
      sha256:'e'.repeat(64),byteSize:100,acquisitionUrl:data.publicMapOrigin+'/acquisition/retired.pbf'}],
    changedArtifactIds:[...data.changedArtifactIds,'retired-graph'],catalog:{...data.catalog,trailRoutingGraph:undefined,
      sources:[...data.catalog.sources,{sourceId:'ortofotos',sourceVersion:'imagery-new',title:'Orthophotos',role:'IMAGERY_BASEMAP',
        kind:'XYZ_RASTER',mosaic:true,coverage:data.catalog.territory,minimumZoom:0,maximumZoom:22,defaultPriority:1000,tileSize:256,
        urlTemplate:data.publicMapOrigin+'/api/v4/rockdev/map-tiles/ortofotos/imagery-old/{z}/{x}/{y}.png?mode=normal',
        attribution:dgt.attribution,rights:dgt.rights}]}});
  return {previous,expectedManifestSha256:sha(previous),expectedSourceRevision:'imagery-new',expectedUrlRevision:'imagery-old',
    generatedAt:'2026-10-10T02:40:00.000Z',deploymentId:'10000000-0000-4000-8000-000000000010'};
}
describe('forward-only orthophoto URL repair',()=>{
  it('publishes a fresh bound identity and preserves all coverage, archives, evidence and retirement records',()=>{
    const data=input(),original=structuredClone(data.previous),next=prepareOrthophotoCatalogRepair(data);
    expect(data.previous).toEqual(original);expect(next.catalog.catalogVersion).not.toBe(original.catalog.catalogVersion);
    expect(next.previousCatalogVersion).toBe(original.catalog.catalogVersion);expect(next.previousManifestSha256).toBe(sha(original));
    expect(next.catalog.sources.find(source=>source.sourceId==='ortofotos')).toMatchObject({sourceVersion:next.catalog.catalogVersion,
      urlTemplate:original.publicMapOrigin+'/api/v4/rockdev/map-tiles/ortofotos/'+next.catalog.catalogVersion+'/{z}/{x}/{y}.png?mode=normal'});
    expect(()=>assertOrthophotoMosaicBindings(next.catalog)).not.toThrow();
    expect(next.catalog.sources.filter(source=>source.sourceId!=='ortofotos')).toEqual(original.catalog.sources.filter(source=>source.sourceId!=='ortofotos'));
    expect(next.catalog.coverage).toEqual(original.catalog.coverage);
    for(const key of ['artifacts','retiredArtifacts','derivationReceipts','nationalDerivations'] as const)expect(next[key]).toEqual(original[key]);
    expect(next.changedCatalogIds).toEqual(['ortofotos']);expect(next.changedArtifactIds).toEqual(['retired-graph']);
  });
  it('requires the exact reviewed manifest, source and stale URL identities',()=>{
    for(const change of [
      (data:ReturnType<typeof input>)=>{data.expectedManifestSha256='0'.repeat(64);},
      (data:ReturnType<typeof input>)=>{data.expectedSourceRevision='different';},
      (data:ReturnType<typeof input>)=>{data.expectedUrlRevision='different';},
      (data:ReturnType<typeof input>)=>{data.expectedUrlRevision=data.expectedSourceRevision;},
      (data:ReturnType<typeof input>)=>{data.previous.catalog.catalogVersion+='-tampered';},
    ]){const data=input();change(data);expect(()=>prepareOrthophotoCatalogRepair(data)).toThrow();}
  });
  it('does not repair an external endpoint or silently repeat an already completed repair',()=>{
    const data=input(),next=prepareOrthophotoCatalogRepair(data);
    expect(()=>prepareOrthophotoCatalogRepair({...data,previous:next,expectedManifestSha256:sha(next)})).toThrow();
    const source=data.previous.catalog.sources.find(source=>source.sourceId==='ortofotos')!;
    if(source.kind!=='XYZ_RASTER')throw Error('Fixture lacks XYZ');
    source.urlTemplate=source.urlTemplate.replace(data.previous.publicMapOrigin,'https://external.example');data.expectedManifestSha256=sha(data.previous);
    expect(()=>prepareOrthophotoCatalogRepair(data)).toThrow(/URL revision/);
  });
});
