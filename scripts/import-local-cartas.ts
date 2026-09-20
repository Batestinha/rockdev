import {readFile,lstat,realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve} from 'node:path';
import {createDatabasePool} from '../services/api/src/database.js';
import {importCartaRelease,activateCartaRelease} from '../services/api/src/rockdev/lneg-carta-service.js';
const [path,expected,actor,activate]=process.argv.slice(2);
if(!path?.startsWith('/')||!expected?.match(/^[a-f0-9]{64}$/u)||!actor?.match(/^[0-9a-f-]{36}$/u)||(activate&&activate!=='--activate'))
  throw Error('Absolute manifest, expected SHA-256 and authorized opaque actor UUID required; optionally --activate');
const info=await lstat(path);if(!info.isFile()||info.isSymbolicLink()||info.size>128*1024**2||await realpath(path)!==resolve(path))throw Error('Carta packet exceeds its file boundary');
const bytes=await readFile(path);if(createHash('sha256').update(bytes).digest('hex')!==expected)throw Error('Carta packet changed');
const secret=process.env.ROCKDEV_DATABASE_URL_FILE;if(!secret)throw Error('Rockdev operator database URL file required');
const pool=createDatabasePool((await readFile(secret,'utf8')).trim());
try{const result=await importCartaRelease(pool,JSON.parse(bytes.toString('utf8')),actor);
  if(activate)await activateCartaRelease(pool,result.id,actor);console.log(JSON.stringify({...result,activated:!!activate}));}finally{await pool.end();}
