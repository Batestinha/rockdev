/** Run inside the release operator image. Commands and previews bind exact revisions. */
import {readFile,lstat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {z} from 'zod';
import {ScanningPlanApplyRequestSchema,UuidSchema} from '@topomare/rockdev-contracts';
import {createDatabasePool} from '../services/api/src/database.js';
import {discoveryTransaction} from '../services/api/src/rockdev/discovery-support.js';
import {seedScanningPlan,previewScanningPlan,advanceScanningPreview,applyScanningPlan,scanningPlanStatus} from '../services/api/src/rockdev/scanning-plan-service.js';
import {recoverUnregisteredManualBatch} from '../services/api/src/rockdev/scanning-progress-service.js';
const [path,expected,subject]=process.argv.slice(2),actor=UuidSchema.parse(subject);
if(!path||!isAbsolute(path)||!expected?.match(/^[a-f0-9]{64}$/u))throw Error('Absolute retained command, its SHA-256 and authorized opaque actor UUID required');
const info=await lstat(path);if(!info.isFile()||info.isSymbolicLink()||info.size>65536)throw Error('Command must be one bounded regular file');
const bytes=await readFile(path);if(createHash('sha256').update(bytes).digest('hex')!==expected)throw Error('Retained command changed');
const command=z.discriminatedUnion('action',[
  z.object({action:z.literal('SEED_PREVIEW'),requestId:UuidSchema,expectedRevision:z.number().int().nonnegative()}).strict(),
  z.object({action:z.literal('ADVANCE_PREVIEW'),batches:z.number().int().min(1).max(100)}).strict(),
  z.object({action:z.literal('STATUS'),previewRevision:z.number().int().positive().optional()}).strict(),
  ScanningPlanApplyRequestSchema.extend({action:z.literal('APPLY')}).strict(),
  z.object({action:z.literal('RECOVER_UNREGISTERED_MANUAL'),requestId:UuidSchema,originalRequestId:UuidSchema,
    reason:z.string().min(16).max(500)}).strict(),
]).parse(JSON.parse(bytes.toString('utf8')));
const file=process.env.ROCKDEV_DATABASE_URL_FILE;if(!file)throw Error('Rockdev operator database URL file required');
const pool=createDatabasePool((await readFile(file,'utf8')).trim());
try{
  if(command.action==='SEED_PREVIEW'){
    const old=(await pool.query('SELECT plan FROM rockdev.scanning_plan_revisions WHERE request_id=$1',[command.requestId])).rows[0];
    console.log(JSON.stringify(await previewScanningPlan(pool,actor,{requestId:command.requestId,
      expectedRevision:command.expectedRevision,plan:old?.plan??await seedScanningPlan(pool)})));
  }
  else if(command.action==='ADVANCE_PREVIEW'){
    for(let i=0;i<command.batches;i++)if(!await discoveryTransaction(pool,async db=>{
      await db.query("SET LOCAL statement_timeout='20s'");return advanceScanningPreview(db,64);
    }))break;
    console.log(JSON.stringify(await scanningPlanStatus(pool)));
  }else if(command.action==='APPLY'){
    const {action,...request}=command;console.log(JSON.stringify(await applyScanningPlan(pool,actor,request)));
    console.log(JSON.stringify(await scanningPlanStatus(pool)));
  }else if(command.action==='RECOVER_UNREGISTERED_MANUAL'){
    const {action,...request}=command;console.log(JSON.stringify(await recoverUnregisteredManualBatch(pool,actor,request)));
  }else console.log(JSON.stringify(await scanningPlanStatus(pool,command.previewRevision)));
}finally{await pool.end();}
