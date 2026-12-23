import {createHash,randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import Fastify from 'fastify';
import {describe,expect,it} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {registerExplorerProvider} from '../src/rockdev/explorer-provider.js';
import {CatalogProjectionProducer} from '../src/rockdev/catalog-projection.js';
import {RockdevPhotoService,type RockdevMediaGateway} from '../src/rockdev/photo-service.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('RockDB Explorer media provider over HTTP and PostGIS',()=>{
  it('requires an independent credential and immutable projection proof; fails closed on upstream errors and corrupt bytes, then recovers',async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const bytes=Buffer.from('isolated protected media content'),sha=createHash('sha256').update(bytes).digest('hex');
      let mode='valid',reads=0;
      const source=createServer((request,response)=>{
        reads++;
        if(mode==='disconnect'){request.socket.destroy();return;}
        if(mode==='unavailable'){response.writeHead(503);response.end('unavailable');return;}
        if(mode==='redirect'){response.writeHead(302,{location:'/must-not-follow'});response.end();return;}
        response.setHeader('content-type','image/jpeg');
        response.end(mode==='corrupt'?Buffer.alloc(bytes.length,7):mode==='oversized'?Buffer.concat([bytes,bytes]):
          mode==='short'?bytes.subarray(0,-1):bytes);
      });
      await new Promise<void>(resolve=>source.listen(0,'127.0.0.1',resolve));
      const address=source.address();if(!address||typeof address==='string')throw Error('Fixture port missing');
      const origin=`http://127.0.0.1:${address.port}`;
      const gateway:RockdevMediaGateway={
        authorizeUpload:async()=>({uploadUrl:origin,uploadMethod:'PUT',requiredHeaders:{}}),
        finalizeUpload:async()=>({objectKey:`sha256/${sha.slice(0,2)}/${sha}`,sha256:sha,byteSize:bytes.length,
          mimeType:'image/jpeg',width:4,height:3,canonicalPixelSha256:'b'.repeat(64),pixelDecoderSha256:'c'.repeat(64),verifiedAt:new Date().toISOString()}),
        authorizeRead:async()=>({url:origin+'/photo',expiresAt:new Date(Date.now()+60_000).toISOString()}),
      };
      const server=Fastify();
      try {
        const actor=randomUUID(),place=randomUUID();
        await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-media-provider-test',$2) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",[sha,actor]);
        await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
          position_source,creation_origin,standalone_lifecycle,feature_kind,membership_mode)
          VALUES($1,NULL,'Provider fixture','DIRECT',$2,2,ST_SetSRID(ST_Point(-8.5,40),4326),
            'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER','AUTOMATIC')`,[place,actor]);
        await owner.query('SET LOCAL ROLE rockdev_api');
        const photos=new RockdevPhotoService(pool,{check:async()=>({allowed:true})} as never,gateway);
        const upload=await photos.createUploadIntent(actor,place,{mutationId:randomUUID(),fileName:'fixture.jpg',byteSize:bytes.length,
          mimeType:'image/jpeg',sha256:sha,width:4,height:3,capturedAt:new Date().toISOString()});
        const saved=await photos.completeUpload(actor,upload.uploadId,{});
        const drawing=await photos.startTopo(actor,saved.photoId,{expectedBackgroundPixelSha256:'b'.repeat(64)});
        await photos.createLine(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),problemName:'Provider fixture problem',
          description:'Synthetic active problem required for advanced lifecycle',observedAt:new Date().toISOString(),characteristics:[]});
        registerExplorerProvider({server,pool,token:'isolated-explorer-credential',media:gateway,
          layers:{lneg:{layer:async()=>({availability:'UNAVAILABLE'})}} as never});
        const provider=await server.listen({host:'127.0.0.1',port:0});
        const endpoint=provider+'/v1/providers/rockdb-explorer/media/'+sha;
        const headers={authorization:'Bearer isolated-explorer-credential'};
        for(const auth of [{},{authorization:'Bearer unrelated-service-token'},{...headers,cookie:'browser=fixture'}]) {
          expect((await fetch(endpoint,{headers:auth})).status).toBe(401);
        }
        expect((await fetch(endpoint,{headers})).status).toBe(404); // Stored bytes alone confer no provider access.
        expect(reads).toBe(0);
        const proofBody={requestId:randomUUID(),assetId:saved.photoId,versionId:null};
        const proofResponse=await fetch(provider+'/v1/providers/rockdb-explorer/climbing-media-proof',{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(proofBody)});
        expect(proofResponse.status).toBe(200);
        expect(await proofResponse.json()).toMatchObject({requestId:proofBody.requestId,placeId:place,
          media:{assetId:saved.photoId,provider:'ROCKDEV',kind:'PHOTO',sha256:sha,byteSize:bytes.length}});
        const canonicalEndpoint=provider+'/v1/providers/rockdb-explorer/media/climbing/'+saved.photoId+'/photo/'+sha;
        expect((await fetch(canonicalEndpoint)).status).toBe(401);
        expect(Buffer.from(await (await fetch(canonicalEndpoint,{headers})).arrayBuffer())).toEqual(bytes);
        expect((await fetch(canonicalEndpoint.replace(sha,'f'.repeat(64)),{headers})).status).toBe(404);
        await owner.query('RESET ROLE');
        await owner.query("UPDATE rockdev.boulders SET standalone_lifecycle='DEVELOPMENT_ADVANCED',aggregate_revision=aggregate_revision+1 WHERE id=$1",[place]);
        await owner.query('SET LOCAL ROLE rockdev_api');
        await new CatalogProjectionProducer(pool,'http://127.0.0.1:1','unused-fixture-token').capture();
        const valid=await fetch(endpoint,{headers});
        expect(valid.status).toBe(200);expect(valid.headers.get('x-content-sha256')).toBe(sha);
        expect(valid.headers.get('cache-control')).toBe('no-store');
        expect(Buffer.from(await valid.arrayBuffer())).toEqual(bytes);
        for(mode of ['unavailable','disconnect','redirect','corrupt','short','oversized']) {
          const before=reads,response=await fetch(endpoint,{headers});
          expect(response.status,mode).toBe(500);
          expect(await response.text()).not.toContain(bytes.toString());
          expect(reads-before,mode).toBe(1);
        }
        mode='valid';
        expect(Buffer.from(await (await fetch(endpoint,{headers})).arrayBuffer())).toEqual(bytes);
        expect((await fetch(endpoint.replace(sha,'f'.repeat(64)),{headers})).status).toBe(404);
      } finally {
        await server.close();
        await new Promise<void>((resolve,reject)=>source.close(error=>error?reject(error):resolve()));
      }
    });
  },30_000);
});
