import pg,{type PoolClient} from 'pg';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {isolatedDatabaseUrl} from '../../../scripts/lib/backend-integration.mjs';
import type {DatabasePool} from '../src/database.js';

/** The integration runner clones migration 247 for this fixture. Seed retained
 * records, commit them, and run the actual migration CLI over that database. */
export async function historicalAccessFixture(run:(owner:PoolClient,pool:DatabasePool,upgrade:()=>Promise<void>)=>Promise<void>) {
  const url=isolatedDatabaseUrl();
  const ownerPool=new pg.Pool({connectionString:url.href,max:1}),owner=await ownerPool.connect();
  // Use the deployed API role on every service connection; SET ROLE on the
  // separate migration owner would not test service permissions.
  const pool=new pg.Pool({connectionString:url.href,max:2,options:'-c role=rockdev_api'});
  try {
    const version=(await owner.query('SELECT max(version) version FROM rockdev.schema_migrations')).rows[0].version;
    if(version!=='247_drawpile_committed_work_and_readiness_events.sql')throw Error('Historical access requires the declared migration 247 template');
    const upgrade=async()=>{
      await promisify(execFile)(process.execPath,['--import','tsx','scripts/migrate.ts'],{
        cwd:fileURLToPath(new URL('../../../',import.meta.url)),timeout:120_000,maxBuffer:2*1024*1024,
        env:{...process.env,ROCKDEV_DATABASE_URL_FILE:process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE!},
      });
    };
    await run(owner,pool as unknown as DatabasePool,upgrade);
  }finally{owner.release();await Promise.all([ownerPool.end(),pool.end()]);}
}
