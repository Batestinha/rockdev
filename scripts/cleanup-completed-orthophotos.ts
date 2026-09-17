import {constants} from 'node:fs';
import {open,lstat,unlink,realpath} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import pg from 'pg';
import {NationalRawAssetsService} from '../services/api/src/rockdev/national-raw-assets-service.js';
import {verifyPublishedObject} from '../services/dgt-acquisition-agent/src/storage.js';

const args=process.argv.slice(2);
if(args.length!==3||args[0]!=='--root'||args[2]!=='--apply')throw Error('Use --root /absolute/acquisition-data --apply');
const root=args[1]!;if(resolve(root)!==root||root==='/'||await realpath(root)!==root)throw Error('Scoped regular acquisition root required');
const secret=await open(process.env.ROCKDEV_DATABASE_URL_FILE!,constants.O_RDONLY|constants.O_NOFOLLOW);let url:string;
try{const s=await secret.stat();if(!s.isFile()||s.size>4096||(s.mode&0o077))throw Error('Private database file required');url=(await secret.readFile('utf8')).trim();}finally{await secret.close();}
const pool=new pg.Pool({connectionString:url,max:1}),service=new NationalRawAssetsService(pool);
let removedFiles=0,reclaimedBytes=0,missingFiles=0;
try {
  for(let batch=0;batch<10000;batch++){
    // This requests only already authorized removals and orthophotos whose
    // issued scans are terminal; it never asks for general pressure eviction.
    const work=await service.evict(true);if(!work.objects.length)break;
    for(const item of work.objects){
      if(item.objectKey!==`sha256/${item.sha256.slice(0,2)}/${item.sha256}`)throw Error('Invalid retained raw object key');
      const path=join(root,'objects',item.objectKey),s=await lstat(path).catch(e=>{if(e.code!=='ENOENT')throw e;return undefined;});
      if(s){if(!s.isFile()||s.isSymbolicLink()||!await verifyPublishedObject(root,item.objectKey,item.byteSize,item.sha256))throw Error('Raw bytes differ from their retained receipt');
        const current=await lstat(path);if(current.ino!==s.ino||current.dev!==s.dev||current.size!==s.size||current.mtimeMs!==s.mtimeMs)throw Error('Raw object changed during retention');
        await unlink(path);removedFiles++;if(s.nlink===1)reclaimedBytes+=s.blocks*512;
      }else missingFiles++;
      await service.removed(item);
    }
  }
  console.log(JSON.stringify({removedFiles,reclaimedBytes,missingFiles}));
}finally{await pool.end();}
