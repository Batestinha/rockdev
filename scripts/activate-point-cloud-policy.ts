/** Run inside the reviewed operator image after compatible readers, water import
 * and either provisional bootstrap or real-source qualification. */
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {createHash} from 'node:crypto';
import pg from 'pg';
import {z} from 'zod';

const Counts=z.object({positives:z.number().int().nonnegative(),negatives:z.number().int().nonnegative(),
  truePositives:z.number().int().nonnegative(),falsePositives:z.number().int().nonnegative(),falseNegatives:z.number().int().nonnegative(),
  maskedPositives:z.number().int().nonnegative(),precision:z.number().min(0).max(1),recall:z.number().min(0).max(1)}).strict()
  .refine(v=>v.truePositives+v.falseNegatives===v.positives&&v.precision===(v.truePositives/(v.truePositives+v.falsePositives)||0)&&v.recall===(v.truePositives/v.positives||0));
const Class=z.object({positives:z.number().int().min(100),negatives:z.number().int().min(50),positiveGroups:z.number().int().min(5),maskedPositives:z.number().int().nonnegative(),
  accepted:z.literal(true),partitions:z.object({TRAIN:Counts,VALIDATION:Counts,TEST:Counts}).strict()}).strict()
  .refine(v=>[v.partitions.VALIDATION,v.partitions.TEST].every(p=>p.positives>0&&p.negatives>0&&p.precision>=.9&&p.recall>=.8)
    &&['positives','negatives','maskedPositives'].every(k=>Object.values(v.partitions).reduce((sum,p)=>sum+p[k as 'positives'|'negatives'|'maskedPositives'],0)===v[k as 'positives'|'negatives'|'maskedPositives']));
