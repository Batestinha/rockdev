import {createHash} from 'node:crypto';
import {NavigationDatasetSchema,canonicalJson} from '@topomare/rockdev-contracts';
export function navigationDatasetFixture(){
  const sha=(value:Uint8Array)=>createHash('sha256').update(value).digest('hex');
  const entries=['config.json','locales/en-US.json','locales/pt-PT.json','0/003/000.gph','1/030/000.gph','2/300/000.gph']
    .map(path=>({path,bytes:Buffer.from(path.endsWith('.json')?canonicalJson({fixture:path}):'isolated graph inventory: '+path)}));
  const bytes=Buffer.concat(entries.map(entry=>entry.bytes)),digest=sha(bytes);
  const dataset=NavigationDatasetSchema.parse({schemaVersion:1,contract:'topomare.rockdev.navigation-dataset.v1',
    datasetId:'valhalla-fixture',engineVersion:'4.0.0',graphBuilderVersion:'3.9.1',graphBuilderImageDigest:'sha256:'+'b'.repeat(64),
    runtimeSha256:'c'.repeat(64),osmTimestamp:'2026-10-08T20:21:06Z',
    coverage:{west:-9.6,south:36.9,east:-6.1,north:42.2},graphBounds:{west:-10,south:36,east:-6,north:43},
    baseUrl:'https://rockdev.topomare.de/navigation/'+digest,
    bundle:{url:'https://rockdev.topomare.de/maps/navigation-'+digest+'.nav',sha256:digest,byteSize:bytes.length},
    assets:entries.map(entry=>({path:entry.path,byteSize:entry.bytes.length,sha256:sha(entry.bytes)}))});
  return {dataset,bytes,entries};
}
