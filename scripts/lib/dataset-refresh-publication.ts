import {randomUUID,createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,writeFile,open,copyFile,link,unlink} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import type pg from 'pg';
import {z} from 'zod';
import {canonicalJson,ApproachNetworkManifestSchema,GeologyDataReleaseSchema} from '@topomare/rockdev-contracts';
import {RockdevGeospatialDeploymentManifestSchema} from '../publish-geospatial-map-data.js';
import {prepareOutdoorDeployment,OutdoorBuildReceiptSchema,NavigationBuildReceiptSchema} from '../prepare-outdoor-deployment.js';
import {prepareAuthorityRouteDeployment} from '../prepare-authority-route-deployment.js';
import {activateGeographicSnapshot} from '../activate-geographic-snapshot.js';
import {importGeologyDataRelease,activateGeologyDataRelease} from '../../services/api/src/rockdev/published-geology-service.js';
import {DiscoveryArtifactStore} from '../../services/api/src/rockdev/discovery-artifact-store.js';
import {replaceRefreshArchive} from './refresh-map-manifest.js';
import {boundedJson} from './dataset-refresh-providers.js';
import {fileBinding} from './dataset-refresh-pipeline.js';
import {recordDatasetPublication,type BuildClaim} from './dataset-refresh-state.js';
import {stagePathPromotions} from './path-promotion-refresh.js';
const sha=(v:unknown)=>createHash('sha256').update(canonicalJson(v)).digest('hex');
const Archive=z.object({fileName:z.string().regex(/^[a-z0-9-]+\.pmtiles$/u),sha256:z.string().regex(/^[a-f0-9]{64}$/u),byteSize:z.number().int().positive(),sourceVersion:z.string().optional()}).strict();
async function save(path:string,value:unknown){await writeFile(path,canonicalJson(value)+'\n',{flag:'wx',mode:0o600});}
export async function retainRefreshFile(source:string,destination:string,expected:{sha256:string;byteSize:number}){
  const actual=await fileBinding(source,64*1024**3);if(actual.sha256!==expected.sha256||actual.byteSize!==expected.byteSize)throw Error('Refresh artifact does not match its receipt');
  await mkdir(dirname(destination),{recursive:true,mode:0o750});const temporary=destination+'.refresh-'+randomUUID();
  try{await copyFile(source,temporary,constants.COPYFILE_EXCL);
    const fd=await open(temporary,'r');try{await fd.sync();}finally{await fd.close();}
    try{await link(temporary,destination);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;
      const retained=await fileBinding(destination,64*1024**3);if(retained.sha256!==actual.sha256||retained.byteSize!==actual.byteSize)throw Error('Retained refresh artifact differs');}
  }finally{await unlink(temporary).catch(e=>{if(e.code!=='ENOENT')throw e;});}
}
export async function prepareDatasetPublication(pool:pg.Pool,claim:BuildClaim,root:string,rawPrevious:unknown){
  if(claim.stage!=='publish')throw Error('Dataset build is incomplete');
  const schedule=(await pool.query('SELECT observed_fingerprint FROM rockdev.dataset_refresh_schedules WHERE key=$1',[claim.key])).rows[0];
  if(schedule?.observed_fingerprint!==claim.fingerprint)throw Error('A newer source observation superseded this candidate');
  const previous=RockdevGeospatialDeploymentManifestSchema.parse(rawPrevious),id=randomUUID(),directory=join(root,'publications',id),work=join(root,'versions',claim.versionId);
  await mkdir(join(directory,'archives'),{recursive:true,mode:0o700});
  let manifest:unknown=previous,sourcePublishedAt:string|null=null;const at=new Date().toISOString();
  const paths=new Map<string,string>(),activation:Record<string,unknown>={},rollback:Record<string,unknown>={};
  if(claim.key==='osm-portugal'){
    const outdoor=OutdoorBuildReceiptSchema.parse(await boundedJson(join(work,'outdoor','outdoor-receipt.json'))),
      navigation=NavigationBuildReceiptSchema.parse(await boundedJson(join(work,'navigation','navigation-receipt.json'),2*1024**2));
    sourcePublishedAt=outdoor.source.snapshotAt;
    for(const [expected,path] of [[outdoor.source.implementationSha256,'../extract-outdoor-features.py'],
      [outdoor.implementationSha256,'../build-outdoor-display.ts'],[outdoor.classifierSha256,'../../packages/contracts/src/outdoor-features.ts'],
      [outdoor.labelPointSha256,'./outdoor-label-point.ts'],[navigation.implementationSha256,'../build-navigation-bundle.ts'],
      ...(outdoor.labelPolicySha256?[[outdoor.labelPolicySha256,'../../packages/contracts/src/osm-label-policy.ts']]:[])]){
      if(expected!==(await fileBinding(new URL(path!,import.meta.url).pathname)).sha256)throw Error('Prepared OSM data uses a different implementation');
    }
    manifest=prepareOutdoorDeployment({previous,outdoorReceipt:outdoor,navigationReceipt:navigation,generatedAt:at,deploymentId:id,environment:'PRODUCTION'});
    const trails=Archive.parse(await boundedJson(join(work,'trails','archive.json'))),trailReceipt=z.record(z.unknown()).parse(await boundedJson(join(work,'trails','receipt.json')));
    if(trailReceipt.inputSha256!==outdoor.source.sourceSha256||trailReceipt.sourceSnapshot!==outdoor.source.snapshotAt)throw Error('Trails and outdoor map use different OSM snapshots');
    manifest=replaceRefreshArchive({previous:manifest,base:previous,sourceId:'portugal-trails',archive:trails,sourceVersion:String(trailReceipt.renderVersion),
      sourceSnapshot:outdoor.source.snapshotAt,at,receipt:trailReceipt});
    paths.set(outdoor.archive.fileName,join(work,'outdoor',outdoor.archive.fileName));paths.set(trails.fileName,join(work,'trails',trails.fileName));
    const navFile='navigation-'+navigation.dataset.bundle.sha256+'.nav';paths.set(navFile,join(work,'navigation',navFile));
    const ready=(await pool.query(`SELECT snapshot_id,coverage FROM rockdev.geographic_search_snapshots WHERE source_sha256=$1 AND coverage->>'state'='READY' ORDER BY created_at DESC LIMIT 1`,[outdoor.source.sourceSha256])).rows[0];
    const current=(await pool.query('SELECT snapshot_id,source_sha256 FROM rockdev.geographic_search_snapshots WHERE active')).rows[0];
    const approach=(await pool.query(`SELECT s.network_release_id,r.manifest FROM rockdev.shared_approach_runtime_state s
      JOIN rockdev.approach_network_releases r ON r.release_id=s.network_release_id WHERE s.singleton`)).rows[0];
    if(!ready||!current||!approach?.network_release_id)throw Error('Matching current and prepared geographic/approach versions are required');
    const previousApproach=ApproachNetworkManifestSchema.parse(approach.manifest);
    if(ready.coverage.classifierSha256!==(await fileBinding(new URL('../import-geographic-search.ts',import.meta.url).pathname)).sha256||
      ready.coverage.receipt.implementationSha256!==(await fileBinding(new URL('../extract-geographic-search.py',import.meta.url).pathname)).sha256)
      throw Error('Prepared geographic snapshot uses a different implementation');
    activation.geographic={snapshotId:ready.snapshot_id,sourceSha256:outdoor.source.sourceSha256,expectedPreviousSnapshotId:current.snapshot_id,
      approachReleaseId:'osm-pedestrian-'+outdoor.source.sourceSha256.slice(0,24)+'-v1'};
    rollback.geographic={snapshotId:current.snapshot_id,sourceSha256:current.source_sha256,expectedPreviousSnapshotId:ready.snapshot_id,
      approachReleaseId:approach.network_release_id,approachSourceSha256:previousApproach.source.sha256};
  }else if(claim.key.startsWith('routes-')){
    const source=z.string().parse(claim.checkpoint.artifactDirectory),receipt=z.record(z.any()).parse(await boundedJson(join(source,'receipt.json')));
    if(receipt.implementationSha256!==(await fileBinding(new URL('../import-authority-routes.py',import.meta.url).pathname)).sha256)throw Error('Authority importer implementation changed');
    manifest=prepareAuthorityRouteDeployment({previous,receipts:[receipt],generatedAt:at,deploymentId:id});
    for(const item of [receipt.archive,receipt.evidence])paths.set(item.fileName,join(source,item.fileName));
  }else if(claim.key==='protomaps'){
    const archive=Archive.parse(await boundedJson(join(work,'archive.json')));
    manifest=replaceRefreshArchive({previous,sourceId:'portugal-vector',archive,sourceVersion:archive.sourceVersion!,at,receipt:claim.evidence});
    paths.set(archive.fileName,join(work,archive.fileName));
  }else if(claim.key==='geology'){
    const source=z.string().parse(claim.checkpoint.artifactDirectory),release=GeologyDataReleaseSchema.parse(await boundedJson(join(source,'release.json')));
    activation.geologyId=release.id;activation.geologyDirectory=source;
    const current=(await pool.query('SELECT release_id FROM rockdev.geology_data_activations ORDER BY sequence DESC LIMIT 1')).rows[0];
    if(!current?.release_id)throw Error('An existing geology activation is required for matched rollback');
    rollback.geologyId=current.release_id;
  }else if(!['orthophotos','lidar'].includes(claim.key))throw Error('Unknown dataset publication');
  const next=RockdevGeospatialDeploymentManifestSchema.parse(manifest);
  for(const a of next.artifacts){const source=paths.get(a.fileName);if(source)await retainRefreshFile(source,join(directory,'archives',a.fileName),a);}
  const plan={schemaVersion:1,id,versionId:claim.versionId,key:claim.key,createdAt:at,
    previousManifestSha256:sha(previous),nextManifestSha256:sha(next),mapChanged:next.catalog.catalogVersion!==previous.catalog.catalogVersion,
    catalogVersion:next.catalog.catalogVersion,activation,rollback,sourcePublishedAt,imported:claim.checkpoint.imported!==false};
  await save(join(directory,'previous-manifest.json'),previous);await save(join(directory,'manifest.json'),next);await save(join(directory,'publication.json'),plan);
  const owned=await pool.query(`UPDATE rockdev.dataset_refresh_jobs SET state='PUBLISHING',checkpoint=checkpoint||jsonb_build_object('publicationId',$3::text)
    WHERE version_id=$1 AND claim_token=$2 AND claim_until>clock_timestamp()`,[claim.versionId,claim.token,id]);
  if(!owned.rowCount)throw Error('Publication preparation lease expired');
  return plan;
}
export async function stageDatasetPublication(pool:pg.Pool,claim:BuildClaim,root:string,publicationId:string){
  const directory=join(root,'publications',z.string().uuid().parse(publicationId)),plan=z.record(z.any()).parse(await boundedJson(join(directory,'publication.json')));
  if(plan.versionId!==claim.versionId)throw Error('Publication belongs to another candidate');
  const mapRoot=process.env.ROCKDEV_MAP_DATA_ROOT!,work=join(root,'versions',claim.versionId),manifest=RockdevGeospatialDeploymentManifestSchema.parse(await boundedJson(join(directory,'manifest.json'),8*1024**2));
  if(sha(manifest)!==plan.nextManifestSha256)throw Error('Prepared catalog was altered');
  for(const a of manifest.artifacts){if(!plan.mapChanged||!manifest.changedArtifactIds.includes(a.artifactId))continue;
    await retainRefreshFile(join(directory,'archives',a.fileName),join(mapRoot,a.fileName),a);}
  if(claim.key==='osm-portugal'){
    const id=z.string().parse(plan.activation.geographic.approachReleaseId),source=join(work,'approach-map'),prefix=join('approach-network',id);
    const network=ApproachNetworkManifestSchema.parse(await boundedJson(join(source,prefix,'manifest.json'),8*1024**2));
    if(network.source.sha256!==plan.activation.geographic.sourceSha256)throw Error('Approach network is not the candidate OSM snapshot');
    for(const a of network.shards)await retainRefreshFile(join(source,a.path),join(mapRoot,a.path),a);
    for(const name of ['manifest.json','build-receipt.json'])await retainRefreshFile(join(source,prefix,name),join(mapRoot,prefix,name),await fileBinding(join(source,prefix,name)));
    await pool.query(`INSERT INTO rockdev.approach_network_releases(release_id,manifest_sha256,manifest) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,[id,sha(network),canonicalJson(network)]);
    if((await pool.query('SELECT manifest_sha256 FROM rockdev.approach_network_releases WHERE release_id=$1',[id])).rows[0]?.manifest_sha256!==sha(network))throw Error('Prepared approach network conflicts with a retained version');
    await stagePathPromotions(pool,join(work,'highways'),id);
  }
  if(claim.key==='geology'){
    const source=z.string().parse(plan.activation.geologyDirectory),release=GeologyDataReleaseSchema.parse(await boundedJson(join(source,'release.json'))),storeRoot=process.env.ROCKDEV_DISCOVERY_DATA_ROOT!;
    for(const artifact of [release.artifact,release.sourceEvidence])await retainRefreshFile(join(source,'artifacts',artifact.key),join(storeRoot,artifact.key),artifact);
    await importGeologyDataRelease(pool,release,new DiscoveryArtifactStore(storeRoot));
  }
  return {staged:true,publicationId};
}
export async function activateDatasetPublication(pool:pg.Pool,claim:BuildClaim,root:string,publicationId:string,rollback=false){
  const plan=z.record(z.any()).parse(await boundedJson(join(root,'publications',z.string().uuid().parse(publicationId),'publication.json')));
  if(plan.versionId!==claim.versionId)throw Error('Publication belongs to another candidate');const activation=rollback?plan.rollback:plan.activation;
  if(activation.geographic)await activateGeographicSnapshot(pool,activation.geographic);
  if(activation.geologyId)await activateGeologyDataRelease(pool,z.string().uuid().parse(activation.geologyId),
    z.string().uuid().parse(rollback?plan.activation.geologyId:plan.rollback.geologyId));
  if(rollback){
    await pool.query(`INSERT INTO rockdev.dataset_refresh_publications(id,version_id,action,receipt)
      VALUES($1,$2,'ROLLBACK',$3)`,[randomUUID(),claim.versionId,canonicalJson({publicationId,restored:activation})]);
  }
  return {activated:true,rollback,publicationId};
}
export async function finishDatasetPublication(pool:pg.Pool,claim:BuildClaim,root:string,publicationId:string,release:unknown){
  const directory=join(root,'publications',z.string().uuid().parse(publicationId)),plan=z.record(z.any()).parse(await boundedJson(join(directory,'publication.json')));
  if(plan.versionId!==claim.versionId)throw Error('Publication belongs to another candidate');
  const receipt={...plan,signedRelease:release};await recordDatasetPublication(pool,claim,receipt);
  try{await save(join(directory,'published.json'),receipt);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;
    if(canonicalJson(await boundedJson(join(directory,'published.json')))!==canonicalJson(receipt))throw Error('Published receipt differs');}
  return receipt;
}
