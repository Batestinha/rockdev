import {createServer} from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import pg from 'pg';
import {afterAll,describe,expect,it} from 'vitest';
import {canonicalFactsJson,RockdevCatalogProjectionV1Schema} from '@topomare/rockdev-contracts';
import {RockdevPhotoService,type RockdevMediaGateway} from '../src/rockdev/photo-service.js';
import {RockdevTopoWorkflowService} from '../src/rockdev/topo-workflow-service.js';
import type {AccessService} from '../src/access-service.js';
import {CatalogProjectionProducer} from '../src/rockdev/catalog-projection.js';

const url=process.env.ROCKDEV_TEST_DATABASE_URL;
const admin=new pg.Pool({connectionString:url});
const runtime=new pg.Pool({connectionString:url,options:'-c role=rockdev_api'});
afterAll(async()=>{await runtime.end();await admin.end();});

describe.skipIf(!url)('automatic projection against PostGIS',()=>{
  it('backfills only advanced places, reconciles changes, and retries snapshots in order',async()=>{
    const creator=randomUUID(),first=randomUUID(),second=randomUUID(),unfinished=randomUUID();
    await admin.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-projection-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),creator]);
    for(const id of [first,second,unfinished])
      await admin.query(`INSERT INTO rockdev.boulders
        (id,site_id,name,source_kind,created_by,place_epoch,location,position_source,
         creation_origin,standalone_lifecycle,feature_kind,membership_mode)
        VALUES($1,NULL,'Projection fixture','DIRECT',$2,2,ST_SetSRID(ST_Point(-8.5,40),4326),
          'MANUAL','DIRECT','DEVELOPMENT_STARTED','BOULDER','AUTOMATIC')`,[id,creator]);
    const access={check:async()=>({allowed:true}),currentActor:()=>({topomareUserId:creator})} as unknown as AccessService;
    const gateway:RockdevMediaGateway={
      authorizeUpload:async()=>({uploadUrl:'https://fixture.invalid/upload',uploadMethod:'PUT',requiredHeaders:{}}),
      finalizeUpload:async()=>({objectKey:`sha256/aa/${'a'.repeat(64)}`,sha256:'a'.repeat(64),byteSize:2048,mimeType:'image/jpeg',
        width:100,height:100,canonicalPixelSha256:'b'.repeat(64),pixelDecoderSha256:'c'.repeat(64),verifiedAt:new Date().toISOString()}),
      authorizeRead:async()=>({url:'https://fixture.invalid/photo',expiresAt:new Date(Date.now()+60000).toISOString()}),
    };
    const photos=new RockdevPhotoService(runtime,access,gateway),problems=new Map<string,string>();
    for(const id of [first,second]){
      const upload=await photos.createUploadIntent(creator,id,{mutationId:randomUUID(),fileName:'fixture.jpg',byteSize:2048,
        mimeType:'image/jpeg',sha256:'a'.repeat(64),width:100,height:100,capturedAt:new Date().toISOString()});
      const saved=await photos.completeUpload(creator,upload.uploadId,{});
      const drawing=await photos.startTopo(creator,saved.photoId,{expectedBackgroundPixelSha256:'b'.repeat(64)});
      const line=await photos.createLine(creator,drawing.drawingDocumentId,{mutationId:randomUUID(),problemName:'Unfinished drawing',
        description:'A climbing problem without a verified render',observedAt:new Date().toISOString(),characteristics:[{key:'LANDING',valueSchemaVersion:1,value:{stars:2}},{key:'HIGHBALL',valueSchemaVersion:1,value:{heightMetres:6}}]});
      problems.set(id,line.lineId);
      await admin.query("UPDATE rockdev.boulders SET standalone_lifecycle='DEVELOPMENT_ADVANCED',aggregate_revision=aggregate_revision+1 WHERE id=$1",[id]);
    }
    const {sector,area,region}=(await admin.query(`SELECT b.parent_place_id sector,s.parent_id area,a.parent_id region
      FROM rockdev.boulders b JOIN rockdev.development_place_containers s ON s.id=b.parent_place_id
      JOIN rockdev.development_place_containers a ON a.id=s.parent_id WHERE b.id=$1`,[first])).rows[0];

    let available=false;
    const received:number[]=[];
    const server=createServer(async(req,res)=>{
      let bytes='';for await(const part of req)bytes+=part;
      const payload=RockdevCatalogProjectionV1Schema.parse(JSON.parse(bytes));
      received.push(payload.revision);
      if(!available){res.writeHead(503);res.end();return;}
      expect(req.headers.authorization).toBe('Bearer isolated-projection-token');
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({schemaVersion:1,contract:'rockdb.projection-receipt.v1',sourceId:payload.sourceId,
        snapshotId:payload.snapshotId,revision:payload.revision,
        sha256:createHash('sha256').update(canonicalFactsJson(payload)).digest('hex'),
        nodeCount:payload.nodes.length,receivedAt:new Date().toISOString()}));
    });
    await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
    try{
      const address=server.address();if(!address||typeof address==='string')throw Error('missing fixture port');
      const producer=new CatalogProjectionProducer(runtime,`http://127.0.0.1:${address.port}`,'isolated-projection-token');
      await producer.capture();
      const snapshot=async()=>RockdevCatalogProjectionV1Schema.parse((await admin.query('SELECT payload FROM rockdev.catalog_projection_snapshots ORDER BY revision DESC LIMIT 1')).rows[0].payload);
      const initial=await snapshot(),ids=initial.nodes.map(n=>n.id);
      expect(ids).toEqual(expect.arrayContaining([region,area,sector,first,second]));
      expect(ids).not.toContain(unfinished);expect(new Set(ids).size).toBe(ids.length);
      for(const id of [region,area,sector]){
        const boundary=initial.nodes.find(n=>n.id===id)?.extent;
        expect(boundary, 'automatic container boundary '+id).not.toBeNull();
        expect(['Polygon','MultiPolygon']).toContain((boundary as {type:string}).type);
      }
      expect(initial.nodes.find(n=>n.id===area)?.rootIds).toEqual(expect.arrayContaining([first,second]));
      expect(initial.nodes.find(n=>n.id===first)?.media).toEqual(expect.arrayContaining([expect.objectContaining({kind:'PHOTO',status:'READY'}),expect.objectContaining({kind:'TOPO',status:'PENDING'})]));
      expect(ids).toContain(problems.get(first));
      const publishedProblem=initial.nodes.find(n=>n.id===problems.get(first))!;
      expect(publishedProblem.description).toBe('A climbing problem without a verified render');
      expect(publishedProblem.details.characteristics).toEqual([{key:'LANDING',valueSchemaVersion:1,resolution:'DIRECT',value:{stars:2}},{key:'HIGHBALL',valueSchemaVersion:1,resolution:'DIRECT',value:{heightMetres:6}}]);
      expect(initial.nodes.find(n=>n.id===first)!.details.characteristics).toBeUndefined();
      await producer.capture();expect((await snapshot()).revision).toBe(initial.revision);
      await admin.query("UPDATE rockdev.boulders SET standalone_lifecycle='DEVELOPMENT_STARTED',aggregate_revision=aggregate_revision+1 WHERE id=$1",[first]);
      await producer.capture();const next=await snapshot();
      expect(next.revision).toBe(initial.revision+1);expect(next.nodes.map(n=>n.id)).not.toContain(first);
      expect(next.nodes.map(n=>n.id)).toEqual(expect.arrayContaining([second,area]));
      await producer.deliver();
      const oldest=(await admin.query('SELECT revision,attempts,delivered_at FROM rockdev.catalog_projection_outbox WHERE delivered_at IS NULL ORDER BY revision LIMIT 1')).rows[0];
      expect(oldest.attempts).toBe(1);expect(oldest.delivered_at).toBeNull();
      await producer.deliver();expect(received).toHaveLength(1);
      available=true;
      await admin.query("UPDATE rockdev.catalog_projection_outbox SET next_attempt_at=clock_timestamp() WHERE revision=$1",[oldest.revision]);
      for(let i=0;i<next.revision;i++)await producer.deliver();
      expect(received.slice(1)).toEqual(Array.from({length:next.revision},(_,i)=>i+1));
      expect((await admin.query('SELECT count(*)::int count FROM rockdev.catalog_projection_outbox WHERE delivered_at IS NULL')).rows[0].count).toBe(0);
      await expect(admin.query('DELETE FROM rockdev.catalog_projection_snapshots')).rejects.toThrow('immutable');
      await new RockdevTopoWorkflowService(runtime,photos).archiveProblem(creator,problems.get(second)!,{mutationId:randomUUID(),reason:'Fixture withdrawn'});
      await admin.query("UPDATE rockdev.photo_submissions SET archived_at=clock_timestamp(),archived_by=$2,archive_reason='Fixture archive' WHERE boulder_id=$1",[second,creator]);
      await admin.query("UPDATE rockdev.boulders SET standalone_lifecycle='BUSTED',aggregate_revision=aggregate_revision+1 WHERE id=$1",[second]);
      await producer.capture();expect((await snapshot()).nodes.map(n=>n.id)).not.toContain(second);
    }finally{await new Promise<void>(r=>server.close(()=>r()));}
  },30_000);
});
