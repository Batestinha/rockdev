import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {describe,expect,it} from 'vitest';
import {canonicalJson,RockdevGeospatialDeploymentV5Schema,RockdevGeospatialDeploymentV6Schema,RockdevGeospatialDeploymentV7Schema,
  mapCatalogV4,RockdevMapCatalogV4Schema} from '@topomare/rockdev-contracts';
import {prepareOutdoorDeployment} from '../prepare-outdoor-deployment.js';
import {replaceRefreshArchive} from '../lib/refresh-map-manifest.js';
import {navigationDatasetFixture} from '../tests/navigation-dataset-fixture.js';
const sha=(value:unknown)=>createHash('sha256').update(canonicalJson(value)).digest('hex');
const fixture=JSON.parse(await readFile(new URL('../tests/discovery-geospatial-fixture.json',import.meta.url),'utf8'));
const retired=fixture.artifacts.filter((a:{fileName:string})=>a.fileName.endsWith('.pbf'));
const previous=RockdevGeospatialDeploymentV5Schema.parse({...fixture,schemaVersion:5,contract:'topomare.rockdev.geospatial-deployment.v5',
  catalog:{...fixture.catalog,trailRoutingGraph:undefined},previousManifestSha256:'f'.repeat(64),retiredArtifacts:retired,
  artifacts:fixture.artifacts.filter((a:{fileName:string})=>!a.fileName.endsWith('.pbf')),
  changedArtifactIds:retired.map((a:{artifactId:string})=>a.artifactId)});
