import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {open,realpath} from 'node:fs/promises';
import {isAbsolute,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import pg from 'pg';
import {z} from 'zod';
import {ApproachNetworkManifestSchema,canonicalJson,Sha256Schema,UuidSchema} from '@topomare/rockdev-contracts';
import {readPinnedApproachShard} from '@topomare/rockdev-map-delivery';
import {MAX_APPROACH_NETWORK_ARTIFACT_BYTES,MAX_APPROACH_NETWORK_SHARDS} from './approach-network-bounds.js';
export const ApproachNetworkRegistrationSchema=z.object({schemaVersion:z.literal(1),
  contract:z.literal('topomare.rockdev.approach-network-registration.v1'),id:UuidSchema,actorUserId:UuidSchema,
  sourceCommit:z.string().regex(/^[a-f0-9]{40}$/u),sourceTree:z.string().regex(/^[a-f0-9]{40}$/u),
  releaseId:z.string().regex(/^osm-pedestrian-[a-f0-9]{24}-v1$/u),manifestSha256:Sha256Schema,
  buildReceiptSha256:Sha256Schema,sourceSha256:Sha256Schema,selectForAuthoring:z.boolean(),
  expectedPreviousReleaseId:z.string().min(1).max(240).nullable(),reason:z.string().trim().min(1).max(2000),
  activateSharedApproaches:z.boolean().default(false),compatibilityReceiptSha256:Sha256Schema.optional(),
}).strict().refine(op=>!op.activateSharedApproaches||op.selectForAuthoring&&op.compatibilityReceiptSha256!==undefined,
  'Activation requires the selected network and the reviewed compatibility receipt');
export const BuildReceiptSchema=z.object({schemaVersion:z.literal(1),algorithm:z.literal('ORIGINAL_OSM_NODE_PEDESTRIAN_V1'),
  releaseId:z.string(),manifestSha256:Sha256Schema,sourceSha256:Sha256Schema,sourceExportReceiptSha256:Sha256Schema,
  shardCount:z.number().int().positive().max(MAX_APPROACH_NETWORK_SHARDS),totalByteSize:z.number().int().positive().max(MAX_APPROACH_NETWORK_ARTIFACT_BYTES),
}).strict();
const hash=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
async function boundedFile(path:string,maximum:number,privateFile=false){
  if(!isAbsolute(path)||await realpath(path)!==resolve(path))throw Error('Registration files must have absolute paths without symlinks');
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const before=await fd.stat();
    if(!before.isFile()||before.size<1||before.size>maximum||privateFile&&(before.mode&0o077)!==0)
      throw Error('Registration file metadata exceeds its boundary');
    const bytes=await fd.readFile(),after=await fd.stat();
    if(bytes.length!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)
      throw Error('Registration file changed during verification');
    return bytes;
  }finally{await fd.close();}
}
const json=(bytes:Buffer):unknown=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));

/** Verify all immutable bytes before adding the release to the API registry.
 * One shard is held at a time; registration never calculates a walking route. */
export async function verifyApproachNetworkRegistration(mapStoreRoot:string,raw:unknown){
  const operation=ApproachNetworkRegistrationSchema.parse(raw),root=await realpath(mapStoreRoot);
  if(!isAbsolute(mapStoreRoot)||root!==resolve(mapStoreRoot))throw Error('The map store must be absolute and contain no symlinks');
  const directory=join(root,'approach-network',operation.releaseId);
  const manifestBytes=await boundedFile(join(directory,'manifest.json'),8_388_608);
  const manifest=ApproachNetworkManifestSchema.parse(json(manifestBytes));
  if(hash(manifestBytes)!==operation.manifestSha256||hash(canonicalJson(manifest))!==operation.manifestSha256||
    manifest.releaseId!==operation.releaseId||manifest.source.sha256!==operation.sourceSha256||
    operation.releaseId!==`osm-pedestrian-${operation.sourceSha256.slice(0,24)}-v1`)
    throw Error('Network manifest differs from its reviewed source and digest');
  const receiptBytes=await boundedFile(join(directory,'build-receipt.json'),16_384),receipt=BuildReceiptSchema.parse(json(receiptBytes));
  if(hash(receiptBytes)!==operation.buildReceiptSha256||receipt.releaseId!==operation.releaseId||
    receipt.manifestSha256!==operation.manifestSha256||receipt.sourceSha256!==operation.sourceSha256||
    receipt.shardCount!==manifest.shards.length||receipt.totalByteSize!==manifest.shards.reduce((sum,s)=>sum+s.byteSize,0))
    throw Error('Network build receipt differs from the reviewed manifest');
  for(const descriptor of manifest.shards)await readPinnedApproachShard(root,manifest,descriptor.shardId);
  return {operation,manifest,receipt};
}

