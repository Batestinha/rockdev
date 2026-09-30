import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {canonicalJson,RockdevGeospatialDeploymentV4Schema,RockdevGeospatialDeploymentV5Schema,
  type RockdevGeospatialDeploymentV4} from '@topomare/rockdev-contracts';

const sha=(value:unknown)=>createHash('sha256').update(canonicalJson(value)).digest('hex');
export function prepareTrailRoutingRetirement(beforeInput:unknown,generatedAt=new Date().toISOString()){
  const before=RockdevGeospatialDeploymentV4Schema.parse(beforeInput);
  const graph=before.catalog.trailRoutingGraph;
  if(!graph)throw Error('The previous signed deployment has no graph to retire');
  const ids=graph.contract==='topomare.rockdev.trail-routing-graph.v2'
    ?new Set(graph.shards.map(shard=>shard.shardId)):new Set(['arrabida-trail-routing']);
  const retiredArtifacts=before.artifacts.filter(artifact=>ids.has(artifact.sourceId));
  if(retiredArtifacts.length!==ids.size)throw Error('Every retired graph shard needs an exact artifact binding');
  const catalog={...before.catalog,catalogVersion:`national-no-routing-${sha({previous:before.catalog.catalogVersion,retiredArtifacts}).slice(0,24)}`,
    generatedAt};
  delete catalog.trailRoutingGraph;
  const trailIds=catalog.sources.filter(source=>source.role==='TRAIL_OVERLAY').map(source=>source.sourceId);
  if(!trailIds.length)throw Error('The trail display layer must remain in the catalog');
  const result={...before,schemaVersion:5,contract:'topomare.rockdev.geospatial-deployment.v5',
    deploymentId:randomUUID(),generatedAt,previousCatalogVersion:before.catalog.catalogVersion,
    previousManifestSha256:sha(before),retiredArtifacts,
    changedCatalogIds:trailIds,changedArtifactIds:retiredArtifacts.map(artifact=>artifact.artifactId),
    catalog,artifacts:before.artifacts.filter(artifact=>!ids.has(artifact.sourceId))};
  return RockdevGeospatialDeploymentV5Schema.parse(result);
}
async function main(){
  if(process.argv.length!==6||process.argv[2]!=='--before'||process.argv[4]!=='--output')
    throw Error('usage: prepare-trail-routing-retirement.ts --before /absolute/signed-manifest.json --output /absolute/new-manifest.json');
  const beforePath=process.argv[3]!,outputPath=process.argv[5]!;
  if(![beforePath,outputPath].every(path=>isAbsolute(path)&&resolve(path)===path))throw Error('Normalized absolute paths required');
  const input=await open(beforePath,constants.O_RDONLY|constants.O_NOFOLLOW);
  let previous:RockdevGeospatialDeploymentV4;
  try{const stat=await input.stat();if(!stat.isFile()||stat.size<2||stat.size>8*1024**2)throw Error('Previous signed manifest exceeds its bound');
    previous=RockdevGeospatialDeploymentV4Schema.parse(JSON.parse(await input.readFile('utf8')));
  }finally{await input.close();}
  const result=prepareTrailRoutingRetirement(previous);
  const output=await open(outputPath,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{await output.writeFile(canonicalJson(result)+'\n');await output.sync();}finally{await output.close();}
  console.log(JSON.stringify({catalogVersion:result.catalog.catalogVersion,retiredArtifactCount:result.retiredArtifacts.length,
    previousManifestSha256:result.previousManifestSha256}));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))void main().catch(error=>{console.error(error instanceof Error?error.message:'retirement preparation failed');process.exitCode=1;});
