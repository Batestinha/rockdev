/** Image-only operator entrypoint. Prepare first, qualify, then activate the same immutable releases. */
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {createDatabasePool} from '../services/api/src/database.js';
import {refreshOverlayDisplays} from '../services/api/src/rockdev/overlay-display-builder.js';
const action=process.argv[2],path=process.env.ROCKDEV_DATABASE_URL_FILE;
if(!['--prepare','--activate'].includes(action??'')||!path||!isAbsolute(path))throw Error('Explicit --prepare or --activate and private Rockdev operator credential required');
const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);let url:string;
try{const info=await file.stat();if(!info.isFile()||info.size>4096||(info.mode&0o077)!==0)throw Error('Invalid credential boundary');url=(await file.readFile('utf8')).trim();}finally{await file.close();}
const endpoint=new URL(url);
if(endpoint.pathname!=='/rockdev'||endpoint.hostname!=='database'||endpoint.username!=='rockdev_owner')throw Error('Dedicated Rockdev owner boundary required');
if(process.getuid?.()===0){process.setgroups!([]);process.setgid!(62004);process.setuid!(62004);}
const pool=createDatabasePool(url),controller=new AbortController();
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>controller.abort());
try{
  const releases=await refreshOverlayDisplays(pool,AbortSignal.any([controller.signal,AbortSignal.timeout(6*60*60_000)]),{activate:action==='--activate'});
  if(!releases.length)throw Error('No display releases prepared: source inventory empty or another display builder is running');
  console.log(JSON.stringify({event:'vector-overlay-release',activated:action==='--activate',releases}));
}finally{await pool.end();}