async function main(){
  const [operationFile,expectedFileSha256]=process.argv.slice(2),credential=process.env.ROCKDEV_DATABASE_URL_FILE,
    mapStoreRoot=process.env.ROCKDEV_APPROACH_MAP_STORE_ROOT;
  if(process.argv.length!==4||!operationFile||!expectedFileSha256||!credential||!mapStoreRoot)
    throw Error('Reviewed operation path, file SHA-256, private owner database file and immutable map store are required');
  Sha256Schema.parse(expectedFileSha256);
  const operationBytes=await boundedFile(operationFile,65_536);
  if(hash(operationBytes)!==expectedFileSha256)throw Error('Network registration operation differs from the reviewed file');
  const connectionString=(await boundedFile(credential,4096,true)).toString('utf8').trim(),url=new URL(connectionString);
  if(url.protocol!=='postgresql:'||url.username!=='rockdev_owner'||url.pathname!=='/rockdev'||
    (process.env.ROCKDEV_DEPLOYMENT_MODE==='production'?
      url.hostname!=='database'||url.port!=='5432'||process.getuid?.()!==0:
      url.hostname!=='127.0.0.1'||url.port!=='55506'))
    throw Error('Network registration requires the dedicated Rockdev owner boundary');
  if(process.getuid?.()===0){process.setgroups!([]);process.setgid!(62004);process.setuid!(62004);}
  const {operation,manifest,receipt}=await verifyApproachNetworkRegistration(mapStoreRoot,json(operationBytes)),
    operationSha256=hash(canonicalJson(operation)),client=new pg.Client({connectionString,connectionTimeoutMillis:5000,statement_timeout:8000});
  await client.connect();
  try{await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('shared-approach-write.v2',0))`);
    const prior=(await client.query(`SELECT operation_sha256,result FROM rockdev.approach_network_registration_operations WHERE id=$1`,[operation.id])).rows[0];
    if(prior){if(prior.operation_sha256!==operationSha256)throw Error('Registration identity already binds another reviewed operation');
      await client.query('COMMIT');process.stdout.write(`${JSON.stringify({...prior.result,replayed:true})}\n`);return;}
    await client.query(`INSERT INTO rockdev.approach_network_releases(release_id,manifest_sha256,manifest)
      VALUES($1,$2,$3::jsonb) ON CONFLICT DO NOTHING`,[operation.releaseId,operation.manifestSha256,canonicalJson(manifest)]);
    const saved=(await client.query(`SELECT manifest_sha256 FROM rockdev.approach_network_releases WHERE release_id=$1`,[operation.releaseId])).rows[0];
    if(saved?.manifest_sha256!==operation.manifestSha256)throw Error('Registered release identity already binds different network bytes');
    const state=(await client.query(`SELECT enabled,network_release_id FROM rockdev.shared_approach_runtime_state WHERE singleton FOR UPDATE`)).rows[0];
    if(!state)throw Error('Shared approach rollout state is unavailable');
    if(operation.selectForAuthoring){
      if(state.network_release_id!==operation.expectedPreviousReleaseId)throw Error('The authoring network changed since registration review');
      await client.query(`UPDATE rockdev.shared_approach_runtime_state SET network_release_id=$1 WHERE singleton`,[operation.releaseId]);
    }
    let conversion:unknown=null;
    if(operation.activateSharedApproaches){
      if(state.enabled)throw Error('Shared approaches are already enabled; replay the original activation operation');
      // This lock is also taken by legacy mutations. Convert writes made since
      // the migration, then fence legacy writes in the same transaction.
      conversion=(await client.query(`SELECT rockdev.convert_historical_sector_approaches() result`)).rows[0]!.result;
      await client.query(`UPDATE rockdev.shared_approach_runtime_state SET enabled=true,activated_at=clock_timestamp() WHERE singleton`);
    }
    const result={operationId:operation.id,releaseId:operation.releaseId,manifestSha256:operation.manifestSha256,
      shardCount:receipt.shardCount,totalByteSize:receipt.totalByteSize,selectedForAuthoring:operation.selectForAuthoring,
      sharedApproachesEnabled:state.enabled||operation.activateSharedApproaches,conversion,
      ...(operation.compatibilityReceiptSha256?{compatibilityReceiptSha256:operation.compatibilityReceiptSha256}:{}),replayed:false};
    await client.query(`INSERT INTO rockdev.approach_network_registration_operations
      (id,release_id,actor_user_id,source_commit,source_tree,operation,operation_sha256,result)
      VALUES($1,$2,$3,$4,$5,$6::jsonb,$7,$8::jsonb)`,[operation.id,operation.releaseId,operation.actorUserId,
        operation.sourceCommit,operation.sourceTree,canonicalJson(operation),operationSha256,canonicalJson(result)]);
    await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,actor_service,action,target_type,target_id,detail)
      VALUES($1,'rockdev-network-operator','rockdev.approach-network.registered','approach_network_operation',$2,$3::jsonb)`,
      [operation.actorUserId,operation.id,canonicalJson(result)]);
    await client.query('COMMIT');process.stdout.write(`${JSON.stringify(result)}\n`);
  }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{await client.end();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)await main();
