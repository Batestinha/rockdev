/** Image-contained, owner-authorized import and plan cutover with immutable release attribution. */
import {constants} from 'node:fs';
import {open,realpath,mkdir,link,unlink} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {dirname,isAbsolute,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {z} from 'zod';
import {CartaReleaseSchema,ScanningPlanApplyRequestSchema,ScanningResumeRequestSchema,UuidSchema,Sha256Schema,type DiscoveryArtifact} from '@topomare/rockdev-contracts';
import {DiscoveryArtifactStore} from '../services/api/src/rockdev/discovery-artifact-store.js';
import {importCartaRelease,activateCartaRelease} from '../services/api/src/rockdev/lneg-carta-service.js';
import {DiscoveryGeologyPacketSchema,importDiscoveryGeologySnapshot} from '../services/api/src/rockdev/discovery-geology-import.js';
import {importBoundarySnapshot,recordBoundaryDiagnostic} from '../services/api/src/rockdev/boundary-import-service.js';
import {seedScanningPlan,previewScanningPlan,advanceScanningPreview,applyScanningPlan,scanningPlanStatus} from '../services/api/src/rockdev/scanning-plan-service.js';
import {resumeScanningPlan} from '../services/api/src/rockdev/scanning-progress-service.js';
import {discoveryTransaction} from '../services/api/src/rockdev/discovery-support.js';

const Relative=z.string().max(300).regex(/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/[A-Za-z0-9_.-]+\.json$/u);
const Retained=z.object({file:Relative,sha256:Sha256Schema}).strict();
export const LocalGeospatialOperationSchema=z.object({schemaVersion:z.literal(1),
  contract:z.literal('topomare.rockdev.local-geospatial-release-operation.v1'),id:UuidSchema,
  releaseId:z.string().min(1).max(128),sourceCommit:z.string().regex(/^[a-f0-9]{40}$/u),sourceTree:z.string().regex(/^[a-f0-9]{40}$/u),
  command:z.discriminatedUnion('action',[
    z.object({action:z.literal('IMPORT'),boundaries:z.array(Retained).max(8),geology:z.array(Retained).max(100).default([]),
      carta:Retained.optional(),activateCarta:z.boolean().default(false)}).strict(),
    z.object({action:z.literal('SEED_PREVIEW'),requestId:UuidSchema,expectedRevision:z.number().int().nonnegative()}).strict(),
    z.object({action:z.literal('ADVANCE_PREVIEW'),batches:z.number().int().min(1).max(100),
      cellsPerBatch:z.number().int().min(1).max(256).default(64)}).strict(),
    z.object({action:z.literal('ABANDON_PREVIEW'),revision:z.number().int().positive(),reason:z.string().min(1).max(500)}).strict(),
    z.object({action:z.literal('STATUS'),previewRevision:z.number().int().positive().optional()}).strict(),
    ScanningPlanApplyRequestSchema.extend({action:z.literal('APPLY')}).strict(),
    ScanningResumeRequestSchema.extend({action:z.literal('RESUME')}).strict(),
  ]),
}).strict();

async function bytes(path:string,maximum:number,privateFile=false){
  if(await realpath(path)!==resolve(path))throw Error('Release input cannot contain symlinks');
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const before=await file.stat();
    if(!before.isFile()||before.size<1||before.size>maximum||(privateFile&&(before.mode&0o077)!==0))throw Error('Release input exceeds its file boundary');
    const value=await file.readFile(),after=await file.stat();
    if(value.length!==before.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw Error('Release input changed');
    return value;
  }finally{await file.close();}
}
const hash=(value:Buffer)=>createHash('sha256').update(value).digest('hex');

export function completeGeologyActivationSets(packets:Array<z.infer<typeof DiscoveryGeologyPacketSchema>>){
  const groups=new Map<string,{activationSetId:string;activationSetSize:number;snapshotIds:string[];sourceIds:string[]}>();
  for(const packet of packets){
    const metadata=packet.metadata as Record<string,unknown>;
    if(metadata.activationScope!=='PRODUCT_COMPLETE')continue;
    const productId=metadata.productId,activationSetId=metadata.activationSetId,activationSetSize=metadata.activationSetSize;
    if(typeof productId!=='string'||!productId||typeof activationSetId!=='string'||!/^[a-f0-9]{64}$/u.test(activationSetId)||
      !Number.isInteger(activationSetSize)||Number(activationSetSize)<1||Number(activationSetSize)>100)throw Error('Complete geology activation metadata is invalid');
    const prior=groups.get(productId);
    if(prior&&(prior.activationSetId!==activationSetId||prior.activationSetSize!==activationSetSize))throw Error('Geology product mixes activation sets');
    const group=prior??{activationSetId,activationSetSize:Number(activationSetSize),snapshotIds:[],sourceIds:[]};
    if(group.snapshotIds.includes(packet.snapshotId))throw Error('Geology activation set repeats a snapshot');
    if(group.sourceIds.includes(packet.sourceId))throw Error('Geology activation set repeats a source');
    group.snapshotIds.push(packet.snapshotId);group.sourceIds.push(packet.sourceId);groups.set(productId,group);
  }
  for(const group of groups.values())if(group.snapshotIds.length!==group.activationSetSize)throw Error('Complete geology activation set is missing packets');
  return groups;
}

/** Verify the image's retained artifacts before publishing no-overwrite links. */
export async function installLocalCartaArtifacts(bundle:string,destination:string,raw:unknown){
  const packet=CartaReleaseSchema.parse(raw),artifacts=new Map<string,DiscoveryArtifact>();
  if(packet.review)artifacts.set(packet.review.report.sha256,packet.review.report);
  for(const sheet of packet.sheets){
    for(const original of sheet.originals)artifacts.set(original.artifact.sha256,original.artifact);
    for(const entry of sheet.legend)if(entry.swatch)artifacts.set(entry.swatch.sha256,entry.swatch);
    if(sheet.tiles)artifacts.set(sheet.tiles.artifact.sha256,sheet.tiles.artifact);
  }
  if([...artifacts.values()].reduce((sum,a)=>sum+a.byteSize,0)>32*1024**3)throw Error('Carta bundle exceeds 32 GiB');
  const sourceStore=new DiscoveryArtifactStore(join(bundle,'store')),targetStore=new DiscoveryArtifactStore(destination);
  const root=await realpath(destination);let installed=0;
  for(const artifact of artifacts.values()){
    const target=join(root,artifact.key);
    try{await targetStore.verify(artifact);continue;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    const source=await sourceStore.path(artifact);
    await mkdir(dirname(target),{recursive:true,mode:0o700});
    if(await realpath(dirname(target))!==dirname(target))throw Error('Artifact destination contains a symlink');
    const temporary=join(dirname(target),'.release-'+randomUUID());
    let linked=false;
    try{
      const input=await open(source,constants.O_RDONLY|constants.O_NOFOLLOW);
      try{
        const output=await open(temporary,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL,0o400),digest=createHash('sha256');
        try{
          const before=await input.stat();
          for await(const chunk of input.createReadStream({autoClose:false,highWaterMark:8*1024**2})){
            digest.update(chunk);let offset=0;
            while(offset<chunk.length)offset+=(await output.write(chunk,offset)).bytesWritten;
          }
          const after=await input.stat();
          if(before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs||
            digest.digest('hex')!==artifact.sha256)throw Error('Copied artifact differs from retained source');
          await output.sync();
        }finally{await output.close();}
      }finally{await input.close();}
      try{await link(temporary,target);installed++;linked=true;}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
      // The new target is the already-hashed immutable inode. A concurrent
      // winner must still pass the normal target-store verification.
      if(!linked)await targetStore.verify(artifact);
      const directory=await open(dirname(target),constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
      try{await directory.sync();}finally{await directory.close();}
    }finally{await unlink(temporary).catch(error=>{if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;});}
  }
  return {artifacts:artifacts.size,installed};
}

async function main(){
  const [path,expected]=process.argv.slice(2),credential=process.env.ROCKDEV_DATABASE_URL_FILE;
  if(!path||!isAbsolute(path)||!expected?.match(/^[a-f0-9]{64}$/u)||!credential||!isAbsolute(credential))throw Error('Absolute retained operation, its file SHA-256 and private owner database file required');
  const connectionString=(await bytes(credential,4096,true)).toString('utf8').trim(),url=new URL(connectionString);
  if(url.protocol!=='postgresql:'||url.username!=='rockdev_owner'||
    (process.env.ROCKDEV_DEPLOYMENT_MODE==='production'?
      (url.hostname!=='database'||url.port!=='5432'||url.pathname!=='/rockdev'||process.getuid?.()!==0):
      (url.hostname!=='127.0.0.1'||url.port!=='55488'||!['/rockdev','/rockdev_scanning_retained_20260920'].includes(url.pathname))))
    throw Error('Release operation requires the dedicated Rockdev owner boundary');
  if(process.getuid?.()===0){process.setgroups!([]);process.setgid!(62004);process.setuid!(62004);}
  const raw=await bytes(path,65536);if(hash(raw)!==expected)throw Error('Release operation changed');
  const operation=LocalGeospatialOperationSchema.parse(JSON.parse(raw.toString('utf8'))),command=operation.command,bundle=dirname(path);
  // Artifact verification can take longer than pg's default 10-second idle
  // timeout. Retain this operation's single audited session until the job ends.
  const pool=new pg.Pool({connectionString,max:1,idleTimeoutMillis:0,connectionTimeoutMillis:5000,statement_timeout:600000});
  try{
    await pool.query(`INSERT INTO rockdev.local_geospatial_release_operations(id,release_id,source_commit,source_tree,command_sha256,command)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[operation.id,operation.releaseId,operation.sourceCommit,operation.sourceTree,expected,JSON.stringify(operation)]);
    const prior=(await pool.query('SELECT command_sha256 FROM rockdev.local_geospatial_release_operations WHERE id=$1',[operation.id])).rows[0];
    if(prior?.command_sha256!==expected)throw Error('Release operation ID already binds another command');
    await pool.query("SELECT set_config('rockdev.local_geospatial_release_operation',$1,false)",[operation.id]);
    let result:unknown;
    if(command.action==='IMPORT'){
      const boundaries=[];
      for(const retained of command.boundaries){
        const manifestPath=join(bundle,retained.file),raw=await bytes(manifestPath,16*1024**2);
        if(hash(raw)!==retained.sha256)throw Error('Boundary packet changed');
        const packet=JSON.parse(raw.toString('utf8'));
        boundaries.push(packet.status?await recordBoundaryDiagnostic(pool,packet):await importBoundarySnapshot(pool,packet,file=>{
          if(!/^normalized-[A-Za-z0-9-]+\.json$/u.test(file))throw Error('Boundary page escaped its source directory');
          return bytes(join(dirname(manifestPath),file),64*1024**2);
        }));
      }
      let carta:unknown=null;
      if(command.carta){
        const raw=await bytes(join(bundle,command.carta.file),128*1024**2);
        if(hash(raw)!==command.carta.sha256)throw Error('Carta packet changed');
        const packet=JSON.parse(raw.toString('utf8')),root=process.env.ROCKDEV_DISCOVERY_DATA_ROOT;
        if(!root||!isAbsolute(root))throw Error('Managed discovery store required');
        const files=await installLocalCartaArtifacts(bundle,root,packet);
        const release=await importCartaRelease(pool,packet,null,undefined,true);
        if(command.activateCarta)await activateCartaRelease(pool,release.id,null);
        carta={...release,...files,activated:command.activateCarta};
      }
      const geologyPackets:Array<z.infer<typeof DiscoveryGeologyPacketSchema>>=[];
      for(const retained of command.geology){
        const raw=await bytes(join(bundle,retained.file),32*1024**2);
        if(hash(raw)!==retained.sha256)throw Error('Geology packet changed');
        geologyPackets.push(DiscoveryGeologyPacketSchema.parse(JSON.parse(raw.toString('utf8'))));
      }
      const activationSets=completeGeologyActivationSets(geologyPackets),geology=[];
      for(const packet of geologyPackets)geology.push(await importDiscoveryGeologySnapshot(pool,packet,null,undefined,
        (packet.metadata as Record<string,unknown>).activationScope!=='PRODUCT_COMPLETE'));
      const geologyActivations=await discoveryTransaction(pool,async db=>{
        const activated=[];
        for(const [productId,group] of activationSets){
          const changed=await db.query(`UPDATE rockdev.geology_snapshots SET active=false
            WHERE active AND (metadata->>'productId'=$1 OR source_id=ANY($3::text[]))
              AND NOT(snapshot_id=ANY($2::text[]))`,[productId,group.snapshotIds,group.sourceIds]);
          const present=await db.query(`SELECT count(*)::integer count FROM rockdev.geology_snapshots
            WHERE snapshot_id=ANY($1::text[]) AND metadata->>'productId'=$2`,[group.snapshotIds,productId]);
          if(present.rows[0]?.count!==group.snapshotIds.length)throw Error('Complete geology activation set was not imported');
          await db.query('UPDATE rockdev.geology_snapshots SET active=true WHERE snapshot_id=ANY($1::text[]) AND NOT active',[group.snapshotIds]);
          activated.push({productId,activationSetId:group.activationSetId,snapshots:group.snapshotIds.length,deactivated:changed.rowCount??0});
        }
        return activated;
      });
      geology.forEach((item,index)=>{
        const productId=(geologyPackets[index]!.metadata as Record<string,unknown>).productId;
        if(typeof productId==='string'&&activationSets.has(productId))item.active=true;
      });
      result={boundaries,geology,geologyActivations,carta};
    }else if(command.action==='SEED_PREVIEW'){
      const old=(await pool.query('SELECT plan FROM rockdev.scanning_plan_revisions WHERE request_id=$1',[command.requestId])).rows[0];
      const active=old?null:(await pool.query(`SELECT r.plan FROM rockdev.scanning_control c
        JOIN rockdev.scanning_plan_revisions r ON r.revision=c.revision`)).rows[0];
      result=await previewScanningPlan(pool,null,{requestId:command.requestId,expectedRevision:command.expectedRevision,
        plan:old?.plan??active?.plan??await seedScanningPlan(pool)});
    }else if(command.action==='ADVANCE_PREVIEW'){
      for(let i=0;i<command.batches;i++)if(!await discoveryTransaction(pool,async db=>{
        await db.query("SET LOCAL statement_timeout='20s'");return advanceScanningPreview(db,command.cellsPerBatch);
      }))break;
      result=await scanningPlanStatus(pool);
    }else if(command.action==='ABANDON_PREVIEW'){
      result=await discoveryTransaction(pool,async db=>{
        const changed=await db.query(`UPDATE rockdev.scanning_plan_builds SET state='FAILED',failure=$2,updated_at=clock_timestamp()
          WHERE revision=$1 AND state='BUILDING' AND revision<>(SELECT revision FROM rockdev.scanning_control) RETURNING revision`,
        [command.revision,command.reason]);
        if(changed.rowCount!==1)throw Error('Only an unapplied building preview can be abandoned');
        return {revision:command.revision,state:'FAILED',reason:command.reason};
      });
    }else if(command.action==='APPLY'){
      const {action,...request}=command;result={applied:await applyScanningPlan(pool,null,request),status:await scanningPlanStatus(pool)};
    }else if(command.action==='RESUME'){
      const {action,...request}=command;result={resume:await resumeScanningPlan(pool,null,request),status:await scanningPlanStatus(pool)};
    }else result=await scanningPlanStatus(pool,command.previewRevision);
    console.log(JSON.stringify({operationId:operation.id,commandSha256:expected,result}));
  }finally{await pool.end();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))void main().catch(error=>{
  // Driver error objects and credentials never enter release logs.
  console.error(JSON.stringify({contract:'topomare.rockdev.local-geospatial-release-failure.v1',
    code:error instanceof z.ZodError?'INPUT_INVALID':(error as NodeJS.ErrnoException).code??'OPERATION_FAILED',
    message:error instanceof Error?error.message:'Release operation failed'}));process.exitCode=1;
});
