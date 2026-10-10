import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {canonicalJson,IsoDateTimeSchema,RockdevGeospatialDeploymentV5Schema,Sha256Schema,UuidSchema} from '@topomare/rockdev-contracts';
import {readGeospatialDeploymentManifest} from './publish-geospatial-map-data.js';
import {assertOrthophotoMosaicBindings,reviseOrthophotoMosaicSources} from './lib/orthophoto-mosaic-binding.js';

const sha=(value:unknown)=>createHash('sha256').update(canonicalJson(value)).digest('hex');

/** Deliberate, compare-and-swap repair; never silently reinterpret a retained URL. */
export function prepareOrthophotoCatalogRepair(input:{previous:unknown;expectedManifestSha256:string;
  expectedSourceRevision:string;expectedUrlRevision:string;generatedAt:string;deploymentId:string}) {
  const previous=RockdevGeospatialDeploymentV5Schema.parse(input.previous);
  Sha256Schema.parse(input.expectedManifestSha256);IsoDateTimeSchema.parse(input.generatedAt);UuidSchema.parse(input.deploymentId);
  if(sha(previous)!==input.expectedManifestSha256)throw Error('Previous manifest digest differs');
  if(input.expectedSourceRevision===input.expectedUrlRevision)throw Error('Repair requires an explicit mismatched orthophoto revision');
  const source=previous.catalog.sources.find(source=>source.sourceId==='ortofotos');
  if(!source||source.kind!=='XYZ_RASTER'||!('mosaic' in source)||!source.mosaic||source.sourceVersion!==input.expectedSourceRevision)
    throw Error('Expected orthophoto source revision differs');
  const url=new URL(source.urlTemplate),oldPath=`/api/v4/rockdev/map-tiles/ortofotos/${input.expectedUrlRevision}/{z}/{x}/{y}.png`;
  if(url.origin!==previous.publicMapOrigin||url.pathname!==encodeURI(oldPath)||!source.urlTemplate.includes(oldPath))
    throw Error('Expected stale orthophoto URL revision differs');
  const catalogVersion='orthophoto-url-'+sha({policy:'EXACT_MOSAIC_URL_BINDING_V1',previousManifestSha256:input.expectedManifestSha256,
    expectedSourceRevision:input.expectedSourceRevision,expectedUrlRevision:input.expectedUrlRevision}).slice(0,32);
  const corrected={...previous.catalog,sources:previous.catalog.sources.map(item=>item===source?{...source,
    urlTemplate:source.urlTemplate.replace(oldPath,oldPath.replace('/'+input.expectedUrlRevision+'/', '/'+source.sourceVersion+'/'))}:item)};
  const catalog={...corrected,catalogVersion,generatedAt:input.generatedAt,sources:reviseOrthophotoMosaicSources(corrected,catalogVersion)};
  assertOrthophotoMosaicBindings(catalog);
  return RockdevGeospatialDeploymentV5Schema.parse({...previous,deploymentId:input.deploymentId,generatedAt:input.generatedAt,
    previousCatalogVersion:previous.catalog.catalogVersion,previousManifestSha256:input.expectedManifestSha256,catalog,
    changedCatalogIds:['ortofotos'],changedArtifactIds:previous.retiredArtifacts.map(artifact=>artifact.artifactId)});
}

async function main(){
  const args=process.argv.slice(2),keys=['--previous-manifest','--expected-sha256','--expected-source-revision','--expected-url-revision','--output'];
  if(args.length!==keys.length*2||keys.some((key,index)=>args[index*2]!==key))throw Error('Use '+keys.join(' <value> ')+' <value>');
  const previous=await readGeospatialDeploymentManifest(args[1]!);
  const manifest=prepareOrthophotoCatalogRepair({previous,expectedManifestSha256:args[3]!,expectedSourceRevision:args[5]!,
    expectedUrlRevision:args[7]!,generatedAt:new Date().toISOString(),deploymentId:randomUUID()});
  const path=args[9]!;if(!isAbsolute(path)||resolve(path)!==path)throw Error('Explicit immutable manifest output required');
  const output=await open(path,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{await output.writeFile(canonicalJson(manifest)+'\n');await output.sync();}finally{await output.close();}
  console.log(JSON.stringify({manifest:path,catalogVersion:manifest.catalog.catalogVersion,activated:false,artifactsUnchanged:true}));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))void main().catch(error=>{
  console.error(error instanceof Error?error.message:'Orthophoto catalogue repair failed');process.exitCode=1;
});
