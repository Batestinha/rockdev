/** Run from the release operator image, against retained acquisition files. */
import {readFile,lstat,realpath} from 'node:fs/promises';
import {resolve,dirname,basename} from 'node:path';
import {createHash} from 'node:crypto';
import {createDatabasePool} from '../services/api/src/database.js';
import {importBoundarySnapshot,recordBoundaryDiagnostic} from '../services/api/src/rockdev/boundary-import-service.js';
const [path,expected]=process.argv.slice(2);
if(!path?.startsWith('/')||!expected?.match(/^[a-f0-9]{64}$/u))throw Error('Absolute manifest path and expected file SHA-256 are required');
async function readBounded(path:string,limit:number){const p=await realpath(path),info=await lstat(path);
  if(p!==resolve(path)||!info.isFile()||info.size>limit)throw Error('Import file must be a bounded regular file without symlinks');return readFile(p);}
const bytes=await readBounded(path,16*1024**2);
if(createHash('sha256').update(bytes).digest('hex')!==expected)throw Error('Retained import manifest changed');
const secret=process.env.ROCKDEV_DATABASE_URL_FILE;if(!secret)throw Error('Rockdev operator database URL file required');
const pool=createDatabasePool((await readFile(secret,'utf8')).trim());
try{const packet=JSON.parse(bytes.toString('utf8'));console.log(JSON.stringify(packet.status?
  await recordBoundaryDiagnostic(pool,packet):await importBoundarySnapshot(pool,packet,file=>{
  if(file!==basename(file))throw Error('Page escaped its source directory');return readBounded(resolve(dirname(path),file),64*1024**2);
})));}finally{await pool.end();}