function input(){
  const {dataset}=navigationDatasetFixture();
  const outdoorReceipt={schemaVersion:1,contract:'topomare.rockdev.outdoor-display-build.v1',
    source:{schemaVersion:1,contract:'topomare.rockdev.outdoor-extraction.v1',sourceSha256:'a'.repeat(64),sourceByteSize:100,
      snapshotAt:dataset.osmTimestamp,featureSha256:'b'.repeat(64),featureByteSize:200,implementationSha256:'c'.repeat(64),
      sourceUrl:'https://download.geofabrik.de/europe/portugal-261008.osm.pbf',license:'ODbL-1.0',attribution:'OpenStreetMap contributors',counts:{points:10}},
    classification:{features:10,counts:{pois:10},byteSize:200},archive:{fileName:'outdoor-'+'d'.repeat(64)+'.pmtiles',sha256:'d'.repeat(64),byteSize:100},
    minimumZoom:6,maximumZoom:16,featureDropping:false,implementationSha256:'e'.repeat(64),classifierSha256:'f'.repeat(64),labelPointSha256:'a'.repeat(64),
    tippecanoe:{version:'2.79.0',sourceCommit:'68ab8dcc229f95b8b25877697d5e8d66783af503',binarySha256:'b'.repeat(64)}};
  const navigationReceipt={schemaVersion:1,contract:'topomare.rockdev.navigation-build.v1',dataset,osmSha256:'a'.repeat(64),
    nativeConfigSha256:'c'.repeat(64),implementationSha256:'d'.repeat(64),selection:'COMPLETE_GRAPH_ALL_HIERARCHY_LEVELS'};
  return {previous:structuredClone(previous),outdoorReceipt,navigationReceipt,generatedAt:'2026-10-11T23:00:00Z',
    deploymentId:'10000000-0000-4000-8000-000000000010',environment:'STAGING' as const};
}
describe('outdoor and routing publication',()=>{
  it('refreshes basemap coverage bindings and keeps build metadata out of the artifact inventory',()=>{
    const before=prepareOutdoorDeployment(input()),old=before.artifacts.find(a=>a.sourceId==='portugal-vector')!;
    const archive={fileName:'portugal-updated.pmtiles',sha256:'1'.repeat(64),byteSize:200,sourceVersion:'protomaps-updated'};
    const next=replaceRefreshArchive({previous:before,sourceId:'portugal-vector',archive,sourceVersion:archive.sourceVersion,at:'2026-10-23T00:00:00Z',receipt:{source:'fixture'}});
    expect(next.artifacts.find(a=>a.sourceId==='portugal-vector')).not.toHaveProperty('sourceVersion');
    expect(next.retiredArtifacts).toContainEqual(old);expect(next.previousManifestSha256).toBe(sha(before));
    expect(next.catalog.coverage.flatMap(c=>c.hosted).some(h=>h.archiveSha256===old.sha256)).toBe(false);
    expect(next.catalog.coverage.filter(c=>c.sourceId.startsWith('portugal-vector')).every(c=>c.hosted.every(h=>h.archiveSha256===archive.sha256))).toBe(true);
  });
  it('replaces a current v7 map and router together while retaining previous offline artifacts',()=>{
    const first=prepareOutdoorDeployment(input());
    const current=RockdevGeospatialDeploymentV7Schema.parse({...first,schemaVersion:7,contract:'topomare.rockdev.geospatial-deployment.v7',
      catalog:{...first.catalog,schemaVersion:6,contract:'topomare.rockdev.map-catalog.v6'}});
    const nextInput=input(),timestamp='2026-10-16T20:21:06Z';
    nextInput.outdoorReceipt.source.sourceSha256='1'.repeat(64);nextInput.outdoorReceipt.source.snapshotAt=timestamp;
    nextInput.outdoorReceipt.archive={fileName:'outdoor-'+'2'.repeat(64)+'.pmtiles',sha256:'2'.repeat(64),byteSize:100};
    nextInput.navigationReceipt.osmSha256='1'.repeat(64);
    Object.assign(nextInput.navigationReceipt.dataset,{datasetId:'valhalla-refreshed',osmTimestamp:timestamp,
      baseUrl:'https://rockdev.topomare.de/navigation/'+'3'.repeat(64),bundle:{...nextInput.navigationReceipt.dataset.bundle,sha256:'3'.repeat(64),url:'https://rockdev.topomare.de/maps/navigation-'+'3'.repeat(64)+'.nav'}});
    const refreshed=prepareOutdoorDeployment({...nextInput,previous:current});
    expect(refreshed.schemaVersion).toBe(7);expect(refreshed.catalog.schemaVersion).toBe(6);
    expect(refreshed.catalog.navigationDatasets[0]!.osmTimestamp).toBe(timestamp);
    expect(refreshed.retiredArtifacts.map(a=>a.fileName)).toContain(current.artifacts.find(a=>a.fileName.endsWith('.nav'))!.fileName);
    expect(refreshed.nationalDerivations.filter(d=>d.kind==='VALHALLA_NAVIGATION')).toHaveLength(2);
    expect(refreshed.previousManifestSha256).toBe(sha(current));
  });
  it('preserves retired graphs and analytical data while binding separate display and navigation outputs',()=>{
    const next=prepareOutdoorDeployment(input());
    expect(next.schemaVersion).toBe(6);expect(next.catalog.schemaVersion).toBe(5);
    expect(next.previousManifestSha256).toBe(sha(previous));expect(next.retiredArtifacts).toEqual(retired);
    expect(next.catalog.coverage).toEqual(previous.catalog.coverage);
    expect(next.catalog.sources.find(s=>s.sourceId==='portugal-outdoor-detail')).toMatchObject({rights:{analysisAllowed:false}});
    expect(next.artifacts.slice(-2).map(a=>a.fileName.split('.').at(-1))).toEqual(['pmtiles','nav']);
    const legacy=mapCatalogV4(next.catalog);
    expect(RockdevMapCatalogV4Schema.safeParse(legacy).success).toBe(true);
    expect(legacy.sources.some(s=>'outdoorContract' in s)).toBe(false);expect(legacy).not.toHaveProperty('navigationDatasets');
  });
  it('rejects mismatched snapshots and catalogs altered independently of their build receipt',()=>{
    const mismatch=input();mismatch.navigationReceipt.osmSha256='e'.repeat(64);
    expect(()=>prepareOutdoorDeployment(mismatch)).toThrow(/snapshot/);
    const next=prepareOutdoorDeployment(input());
    for(const change of [
      (value:typeof next)=>{value.catalog.navigationDatasets[0]!.assets[0]!.sha256='e'.repeat(64);},
      (value:typeof next)=>{const s=value.catalog.sources.find(s=>'outdoorContract' in s)!;if('osmTimestamp' in s)s.osmTimestamp='2026-10-09T20:21:06Z';},
      (value:typeof next)=>{value.artifacts.at(-1)!.byteSize++;},
      (value:typeof next)=>{value.nationalDerivations.at(-1)!.outputs[0]!.sha256='e'.repeat(64);},
    ]){const altered=structuredClone(next);change(altered);expect(RockdevGeospatialDeploymentV6Schema.safeParse(altered).success).toBe(false);}
  });
});