const Sha=z.string().regex(/^[a-f0-9]{64}$/u);
const Receipt=z.object({contract:z.literal('topomare.rockdev.point-cloud-quality.v1'),engine:z.literal('POINT_CLOUD_V1'),
  workerImageDigest:z.string().regex(/^sha256:[a-f0-9]{64}$/u),implementationSha256:Sha,manifestSha256:Sha,
  geographicallyDisjoint:z.literal(true),minimumPartitionSeparationMetres:z.number().min(1000),matchingIoU:z.literal(.25),
  classes:z.object({BOULDER:Class,LOW_CLIFF:Class,CLIFF_TO_APRON:Class}).strict(),
  evidence:z.array(z.object({workSha256:Sha,annotationSha256:Sha,reviewReceiptSha256:Sha,partition:z.enum(['TRAIN','VALIDATION','TEST']),
    spatialGroup:z.string().min(1).max(200),runSha256:Sha,measurement:z.unknown()}).strict()).min(1).max(1000),accepted:z.literal(true),
}).strict();
async function bounded(path:string,limit:number,privateFile=false){
  if(!isAbsolute(path))throw Error('Use absolute operator input paths');
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const s=await file.stat();if(!s.isFile()||s.size<1||s.size>limit||privateFile&&(s.mode&0o077)!==0)throw Error('Operator input has unsafe size or permissions');
    return await file.readFile('utf8');}finally{await file.close();}
}
const raw=process.argv.slice(2),options:Record<string,string>={};
if(raw.length!==6&&raw.length!==8)throw Error('Usage: activate-point-cloud-policy.ts (--quality /retained/quality.json | --bootstrap IMPLEMENTATION_SHA256) --worker-image sha256:DIGEST --water-snapshot SNAPSHOT_ID [--previous RECEIPT_SHA256]');
for(let i=0;i<raw.length;i+=2){const key=raw[i]!;if(!['--quality','--bootstrap','--worker-image','--water-snapshot','--previous'].includes(key)||options[key])throw Error('Invalid operator option');options[key]=raw[i+1]!;}
if(options['--previous']&&(!options['--bootstrap']||!Sha.safeParse(options['--previous']).success))throw Error('A provisional revision requires a retained predecessor hash');
if(Boolean(options['--quality'])===Boolean(options['--bootstrap']))throw Error('Choose provisional bootstrap or field qualification');
const workerImageDigest=z.string().regex(/^sha256:[a-f0-9]{64}$/u).parse(options['--worker-image']);
z.string().min(1).max(200).parse(options['--water-snapshot']);
let text:string;let table:'discovery_point_quality_receipts'|'discovery_point_bootstrap_receipts';
if(options['--bootstrap']){
  text=JSON.stringify({contract:'topomare.rockdev.point-cloud-bootstrap.v1',engine:'POINT_CLOUD_V1',
    accuracy:'NOT_ESTABLISHED',implementationSha256:Sha.parse(options['--bootstrap']),workerImageDigest,
    ...(options['--previous']?{coverageVersion:'native-point-coverage-v1',previousReceiptSha256:options['--previous']}:{})});
  table='discovery_point_bootstrap_receipts';
}else{
  text=await bounded(options['--quality']!,16*1024**2);const receipt=Receipt.parse(JSON.parse(text));
  if(receipt.workerImageDigest!==workerImageDigest)throw Error('Evaluation must bind the worker image being activated');
  // A digest without retained bytes is insufficient field-quality evidence.
  for(const [sha,suffix] of [[receipt.manifestSha256,'manifest'],...receipt.evidence.flatMap(e=>[
    [e.workSha256,'work'],[e.annotationSha256,'annotations'],[e.reviewReceiptSha256,'review'],[e.runSha256,'run']])] as [string,string][]){
    const bytes=await bounded(join(options['--quality']!+'.evidence',sha+'.'+suffix+'.json'),32*1024**2);
    if(createHash('sha256').update(bytes).digest('hex')!==sha)throw Error('Retained quality evidence differs from its receipt');
  }
  table='discovery_point_quality_receipts';
}
const hash=createHash('sha256').update(text.trimEnd()).digest('hex');
const databaseFile=process.env.ROCKDEV_DATABASE_URL_FILE;if(!databaseFile)throw Error('ROCKDEV_DATABASE_URL_FILE is required');
const client=new pg.Client({connectionString:(await bounded(databaseFile,4096,true)).trim()});
try{
  await client.connect();await client.query('BEGIN');await client.query("SET LOCAL lock_timeout='10s'");await client.query("SET LOCAL statement_timeout='60s'");
  await client.query(`INSERT INTO rockdev.${table}(sha256,receipt) VALUES($1,$2) ON CONFLICT DO NOTHING`,[hash,text]);
  if(options['--previous'])await client.query('SELECT rockdev.activate_point_cloud_revision($1,$2,$3,$4)',[hash,workerImageDigest,options['--water-snapshot'],options['--previous']]);
  else await client.query('SELECT rockdev.activate_point_cloud_policy($1,$2,$3)',[hash,workerImageDigest,options['--water-snapshot']]);
  // New native-point plans must not inherit a raster-sized cap. This is an
  // append-only authorization bound to this activation, never a plan rewrite.
  const plan=(await client.query<{id:string;maximum:string}>(`SELECT p.id,
    coalesce((SELECT maximum_download_bytes FROM rockdev.national_acquisition_budget_amendments WHERE plan_id=p.id ORDER BY id DESC LIMIT 1),
      (p.configuration->>'maximumDownloadBytes')::bigint)::text maximum
    FROM rockdev.national_acquisition_plans p WHERE p.configuration->>'engine'='POINT_CLOUD_V1' ORDER BY p.created_at DESC,p.id LIMIT 1`)).rows[0];
  if(plan&&Number(plan.maximum)<32*1024**3)await client.query('SELECT rockdev.amend_point_cloud_download_budget($1,$2,$3,$4)',
    [plan.id,plan.maximum,32*1024**3,'point-cloud-policy-'+hash]);
  await client.query('COMMIT');console.log(JSON.stringify({activated:true,engine:'POINT_CLOUD_V1',qualification:options['--bootstrap']?'PROVISIONAL_COMMUNITY_LEARNING':'FIELD_QUALIFIED',receiptSha256:hash,workerImageDigest:workerImageDigest,waterSnapshotId:options['--water-snapshot']}));
}catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{await client.end();}
