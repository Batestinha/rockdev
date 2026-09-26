import {constants} from 'node:fs';
import {open,readFile,realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {LnegRasterReleaseSchema} from '@topomare/rockdev-contracts';
import {createDatabasePool} from '../services/api/src/database.js';
import {importLnegRasterRelease,activateLnegRasterRelease} from '../services/api/src/rockdev/lneg-location-service.js';

const [path,expected,activate]=process.argv.slice(2);
if(!path?.startsWith('/')||!expected?.match(/^[a-f0-9]{64}$/u)||(activate&&activate!=='--activate'))
  throw Error('Absolute release manifest and expected SHA-256 required; optionally --activate');
if(await realpath(path)!==resolve(path))throw Error('Release path contains a symlink');
const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
let bytes:Buffer;
try{const before=await handle.stat();if(!before.isFile()||before.size<1||before.size>16*1024**2)
  throw Error('Release manifest exceeds 16 MiB');
  bytes=await handle.readFile();const after=await handle.stat();
  if(before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw Error('Release changed while read');
}finally{await handle.close();}
if(createHash('sha256').update(bytes).digest('hex')!==expected)throw Error('Release manifest SHA-256 differs');
const packet=LnegRasterReleaseSchema.parse(JSON.parse(bytes.toString('utf8')));
const secret=process.env.ROCKDEV_DATABASE_URL_FILE;if(!secret)throw Error('Rockdev operator database URL file required');
const pool=createDatabasePool((await readFile(secret,'utf8')).trim());
try{const result=await importLnegRasterRelease(pool,packet,undefined,id=>
  process.stdout.write(JSON.stringify({validatedMap:id})+'\n'));
  if(activate)await activateLnegRasterRelease(pool,result.id);
  process.stdout.write(JSON.stringify({...result,activated:Boolean(activate)})+'\n');
}finally{await pool.end();}
