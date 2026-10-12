/** Explicit one-time deployment/operator action. API startup never enables bulk acquisition. */
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {createDatabasePool} from '../services/api/src/database.js';
import {installIcnfOverlays} from '../services/api/src/rockdev/overlay-registry.js';
import {requestLandRefresh} from '../services/api/src/rockdev/land-context-service.js';
import {LAND_SOURCES} from '@topomare/rockdev-contracts';
const path=process.env.ROCKDEV_DATABASE_URL_FILE;
if(process.argv[2]!=='--acquire-reviewed-editions'||!path||!isAbsolute(path))throw Error('Explicit acquisition flag and private Rockdev operator credential required');
const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);let url:string;
try{const info=await file.stat();if(!info.isFile()||info.size>4096||(info.mode&0o077)!==0)throw Error('Invalid credential boundary');url=(await file.readFile('utf8')).trim();}finally{await file.close();}
const endpoint=new URL(url);
if(endpoint.pathname!=='/rockdev'||endpoint.hostname!=='database'||endpoint.username!=='rockdev_owner')throw Error('Dedicated Rockdev owner boundary required');
const pool=createDatabasePool(url),actor='00000000-0000-5000-8000-000000000281';
try{
  const icnf=await installIcnfOverlays(pool,actor);
  for(const source of LAND_SOURCES){
    const existing=(await pool.query('SELECT state FROM rockdev.land_data_sources WHERE key=$1',[source.key])).rows[0];
    if(!existing||existing.state==='FAILED')await requestLandRefresh(pool,{key:source.key},actor);
  }
  console.log(JSON.stringify({manifest:2,registered:icnf.registered,landEditions:LAND_SOURCES.map(s=>s.edition),scansQueued:0}));
}finally{await pool.end();}
