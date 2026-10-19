import {createHash,randomUUID} from 'node:crypto';
import {access,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import sharp from 'sharp';
import {z} from 'zod';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import type {MediaCleanupClaim,MediaCleanupGatewayReceipt} from '@topomare/rockdev-contracts';
import {createMediaGatewayServer} from '../../media-gateway/src/server.js';
import {pixelDecoderSha256} from '../../media-gateway/src/decoder.js';
import type {MediaGatewayConfig} from '../../media-gateway/src/config.js';
import {MediaRetentionDatabase} from '../src/database.js';
import {MediaRetentionGatewayClient} from '../src/gateway.js';
import {MediaRetentionWorker} from '../src/worker.js';

const url=process.env.ROCKDEV_TEST_DATABASE_URL;
describe.skipIf(!url)('retention ledger → worker → HTTP gateway → protected storage',()=>{
  let owner:pg.Pool,restricted:pg.Pool,database:MediaRetentionDatabase;
  let imageNumber=0;
  beforeAll(async()=>{
    const parsed=new URL(url!);
    if(process.env.ROCKDEV_INTEGRATION_ISOLATED!=='1'||parsed.hostname!=='127.0.0.1'||
      parsed.port!==process.env.ROCKDEV_TEST_DATABASE_PORT||parsed.pathname!=='/rockdev') throw Error('Owned fixture required');
    owner=new pg.Pool({connectionString:url,max:2});
    const password=randomUUID(); // UUID alphabet is safe in this fixture-only DDL.
    await owner.query(`ALTER ROLE rockdev_media_retention_worker PASSWORD '${password}'`);
    parsed.username='rockdev_media_retention_worker';parsed.password=password;
    restricted=new pg.Pool({connectionString:parsed.href,max:4});
    database=new MediaRetentionDatabase(restricted);
    await database.assertAccessBoundary();
  });
  afterAll(async()=>{await restricted?.end();await owner?.end();});

  async function fixture(run:(f:{requestId:string;blobId:string;root:string;objectPath:string;bytes:Buffer;
    gateway:MediaRetentionGatewayClient;origin:string;config:MediaGatewayConfig;restart:()=>Promise<void>})=>Promise<void>) {
    const root=await mkdtemp(join(tmpdir(),'rockdev-retention-e2e-'));
    console.info(JSON.stringify({owner:'retention-integration',root,removalCondition:'fixture finally'}));
    const config:MediaGatewayConfig={httpHost:'127.0.0.1',httpPort:0,publicOrigin:'https://media.test.invalid',
      rockdevOrigin:'https://rockdev.test.invalid',dataRoot:root,serviceToken:'s'.repeat(48),retentionServiceToken:'r'.repeat(48),
      merginImportToken:'m'.repeat(48),merginProtectedPromotionToken:'p'.repeat(48),drawpileExportWriteToken:'e'.repeat(48),
      drawpileReadAuthorizationToken:'d'.repeat(48),rockdbSourceToken:'c'.repeat(48),capabilityHmacKey:Buffer.alloc(32,7),
      pixelDecoderSha256:pixelDecoderSha256(),maxUploadBytes:1_000_000,maxPixels:1000,maxUploadAuthorizationSeconds:900,
      readAuthorizationSeconds:300,maxConcurrentFinalizations:2,maxConcurrentUploads:2,maxConcurrentReads:2,maxConcurrentSourceWrites:2};
    let server:Awaited<ReturnType<typeof createMediaGatewayServer>>|undefined;
    let requestId:string|undefined;
    try {
      server=await createMediaGatewayServer({config});
      const origin=await server.listen({host:'127.0.0.1',port:0});
      const post=async(path:string,body:unknown)=>{
        const response=await fetch(origin+path,{method:'POST',headers:{authorization:`Bearer ${config.serviceToken}`,
          'content-type':'application/json'},body:JSON.stringify(body)});
        expect(response.status).toBe(200);return response.json();
      };
      const bytes=await sharp({create:{width:4,height:3,channels:3,background:{r:++imageNumber,g:20,b:60}}}).png().toBuffer();
      const sha256=createHash('sha256').update(bytes).digest('hex'),uploadId=randomUUID(),blobId=randomUUID();
      const authorization=z.object({uploadUrl:z.string().url(),requiredHeaders:z.record(z.string())}).parse(
        await post('/v1/upload-authorizations',{schemaVersion:1,uploadId,stagedObjectKey:`staged/rockdev/${uploadId}`,
        expectedSha256:sha256,expectedByteSize:bytes.length,expectedMimeType:'image/png',expectedWidth:4,expectedHeight:3,
        expiresAt:new Date(Date.now()+300_000).toISOString()}));
      const upload=new URL(authorization.uploadUrl);
      expect((await fetch(origin+upload.pathname+upload.search,{method:'PUT',
        headers:{origin:config.rockdevOrigin,...authorization.requiredHeaders},body:new Uint8Array(bytes)})).status).toBe(204);
      const object=z.object({objectKey:z.literal(`sha256/${sha256.slice(0,2)}/${sha256}`),sha256:z.literal(sha256),
        byteSize:z.literal(bytes.length),mimeType:z.literal('image/png'),width:z.literal(4),height:z.literal(3),
        verifiedAt:z.string().datetime({offset:true})}).parse(
          await post(`/v1/uploads/${uploadId}/finalize`,{schemaVersion:1,uploadId,stagedObjectKey:`staged/rockdev/${uploadId}`}));
      await owner.query(`INSERT INTO rockdev.media_blobs(id,object_key,sha256,byte_size,mime_type,width,height,verified_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[blobId,object.objectKey,sha256,object.byteSize,object.mimeType,object.width,object.height,object.verifiedAt]);
      const actor=randomUUID();
      requestId=(await owner.query("SELECT rockdev.schedule_media_blob_purge($1,$2,'Isolated retention integration','1 day') id",[blobId,actor])).rows[0].id;
      await expect(owner.query("SELECT rockdev.review_media_cleanup_request($1,$2,true,'Independent review','1 day')",[requestId,actor])).rejects.toThrow('independent reviewer');
      await owner.query("SELECT rockdev.review_media_cleanup_request($1,$2,true,'Independent review','1 day')",[requestId,randomUUID()]);
      expect(await database.claim(randomUUID(),60)).toBeUndefined();
      // Age ONLY this disposable fixture's clock fields. All runtime operations below
      // use the unmodified functions and restored immutable-evidence trigger.
      const client=await owner.connect();
      try {
        await client.query('BEGIN');
        await client.query('ALTER TABLE rockdev.media_cleanup_requests DISABLE TRIGGER rockdev_media_cleanup_request_evidence_immutable');
        await client.query(`UPDATE rockdev.media_cleanup_requests SET requested_at=requested_at-interval '2 days',
          reviewed_at=reviewed_at-interval '2 days',not_before=not_before-interval '2 days' WHERE id=$1`,[requestId]);
        await client.query('ALTER TABLE rockdev.media_cleanup_requests ENABLE TRIGGER rockdev_media_cleanup_request_evidence_immutable');
        await client.query('COMMIT');
      } catch(error) {await client.query('ROLLBACK');throw error;} finally {client.release();}
      const gateway=new MediaRetentionGatewayClient(origin,config.retentionServiceToken,5000);
      await run({requestId:requestId!,blobId,root,bytes,objectPath:join(root,'objects','sha256',sha256.slice(0,2),sha256),gateway,origin,config,
        restart:async()=>{await server!.close();server=await createMediaGatewayServer({config});await server.listen({host:'127.0.0.1',port:Number(new URL(origin).port)});}});
    } finally {
      // Keep the immutable request/evidence until the disposable database is
      // removed. A request that reached the gateway cannot safely be cancelled.
      try {await server?.close();} finally {await rm(root,{recursive:true,force:true});}
    }
  }
  const worker=(gateway:MediaRetentionGatewayClient,db=database)=>new MediaRetentionWorker(db,gateway,{workerInstanceId:randomUUID(),leaseSeconds:60});
  const state=async(id:string)=>(await owner.query('SELECT * FROM rockdev.media_cleanup_requests WHERE id=$1',[id])).rows[0];

  it('deletes only reviewed eligible bytes and retains immutable completion, audit and outbox evidence',async()=>{
    await fixture(async f=>{
      await expect(restricted.query('SELECT * FROM rockdev.media_blobs')).rejects.toThrow('permission denied');
      expect(await worker(f.gateway).runOnce()).toBe(true);
      expect(await state(f.requestId)).toMatchObject({state:'COMPLETED',completion_disposition:'ON_TIME'});
      await expect(access(f.objectPath)).rejects.toMatchObject({code:'ENOENT'});
      expect((await owner.query('SELECT purged_at FROM rockdev.media_blobs WHERE id=$1',[f.blobId])).rows[0].purged_at).toBeInstanceOf(Date);
      for(const [table,where] of [['media_cleanup_events',"request_id=$1 AND event_kind='COMPLETED'"],
        ['audit_events',"target_id=$1 AND action='rockdev.media.cleanup.completed'"],
        ['outbox',"aggregate_id=$1 AND topic='rockdev.media.cleanup.completed'"]]) {
        expect((await owner.query(`SELECT count(*)::int n FROM rockdev.${table} WHERE ${where}`,[f.requestId])).rows[0].n).toBe(1);
      }
      await expect(owner.query('DELETE FROM rockdev.media_cleanup_events WHERE request_id=$1',[f.requestId])).rejects.toThrow();
      await expect(owner.query("UPDATE rockdev.media_cleanup_requests SET target_binding_sha256=repeat('f',64) WHERE id=$1",[f.requestId])).rejects.toThrow('cannot be changed');
      expect(await worker(f.gateway).runOnce()).toBe(false);
    });
  });
  it('allows only one worker to claim a target and rejects a mismatched completion receipt',async()=>{
    await fixture(async f=>{
      const claims=await Promise.all([database.claim(randomUUID(),60),database.claim(randomUUID(),60)]);
      expect(claims.filter(Boolean)).toHaveLength(1);
      const claim=claims.find(Boolean)!;
      const receipt=await f.gateway.purge(claim);
      await expect(database.complete(claim,{...receipt,targetBindingSha256:'f'.repeat(64)})).rejects.toThrow();
      expect((await state(f.requestId)).state).toBe('CLAIMED');
      await database.complete(claim,receipt);await database.complete(claim,receipt);
      expect((await state(f.requestId)).state).toBe('COMPLETED');
    });
  });
  it.each(['wrong credential','corrupt storage'] as const)('retains data and retry evidence after %s',async mode=>{
    await fixture(async f=>{
      if(mode==='corrupt storage') await writeFile(f.objectPath,Buffer.alloc(f.bytes.length,7));
      const gateway=mode==='wrong credential'?new MediaRetentionGatewayClient(f.origin,f.config.serviceToken,5000):f.gateway;
      expect(await worker(gateway).runOnce()).toBe(true);
      expect((await readFile(f.objectPath)).length).toBe(f.bytes.length);
      expect(await state(f.requestId)).toMatchObject({state:'APPROVED',completion_receipt:null});
      expect((await owner.query('SELECT purged_at FROM rockdev.media_blobs WHERE id=$1',[f.blobId])).rows[0].purged_at).toBeNull();
      expect((await state(f.requestId)).next_attempt_at).toBeInstanceOf(Date);
    });
  });
  it('recovers a deletion after database completion fails and the gateway restarts without deleting twice',async()=>{
    await fixture(async f=>{
      const interrupted={claim:database.claim.bind(database),fail:database.fail.bind(database),
        complete:async(_claim:MediaCleanupClaim,_receipt:MediaCleanupGatewayReceipt)=>{throw Error('Synthetic lost database connection');}};
      const first=new MediaRetentionWorker(interrupted,f.gateway,{workerInstanceId:randomUUID(),leaseSeconds:60});
      await expect(first.runOnce()).rejects.toThrow('Synthetic lost database connection');
      const receipt=await readFile(join(f.root,'cleanup-receipts',`${f.requestId}.json`),'utf8');
      expect((await state(f.requestId)).state).toBe('CLAIMED');
      await expect(access(f.objectPath)).rejects.toMatchObject({code:'ENOENT'});
      await f.restart();
      // Simulate the wait for lease expiry; the original immutable claim event remains intact.
      await owner.query("UPDATE rockdev.media_cleanup_requests SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[f.requestId]);
      expect(await worker(f.gateway).runOnce()).toBe(true);
      expect(await state(f.requestId)).toMatchObject({state:'COMPLETED',completion_disposition:'LATE_RECONCILED'});
      expect(await readFile(join(f.root,'cleanup-receipts',`${f.requestId}.json`),'utf8')).toBe(receipt);
    });
  });
});
