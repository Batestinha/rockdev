// Run from the qualified operator image after a provider-reader repair.
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import pg from 'pg';
import {z} from 'zod';
import {NationalAcquisitionService} from '../services/api/src/rockdev/national-acquisition-service.js';

async function main() {
  const args=process.argv.slice(2),file=process.env.ROCKDEV_DATABASE_URL_FILE;
  if(args.length!==4||args[0]!=='--plan-id'||args[2]!=='--release-id'||!file||!isAbsolute(file))
    throw new Error('Use --plan-id <UUID> --release-id <release> and the private Rockdev database credential');
  const planId=z.string().uuid().parse(args[1]),releaseId=z.string().regex(/^[a-z0-9][a-z0-9._-]{2,127}$/u).parse(args[3]);
  const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
  let connectionString:string;
  try {
    const before=await handle.stat();
    if(!before.isFile()||before.size<32||before.size>4096||(before.mode&0o077)!==0)
      throw new Error('Private bounded Rockdev credential required');
    connectionString=(await handle.readFile('utf8')).trim();
    const after=await handle.stat();
    if(before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)
      throw new Error('Credential changed while reading');
  } finally {await handle.close();}
  const url=new URL(connectionString);
  if(url.protocol!=='postgresql:'||url.pathname!=='/rockdev'||
    (process.env.NODE_ENV==='production'
      ? url.hostname!=='database'||url.port!=='5432'||!['rockdev_owner','rockdev_operator'].includes(decodeURIComponent(url.username))
      : url.hostname!=='127.0.0.1'||url.port!=='55487'))
    throw new Error('Dedicated Rockdev database boundary required');
  const pool=new pg.Pool({connectionString,max:1,statement_timeout:15000});
  try {
    if(!(await pool.query('SELECT 1 FROM rockdev.national_acquisition_plans WHERE id=$1',[planId])).rowCount)
      throw new Error('Acquisition plan does not exist');
    const result=await new NationalAcquisitionService(pool).retry({kind:'RELEASE_OPERATOR',releaseId},planId);
    console.log(JSON.stringify({schemaVersion:1,planId,releaseId,...result}));
  } finally {await pool.end();}
}
void main().catch(()=>{
  console.error('Mainland acquisition retry failed; verify the plan, release and Rockdev operator configuration');
  process.exitCode=1;
});
