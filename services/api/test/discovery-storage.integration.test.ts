import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,readFile,link,unlink,rm,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {describe,it,expect} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {scratchRetentionWork,authorizeScratchRetention,recordScratchRemoval} from '../src/rockdev/discovery-storage-service.js';
import {scratchManifest,removeScratch,cleanScratch} from '../../terrain-detector-worker/src/storage-retention.js';
const database=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe('physical scratch retention',()=>{
  it.skipIf(!database)('protects unfinished work and retained results, and recovers a partly removed completed directory',async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-retention-'));
    try{await discoveryDatabaseFixture(database!,async(c,pool)=>{
      const id=randomUUID(),key=discoveryDigest(id),path=`discovery/jobs/${key}`,directory=join(root,path,'worker');
      await mkdir(directory,{recursive:true});await mkdir(join(root,'retained'));await writeFile(join(directory,'result.tif'),'retained result');
      await link(join(directory,'result.tif'),join(root,'retained','result.tif'));await writeFile(join(directory,'scratch.sqlite'),'temporary bytes');
      await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority) VALUES($1,$2,'REFRESH_PRIORITIES','{"revision":1}',$2,'MAINLAND',10)`,[id,key]);
      const manifest=await scratchManifest(root,path);
      expect((await scratchRetentionWork(pool,{})).jobs).toEqual([]);
      await expect(authorizeScratchRetention(pool,{jobId:id,manifest})).rejects.toMatchObject({code:'retention_pinned'});
      await c.query("UPDATE rockdev.discovery_jobs SET state='COMPLETED',completed_at=clock_timestamp() WHERE id=$1",[id]);
      await c.query(`INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed) VALUES($1,$2,$3,'{"status":"COMPLETED"}',true)`,[randomUUID(),id,discoveryDigest({id})]);
      await c.query('SET LOCAL ROLE rockdev_api');
      const authorization=await authorizeScratchRetention(pool,{jobId:id,manifest});
      await unlink(join(directory,'scratch.sqlite'));
      const api=async(action:string,body:unknown)=>action==='retention-work'?scratchRetentionWork(pool,body):action==='retention-authorize'?authorizeScratchRetention(pool,body):recordScratchRemoval(pool,body);
      expect(await cleanScratch(root,api)).toEqual({jobs:1,reclaimedBytes:0});
      expect(await readFile(join(root,'retained','result.tif'),'utf8')).toBe('retained result');
      expect((await scratchRetentionWork(pool,{})).jobs).toEqual([]);
      const events=(await c.query('SELECT action,evidence FROM rockdev.discovery_storage_retention_events WHERE operation_id=$1 ORDER BY action',[authorization.operationId])).rows;
      expect(events.map(e=>e.action)).toEqual(['AUTHORIZED','REMOVED']);expect(events[1].evidence).toMatchObject({removedFiles:1,missingFiles:1,reclaimedBytes:0});
      await recordScratchRemoval(pool,{operationId:authorization.operationId,removedFiles:0,missingFiles:2,reclaimedBytes:0});
      expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_storage_retention_events WHERE operation_id=$1',[authorization.operationId])).rows[0].n).toBe(2);
    });}finally{await rm(root,{recursive:true,force:true});}
  });
  it('refuses changed files and symlinks without deleting any unapproved object',async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-retention-')),key=`discovery/jobs/${'a'.repeat(64)}`;
    try{await mkdir(join(root,key),{recursive:true});await writeFile(join(root,key,'file'),'original');
      const manifest=await scratchManifest(root,key);await writeFile(join(root,key,'file'),'changed file');
      await expect(removeScratch(root,key,manifest)).rejects.toThrow('changed');expect(await readFile(join(root,key,'file'),'utf8')).toBe('changed file');
      await symlink(join(root,key,'file'),join(root,key,'link'));await expect(scratchManifest(root,key)).rejects.toThrow('Unsafe');
      await expect(scratchManifest(root,'discovery/jobs/../artifacts')).rejects.toThrow('Invalid');
    }finally{await rm(root,{recursive:true,force:true});}
  });
});
