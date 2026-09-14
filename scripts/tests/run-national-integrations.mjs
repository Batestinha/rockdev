// Each fixture gets an independent clone; previous evidence databases are retained.
import {readFileSync,mkdirSync,openSync,closeSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {resolve,join} from 'node:path';
import pg from 'pg';
const file=process.env.ROCKDEV_NATIONAL_TEST_DATABASE_FILE,reportFile=process.env.ROCKDEV_NATIONAL_MIGRATION_REPORT,output=process.env.ROCKDEV_NATIONAL_TEST_OUTPUT;
if(!file||!reportFile||!output?.startsWith('/'))throw new Error('explicit owned test inputs and new output directory required');
const url=new URL(readFileSync(file,'utf8').trim());if(url.hostname!=='127.0.0.1'||url.port!=='55437'||url.pathname!=='/rockdev')throw Error('isolated database required');
const migration=JSON.parse(readFileSync(reportFile)),template=migration.databases[0];if(migration.passed!==true||!/^national_fresh_[a-z0-9]+$/.test(template))throw Error('verified fresh migration template required');
mkdirSync(output,{mode:0o700});const admin=new pg.Client({connectionString:new URL('/postgres',url).toString()});await admin.connect();const results=[],suffix=Date.now().toString(36);
try{
  for(const name of ['national-detector','national-offline','national-places','national-tile-cache','national-training','national-acquisition','national-model-lifecycle','national-pack-recovery']){
    if((await admin.query("SELECT pid FROM pg_stat_activity WHERE datname='rockdev'")).rowCount)throw Error('previous fixture still has open connections');
    const preserved=`national_suite_${suffix}_${results.length}`;await admin.query(`ALTER DATABASE rockdev RENAME TO ${preserved}`);await admin.query(`CREATE DATABASE rockdev OWNER rockdev_owner TEMPLATE ${template}`);
    const c=new pg.Client({connectionString:url.toString()});await c.connect();try{await c.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-national-suite',$2)",['a'.repeat(64),randomUUID()]);}finally{await c.end();}
    const log=join(output,name+'.log'),fd=openSync(log,'wx',0o600);let result;try{result=spawnSync(process.execPath,['node_modules/vitest/vitest.mjs','run',`services/api/test/${name}.integration.test.ts`,'--no-file-parallelism'],{cwd:resolve('.'),env:process.env,stdio:['ignore',fd,fd],timeout:180000});}finally{closeSync(fd);}
    results.push({name,passed:result.status===0,preservedPreviousDatabase:preserved,log});console.log(JSON.stringify(results.at(-1)));
    if(result.status!==0)throw Error('isolated national fixture failed: '+name);
  }
  writeFileSync(join(output,'report.json'),JSON.stringify({passed:true,template,results},null,2)+'\n',{flag:'wx',mode:0o600});
}finally{await admin.end();}
