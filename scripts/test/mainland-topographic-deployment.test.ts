import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {describe,expect,it} from 'vitest';
import {canonicalJson,RockdevGeospatialDeploymentV4Schema,RockdevGeospatialDeploymentV5Schema,RockdevMapCatalogV4Schema,coverageAtTile} from '@topomare/rockdev-contracts';
import {prepareMainlandTopographicDeployment,reviewedOrthophotoQuality,MAINLAND_TERRAIN_ID,MAINLAND_CONTOURS_ID} from '../prepare-mainland-topographic-deployment.js';
import {nationalCoverageSeed} from '../tests/national-map-catalog-fixture.js';
import {NationalTileService} from '@topomare/rockdev-map-delivery';
const sha=(value:unknown)=>createHash('sha256').update(canonicalJson(value)).digest('hex');
const previous=RockdevGeospatialDeploymentV4Schema.parse(JSON.parse(await readFile(new URL('../tests/discovery-geospatial-fixture.json',import.meta.url),'utf8')));
const dgt=nationalCoverageSeed()[0]!;
previous.catalog.sources.push({sourceId:'ortofotos',sourceVersion:previous.catalog.catalogVersion,title:'Orthophotos',role:'IMAGERY_BASEMAP',
  kind:'XYZ_RASTER',mosaic:true,coverage:previous.catalog.territory,minimumZoom:0,maximumZoom:22,defaultPriority:1000,tileSize:256,
  urlTemplate:previous.publicMapOrigin+'/api/v4/rockdev/map-tiles/ortofotos/'+previous.catalog.catalogVersion+'/{z}/{x}/{y}.png',
  attribution:dgt.attribution,rights:dgt.rights});
function receipt(){
  const basis={schemaVersion:1,contract:'topomare.rockdev.mainland-topographic-receipt.v1',algorithm:'DGT_MDT10_MAINLAND_DISPLAY_V1',
    builderImageDigest:'sha256:'+'c'.repeat(64),builderScriptSha256:'d'.repeat(64),
    source:{path:'/task/MDT10m2024_PTcontinente.tif',sha256:'c33bf1071e88aa91094ad0aa796503e88179adfd13fb951bed63be9c16cb848b',byteSize:3722518665},
    sourceQuality:{policy:{minimumHeightMetres:-200,maximumHeightMetres:2500,haloPixels:5,maximumMaskedPixels:100000,maximumMaskedPartsPerMillion:100},
      sourcePixels:28538*57792,validSourcePixels:10000000,outlierPixels:5,maskedPixels:144},
    coverage:[-9.6,36.9,-6.1,42.2],terrainZooms:[0,14],terrainPurpose:'VISUALIZATION',
    contourIntervals:[{minimumZoom:8,metres:100},{minimumZoom:11,metres:50},{minimumZoom:13,metres:10}],terrainTileCount:30000,contourFeatureCount:200000,
    outputs:[{fileName:'terrain.pmtiles',sha256:'a'.repeat(64),byteSize:1000},{fileName:'contours.pmtiles',sha256:'b'.repeat(64),byteSize:2000}],
    storage:{retainedBytes:10*1024**3,projectedPeakBytes:10*1024**3,reserveBytes:30*1024**3,otherLeaseBytes:0,freeBytes:80*1024**3},
    taskOwnedResources:['/task/output/terrain.pmtiles','/task/output/contours.pmtiles']};
  return {...basis,receiptSha256:sha(basis)};
}
function input(){return {previous:structuredClone(previous),receipt:receipt(),expectedBuilderScriptSha256:'d'.repeat(64),
  generatedAt:'2026-10-09T19:20:00.000Z',deploymentId:'10000000-0000-4000-8000-000000000009',environment:'STAGING' as const};}
