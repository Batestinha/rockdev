// Run inside the qualified operator image; the database appends an immutable allowance receipt.
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import pg from 'pg';
import {z} from 'zod';

async function main() {
  const args=process.argv.slice(2),file=process.env.ROCKDEV_DATABASE_URL_FILE;
  if(args.length!==8||args[0]!=='--plan-id'||args[2]!=='--release-id'||args[4]!=='--previous-bytes'||args[6]!=='--maximum-bytes'||!file||!isAbsolute(file))
    throw new Error('Use --plan-id <UUID> --release-id <release> --previous-bytes <bytes> --maximum-bytes <bytes> and the private Rockdev database credential');
  const planId=z.string().uuid().parse(args[1]),releaseId=z.string().regex(/^[a-z0-9][a-z0-9._-]{2,127}$/u).parse(args[3]);
  const previousBytes=z.coerce.number().int().min(1024**3).max(128*1024**3).parse(args[5]);
  const maximumBytes=z.coerce.number().int().min(1024**3).max(128*1024**3).parse(args[7]);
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
    const result=(await pool.query<{receipt:Record<string,unknown>}>('SELECT rockdev.amend_point_cloud_download_budget($1,$2,$3,$4) receipt',
      [planId,previousBytes,maximumBytes,releaseId])).rows[0]!.receipt;
    console.log(JSON.stringify({schemaVersion:1,planId,releaseId,...result}));
  } finally {await pool.end();}
}
void main().catch(()=>{
  console.error('Point-cloud allowance amendment failed; verify the plan, previous limit, release and Rockdev operator configuration');
  process.exitCode=1;
});
