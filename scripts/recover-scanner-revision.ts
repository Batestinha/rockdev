/** Audited administrator recovery, executed only inside the operator image.
 * Default is dry-run. Applying requires a paused queue, an idle worker boundary,
 * the exact queue generation, and proof of the original reorder command. */
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import pg from 'pg';
import {z} from 'zod';

const Sha=z.string().regex(/^[a-f0-9]{64}$/u);
const Activation=z.object({workerImageDigest:z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  previousReceiptSha256:Sha,waterSnapshotId:z.string().min(1).max(200)}).strict();
const Manifest=z.object({contract:z.literal('topomare.rockdev.scanner-recovery.v1'),requestId:z.string().uuid(),
  snapshotSha256:Sha,faultyRevision:Sha,replacementRevision:Sha,expectedQueueGeneration:z.number().int().nonnegative().safe(),
  orderRequestId:z.string().uuid(),reason:z.string().min(1).max(2000),
  selections:z.array(z.object({selectionId:z.string().uuid(),revision:z.number().int().positive().safe()}).strict()).min(1).max(1000),
}).strict().refine(v=>v.faultyRevision!==v.replacementRevision&&new Set(v.selections.map(s=>s.selectionId)).size===v.selections.length);
async function bounded(path:string,limit:number,privateFile=false){
  if(!isAbsolute(path))throw Error('Absolute retained input paths are required');
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const stat=await file.stat();if(!stat.isFile()||stat.size<1||stat.size>limit||privateFile&&(stat.mode&0o077)!==0)throw Error('Unsafe operator input');return await file.readFile();}
  finally{await file.close();}
}
const args=process.argv.slice(2),apply=args.includes('--apply'),options:Record<string,string>={};
for(let i=0;i<args.length;i++){
  const key=args[i]!;if(key==='--apply')continue;
  if(!['--manifest','--snapshot','--activation'].includes(key)||options[key]||!args[i+1])throw Error('Usage: recover-scanner-revision.ts --manifest /retained/manifest.json --snapshot /retained/snapshot.json [--activation /retained/activation.json] [--apply]');
  options[key]=args[++i]!;
}
if(!options['--manifest']||!options['--snapshot'])throw Error('Retained manifest and snapshot are required');
const manifest=Manifest.parse(JSON.parse((await bounded(options['--manifest'],256*1024)).toString()));
const snapshot=await bounded(options['--snapshot'],32*1024**2);
if(createHash('sha256').update(snapshot).digest('hex')!==manifest.snapshotSha256)throw Error('Recovery snapshot checksum mismatch');
const control=JSON.parse(snapshot.toString()) as {revision?:string;queue?:{queue_generation?:number;paused?:boolean}};
if(control.revision!==manifest.faultyRevision||control.queue?.queue_generation!==manifest.expectedQueueGeneration||control.queue.paused!==true)throw Error('Manifest does not bind the paused recovery snapshot');
const activation=options['--activation']?Activation.parse(JSON.parse((await bounded(options['--activation'],65536)).toString())):undefined;
const database=process.env.ROCKDEV_DATABASE_URL_FILE;if(!database)throw Error('ROCKDEV_DATABASE_URL_FILE is required');
const client=new pg.Client({connectionString:(await bounded(database,4096,true)).toString().trim()});
try{
  await client.connect();await client.query('BEGIN');await client.query("SET LOCAL lock_timeout='10s'");await client.query("SET LOCAL statement_timeout='120s'");
  if(activation){
    // Activation and replacement batches share the scheduling lock and commit.
    // Background preparation cannot consume the intervening revision state.
    const bootstrap=JSON.stringify({contract:'topomare.rockdev.point-cloud-bootstrap.v1',engine:'POINT_CLOUD_V1',accuracy:'NOT_ESTABLISHED',
      implementationSha256:manifest.replacementRevision,workerImageDigest:activation.workerImageDigest,
      coverageVersion:'native-point-coverage-v1',previousReceiptSha256:activation.previousReceiptSha256});
    const digest=createHash('sha256').update(bootstrap).digest('hex');
    await client.query('INSERT INTO rockdev.discovery_point_bootstrap_receipts(sha256,receipt) VALUES($1,$2) ON CONFLICT DO NOTHING',[digest,bootstrap]);
    await client.query('SELECT rockdev.activate_point_cloud_revision($1,$2,$3,$4)',
      [digest,activation.workerImageDigest,activation.waterSnapshotId,activation.previousReceiptSha256]);
  }
  const result=await client.query('SELECT rockdev.recover_scanner_revision($1,$2) receipt',[JSON.stringify(manifest),apply]);
  await client.query(apply?'COMMIT':'ROLLBACK');console.log(JSON.stringify(result.rows[0].receipt));
}catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{await client.end();}