describe('forward-only mainland display release',()=>{
  it('binds the tile URL to the new imagery revision when the previous catalogue has a different revision',async()=>{
    const data=input(),source=data.previous.catalog.sources.find(source=>source.sourceId==='ortofotos')!;
    if(source.kind!=='XYZ_RASTER')throw Error('Orthophoto fixture is not XYZ');
    source.sourceVersion='imagery-independent-revision';
    source.urlTemplate=data.previous.publicMapOrigin+'/api/v4/rockdev/map-tiles/ortofotos/'+source.sourceVersion+'/{z}/{x}/{y}.png?mode=normal';
    const next=prepareMainlandTopographicDeployment(data),updated=next.catalog.sources.find(source=>source.sourceId==='ortofotos')!;
    expect(updated).toMatchObject({sourceVersion:next.catalog.catalogVersion,
      urlTemplate:data.previous.publicMapOrigin+'/api/v4/rockdev/map-tiles/ortofotos/'+next.catalog.catalogVersion+'/{z}/{x}/{y}.png?mode=normal'});
    expect(source.sourceVersion).toBe('imagery-independent-revision');
    if(updated.kind!=='XYZ_RASTER')throw Error('Updated orthophoto is not XYZ');
    const url=new URL(updated.urlTemplate.replace('{z}','9').replace('{x}','243').replace('{y}','196'));
    const cached=Buffer.from('verified cached tile'),service=new NationalTileService(next.catalog,{get:async()=>cached,put:async()=>{}});
    expect((await service.browserTile('ortofotos',url.pathname.split('/')[6]!,9,243,196)).bytes).toEqual(cached);
    await expect(service.browserTile('ortofotos',source.sourceVersion,9,243,196)).rejects.toMatchObject({status:409,code:'source_revision_unavailable'});
  });
  it('rejects a pre-existing mismatch instead of publishing another broken imagery binding',()=>{
    const data=input(),source=data.previous.catalog.sources.find(source=>source.sourceId==='ortofotos')!;
    source.sourceVersion='does-not-match-the-url';
    expect(()=>prepareMainlandTopographicDeployment(data)).toThrow(/orthophoto.*revision/i);
  });
  it('adds geographically bounded, online-only RGB fallbacks without inventing a multi-year acquisition instant',()=>{
    const next=prepareMainlandTopographicDeployment(input()),sources=next.catalog.coverage;
    expect(sources.find(source=>source.sourceId==='dgt-ortofotos-2021')).toMatchObject({resolutionMetres:.25,datePrecision:'YEAR',
      rights:{viewAllowed:true,offlineAllowed:false,redistributionAllowed:false}});
    expect(sources.find(source=>source.sourceId==='dgt-ortofotos-2004-2006')).toMatchObject({resolutionMetres:.5,acquiredAt:null,datePrecision:'UNKNOWN',
      rights:{offlineAllowed:false,redistributionAllowed:false}});
    // Identical local XYZ samples from the service reliability investigation.
    expect(coverageAtTile(sources,17,62227,50352).map(source=>source.sourceId)).not.toContain('dgt-ortofotos-2021');
  });
  it('preserves V5 retirement evidence and links the forward manifest without resurrecting graphs',()=>{
    const data=input(),retired={artifactId:'retired-graph',sourceId:'retired-graph',fileName:'retired.pbf',sha256:'e'.repeat(64),byteSize:100,
      acquisitionUrl:data.previous.publicMapOrigin+'/acquisition/retired.pbf'};
    const v5=RockdevGeospatialDeploymentV5Schema.parse({...data.previous,schemaVersion:5,contract:'topomare.rockdev.geospatial-deployment.v5',
      catalog:{...data.previous.catalog,trailRoutingGraph:undefined},previousManifestSha256:'f'.repeat(64),retiredArtifacts:[retired],
      changedArtifactIds:[...data.previous.changedArtifactIds,retired.artifactId]});
    const next=prepareMainlandTopographicDeployment({...data,previous:v5});
    expect(next.schemaVersion).toBe(5);
    if(next.schemaVersion!==5)throw Error('V5 forward path lost');
    expect(next.previousManifestSha256).toBe(sha(v5));expect(next.retiredArtifacts).toEqual([retired]);
    expect(next.catalog.trailRoutingGraph).toBeUndefined();expect(next.changedArtifactIds).toContain(retired.artifactId);
  });
  it('preserves national/island and analytical bindings while adding two checksum-bound display archives',()=>{
    const next=prepareMainlandTopographicDeployment(input());
    expect(next.catalog.catalogVersion).not.toBe(previous.catalog.catalogVersion);
    for(const source of previous.catalog.sources.filter(source=>source.sourceId!=='ortofotos'))
      expect(next.catalog.sources.find(value=>value.sourceId===source.sourceId)).toEqual(source);
    expect(next.catalog.coverage.filter(source=>source.territory!=='MAINLAND')).toEqual(previous.catalog.coverage.filter(source=>source.territory!=='MAINLAND'));
    const terrain=next.catalog.sources.find(source=>source.sourceId===MAINLAND_TERRAIN_ID)!;
    expect(terrain).toMatchObject({terrainPurpose:'VISUALIZATION',terrainModel:'DTM',nativeResolutionMetres:10,maximumZoom:14,rights:{analysisAllowed:false}});
    expect(next.changedArtifactIds).toEqual([MAINLAND_TERRAIN_ID,MAINLAND_CONTOURS_ID]);
    expect(next.artifacts.slice(-2).every(artifact=>artifact.fileName.includes(artifact.sha256))).toBe(true);
    expect(next.catalog.coverage.find(source=>source.sourceId===MAINLAND_TERRAIN_ID+':mainland')?.detectorEligible).toBe(false);
    expect(next.nationalDerivations.at(-1)?.receiptSha256).toBe(sha(next.nationalDerivations.at(-1)?.receipt));
    const changed=structuredClone(next.catalog),dem=changed.sources.find(source=>source.sourceId===MAINLAND_TERRAIN_ID)!;
    if(dem.kind==='RASTER_DEM_PMTILES')dem.terrainPurpose='BOTH';
    expect(RockdevMapCatalogV4Schema.safeParse(changed).success).toBe(false);
  });
  it('corrects only the reviewed 2018 RGB metadata and gives it a new immutable version',()=>{
    const data=input(),original={...nationalCoverageSeed()[0]!,sourceId:'dgt-ortofotos-2018-overview',sourceVersion:'2018-rgb-wms-v1',
      resolutionMetres:null,acquiredAt:'2018-01-01T00:00:00.000Z',online:{...nationalCoverageSeed()[0]!.online!,baseUrl:'https://cartografia.dgterritorio.gov.pt/ortos2018/service',layers:'Ortos2018-RGB'}};
    data.previous.catalog.coverage.push(original);
    const next=prepareMainlandTopographicDeployment(data),corrected=next.catalog.coverage.find(source=>source.sourceId===original.sourceId)!;
    expect(corrected.resolutionMetres).toBe(.25);expect(corrected.sourceVersion).toBe('2018-rgb-wms-gsd25cm-v2');
    expect(original.resolutionMetres).toBeNull();
    original.online.layers='Ortos2018-IRG';expect(()=>reviewedOrthophotoQuality(data.previous.catalog)).toThrow(/binding changed/);
  });
  it('rejects altered output, unreviewed script, duplicate output, island extent and storage overflow',()=>{
    for(const change of [
      (data:ReturnType<typeof input>)=>{data.receipt.outputs[0]!.sha256='e'.repeat(64);},
      (data:ReturnType<typeof input>)=>{data.expectedBuilderScriptSha256='e'.repeat(64);},
      (data:ReturnType<typeof input>)=>{data.receipt.outputs[1]!.fileName='terrain.pmtiles';},
      (data:ReturnType<typeof input>)=>{data.receipt.coverage[0]=-32;},
      (data:ReturnType<typeof input>)=>{data.receipt.storage.retainedBytes=101*1000**3;},
      (data:ReturnType<typeof input>)=>{data.receipt.sourceQuality.maskedPixels=100001;},
    ]){const data=input();change(data);expect(()=>prepareMainlandTopographicDeployment(data)).toThrow();}
    const next=prepareMainlandTopographicDeployment(input());expect(()=>prepareMainlandTopographicDeployment({...input(),previous:next})).toThrow(/overwrite/);
  });
});
