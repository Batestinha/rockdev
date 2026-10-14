/** Image-contained operator audit. Operational scheduling changes preserve the
 * scientific revision and do not establish field accuracy. */
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import pg from 'pg';
import {z} from 'zod';
import {canonicalJson} from '@topomare/rockdev-contracts';

const sha=z.string().regex(/^[a-f0-9]{64}$/u);
const Evidence=z.object({contract:z.literal('topomare.rockdev.pipeline-release.v1'),
  sourceCommit:z.string().regex(/^[a-f0-9]{40}$/u),sourceTree:z.string().regex(/^[a-f0-9]{40}$/u),
  scannerRevision:sha,implementationSha256:sha,
  workerImageDigest:z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  acceptanceSha256:sha,nativeAcceptanceSha256:sha,
  preservesScientificRevision:z.literal(true),accuracy:z.literal('NOT_ESTABLISHED'),
}).strict();
async function bounded(file:string,max:number,privateFile=false){
  if(!isAbsolute(file))throw Error('Operator input must use an absolute path');
  const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const stat=await handle.stat();
    if(!stat.isFile()||stat.size<1||stat.size>max||privateFile&&(stat.mode&0o077)!==0)throw Error('Unsafe operator input');
    return await handle.readFile('utf8');
  }finally{await handle.close();}
}
const input=process.argv.slice(2);
if(input.length!==2||input[0]!=='--evidence')throw Error('Usage: record-pipeline-release.ts --evidence /retained/evidence.json');
const evidence=Evidence.parse(JSON.parse(await bounded(input[1]!,65536)));
const digest=createHash('sha256').update(canonicalJson(evidence)).digest('hex');
const database=process.env.ROCKDEV_DATABASE_URL_FILE;
if(!database)throw Error('ROCKDEV_DATABASE_URL_FILE is required');
const client=new pg.Client({connectionString:(await bounded(database,4096,true)).trim()});
try{
  await client.connect();await client.query('BEGIN');
  await client.query("SET LOCAL lock_timeout='10s'");await client.query("SET LOCAL statement_timeout='30s'");
  const policy=(await client.query<{revision:string}>(`SELECT activation_receipt->>'scannerRevision' revision
    FROM rockdev.discovery_processing_policy WHERE singleton FOR UPDATE`)).rows[0];
  if(policy?.revision!==evidence.scannerRevision)throw Error('Scientific scanner revision changed since acceptance');
  await client.query(`INSERT INTO rockdev.discovery_pipeline_revisions
    (receipt_sha256,scanner_revision,image_digest,implementation_sha256,evidence) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
    [digest,evidence.scannerRevision,evidence.workerImageDigest,evidence.implementationSha256,JSON.stringify(evidence)]);
  await client.query('COMMIT');
  console.log(JSON.stringify({recorded:true,receiptSha256:digest,scannerRevision:evidence.scannerRevision}));
}catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{await client.end();}
