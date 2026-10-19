import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import pg from 'pg';
import {afterAll,describe,expect,it} from 'vitest';
import {canonicalFactsJson,RockdevCatalogProjectionV1Schema,RockdevCatalogProjectionV2Schema,WorkFeedV1Schema,type RockdevCatalogProjectionV2} from '@topomare/rockdev-contracts';
import {CatalogProjectionProducer} from '../src/rockdev/catalog-projection.js';
import {completeCutover,pauseProjection,requestCutover} from '../src/rockdev/catalog-projection-cutover.js';
import {PlacePublicationService} from '../src/rockdev/publication-service.js';
import {RockdevPhotoService,type RockdevMediaGateway} from '../src/rockdev/photo-service.js';
import {RockdevTopoWorkflowService} from '../src/rockdev/topo-workflow-service.js';
import type {AccessService} from '../src/access-service.js';

const url=process.env.ROCKDEV_TEST_DATABASE_URL;
const admin=new pg.Pool({connectionString:url});
const runtime=new pg.Pool({connectionString:url,options:'-c role=rockdev_api'});
afterAll(async()=>{await runtime.end();await admin.end();});
const sha=(v:unknown)=>createHash('sha256').update(canonicalFactsJson(v)).digest('hex');

describe.skipIf(!url)('publication readiness against PostGIS',()=>{
  it('fresh migrations start in v1 with readiness, audit and cutover state',async()=>{
    const state=(await admin.query('SELECT contract_mode,cutover_id FROM rockdev.catalog_projection_state WHERE singleton')).rows[0];
    expect(state).toEqual({contract_mode:'V1',cutover_id:null});
    for(const table of ['place_publication_readiness','place_publication_events','place_publication_mutations','catalog_projection_snapshot_members'])
      expect((await admin.query("SELECT has_table_privilege('rockdev_api','rockdev.'||$1,'INSERT') ok",[table])).rows[0].ok).toBe(true);
  });

  it('approves at any active stage, cuts over from the confirmed v1 head, and chains v2 strictly',async()=>{
    const creator=randomUUID(),curator=randomUUID();
    const [advanced,busted,potential,started,gone,hidden]=Array.from({length:6},()=>randomUUID());
    for(const [i,id] of [advanced,busted,potential,started,gone,hidden].entries())
      await admin.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,position_source,creation_origin,standalone_lifecycle,feature_kind,membership_mode)
        VALUES($1,NULL,$3,'DIRECT',$2,2,ST_SetSRID(ST_Point(-8.5+$4::float8*0.00005,40),4326),'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER','AUTOMATIC')`,
        [id,creator,`Readiness fixture ${i}`,i]);
    // Started and advanced boulders require an active problem; adding one starts development automatically.
    const access={check:async()=>({allowed:true}),currentActor:()=>({topomareUserId:creator})} as unknown as AccessService;
    const gateway:RockdevMediaGateway={
      authorizeUpload:async()=>({uploadUrl:'https://fixture.invalid/upload',uploadMethod:'PUT',requiredHeaders:{}}),
      finalizeUpload:async()=>({objectKey:`sha256/aa/${'a'.repeat(64)}`,sha256:'a'.repeat(64),byteSize:2048,mimeType:'image/jpeg',
        width:100,height:100,canonicalPixelSha256:'b'.repeat(64),pixelDecoderSha256:'c'.repeat(64),verifiedAt:new Date().toISOString()}),
      authorizeRead:async()=>({url:'https://fixture.invalid/photo',expiresAt:new Date(Date.now()+60000).toISOString()}),
    };
    const photos=new RockdevPhotoService(runtime,access,gateway),problems=new Map<string,string>();
    for(const id of [advanced,busted,started]){
      const upload=await photos.createUploadIntent(creator,id,{mutationId:randomUUID(),fileName:'fixture.jpg',byteSize:2048,
        mimeType:'image/jpeg',sha256:'a'.repeat(64),width:100,height:100,capturedAt:new Date().toISOString()});
      const saved=await photos.completeUpload(creator,upload.uploadId,{});
      const drawing=await photos.startTopo(creator,saved.photoId,{expectedBackgroundPixelSha256:'b'.repeat(64)});
      problems.set(id,(await photos.createLine(creator,drawing.drawingDocumentId,{mutationId:randomUUID(),problemName:'Readiness problem',
        description:'A fixture problem',observedAt:new Date().toISOString(),characteristics:[]})).lineId);
    }
    for(const id of [advanced,busted])await admin.query("UPDATE rockdev.boulders SET standalone_lifecycle='DEVELOPMENT_ADVANCED',aggregate_revision=aggregate_revision+1 WHERE id=$1",[id]);
    expect((await admin.query('SELECT standalone_lifecycle FROM rockdev.boulders WHERE id=$1',[started])).rows[0].standalone_lifecycle).toBe('DEVELOPMENT_STARTED');
    const {sector,area}=(await admin.query(`SELECT b.parent_place_id sector,s.parent_id area FROM rockdev.boulders b JOIN rockdev.development_place_containers s ON s.id=b.parent_place_id WHERE b.id=$1`,[advanced])).rows[0];
    expect((await admin.query('SELECT count(DISTINCT parent_place_id)::int n FROM rockdev.boulders WHERE id=ANY($1::uuid[])',[[advanced,potential,started]])).rows[0].n).toBe(1);

    let v1Available=true,dropCutoverAck=true,v2Available=true;const v1:number[]=[],v2:RockdevCatalogProjectionV2[]=[],cutoverIds:string[]=[];
    let head:{snapshotId:string;revision:number;sha256:string;contract:string}|null=null,fencedAt:string|null=null;
    const reply=(res:ServerResponse,body:unknown)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(body));};
    const server=createServer(async(req:IncomingMessage,res)=>{
      let bytes='';for await(const part of req)bytes+=part;
      expect(req.headers.authorization).toBe('Bearer isolated-projection-token-000000000000');
      if(req.url==='/api/v1/rockdev-projections'){const p=RockdevCatalogProjectionV1Schema.parse(JSON.parse(bytes));v1.push(p.revision);
        if(fencedAt||!v1Available){res.writeHead(fencedAt?409:503);res.end();return;}
        head={snapshotId:p.snapshotId,revision:p.revision,sha256:sha(p),contract:p.contract};
        return reply(res,{schemaVersion:1,contract:'rockdb.projection-receipt.v1',sourceId:p.sourceId,snapshotId:p.snapshotId,revision:p.revision,sha256:sha(p),nodeCount:p.nodes.length,receivedAt:new Date().toISOString()});}
      if(req.url==='/api/v1/rockdev-projections/cutover'){const r=JSON.parse(bytes);cutoverIds.push(r.cutoverId);fencedAt??=new Date().toISOString();
        if(dropCutoverAck){dropCutoverAck=false;res.destroy();return;}
        return reply(res,{schemaVersion:1,contract:'rockdb.projection-cutover-receipt.v1',sourceId:r.sourceId,cutoverId:r.cutoverId,acceptedContract:r.acceptedContract,fencedAt,head});}
      if(req.url==='/api/v2/rockdev-projections'){const p=RockdevCatalogProjectionV2Schema.parse(JSON.parse(bytes));
        if(!v2Available){res.writeHead(503);res.end();return;}
        const last=v2.at(-1);if(last)expect(p.previousSha256).toBe(sha(last));v2.push(p);
        return reply(res,{schemaVersion:2,contract:'rockdb.projection-receipt.v2',sourceId:p.sourceId,snapshotId:p.snapshotId,revision:p.revision,sha256:sha(p),
          nodeCount:p.nodes.length,receivedAt:new Date().toISOString(),skippedRevisions:p.transition?.skippedRevisions.length??0});}
      res.writeHead(404);res.end();
    });
    await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
    try{
      const address=server.address();if(!address||typeof address==='string')throw Error('missing fixture port');
      const endpoint={origin:`http://127.0.0.1:${address.port}`,token:'isolated-projection-token-000000000000'};
      const producer=new CatalogProjectionProducer(runtime,endpoint.origin,endpoint.token),publication=new PlacePublicationService(runtime);
      const latest=async()=>(await admin.query('SELECT revision,sha256,payload FROM rockdev.catalog_projection_snapshots ORDER BY revision DESC LIMIT 1')).rows[0];
      const bump=(id:string,set='name=name')=>admin.query(`UPDATE rockdev.boulders SET ${set},aggregate_revision=aggregate_revision+1 WHERE id=$1`,[id]);
      const approve=(id:string,expectedRevision=0,key:string=randomUUID())=>publication.mutate(curator,id,'APPROVE',{idempotencyKey:key,expectedRevision});
      const drain=async()=>{for(let i=0;i<10;i++){await admin.query('UPDATE rockdev.catalog_projection_outbox SET next_attempt_at=clock_timestamp() WHERE delivered_at IS NULL');await producer.deliver();}};

      // v1: stage-based roots. A curator can pre-approve, but delivery still follows stage.
      await producer.capture();await drain();
      const first=await latest();expect(head?.revision).toBe(Number(first.revision));
      expect(RockdevCatalogProjectionV1Schema.parse(first.payload).nodes.filter(n=>!n.context).map(n=>n.id).sort()).toEqual([advanced,busted].sort());
      const pre=await approve(potential);
      expect(pre).toMatchObject({policy:'STAGE_ADVANCED',delivery:'NOT_ENABLED',readiness:{state:'APPROVED',revision:1,origin:'CURATOR',approvedBy:curator}});
      expect(await publication.status(advanced,false)).toMatchObject({policy:'STAGE_ADVANCED',delivery:'PUBLISHED',canChange:false,readiness:{state:'NOT_ENABLED',revision:0}});

      // Undelivered v1 backlog after the confirmed head.
      v1Available=false;await new RockdevTopoWorkflowService(runtime,photos).archiveProblem(creator,problems.get(busted)!,{mutationId:randomUUID(),reason:'Fixture busted'});
      await bump(busted,"standalone_lifecycle='BUSTED'");await producer.capture();await bump(advanced,"name='Readiness renamed'");await producer.capture();await producer.deliver();
      const backlog=(await admin.query('SELECT revision FROM rockdev.catalog_projection_outbox WHERE delivered_at IS NULL ORDER BY revision')).rows.map(r=>Number(r.revision));
      expect(backlog).toEqual([Number(first.revision)+1,Number(first.revision)+2]);

      await expect(requestCutover(runtime,endpoint)).rejects.toThrow('projection_cutover_requires_paused');
      await expect(completeCutover(runtime)).rejects.toThrow('projection_cutover_receipt_required');
      expect((await pauseProjection(runtime)).mode).toBe('PAUSED');expect((await pauseProjection(runtime)).mode).toBe('PAUSED');
      const sentBefore=v1.length;await bump(started);await producer.capture();await drain();
      expect(v1.length).toBe(sentBefore);expect(Number((await latest()).revision)).toBe(backlog.at(-1));
      expect((await publication.status(advanced,true)).policy).toBe('PAUSED');

      // Lost cutover acknowledgement is replayed with the persisted id.
      await expect(requestCutover(runtime,endpoint)).rejects.toThrow();
      const persisted=(await admin.query('SELECT cutover_id,cutover_receipt FROM rockdev.catalog_projection_state')).rows[0];
      expect(persisted.cutover_id).toBe(cutoverIds[0]);expect(persisted.cutover_receipt).toBeNull();
      const fenced=await requestCutover(runtime,endpoint);
      expect(cutoverIds).toEqual([persisted.cutover_id,persisted.cutover_id]);
      expect(fenced).toMatchObject({mode:'PAUSED',confirmedRevision:Number(first.revision),confirmedSha256:first.sha256});
      await expect(admin.query("UPDATE rockdev.catalog_projection_state SET contract_mode='V1'")).rejects.toThrow('cannot resume contract v1');

      const done=await completeCutover(runtime);
      expect(done).toMatchObject({mode:'V2',backfilled:1,superseded:2});
      expect((await completeCutover(runtime))).toMatchObject({mode:'V2',backfilled:0,superseded:0});
      const readiness=(await admin.query('SELECT place_id,origin,approved_by FROM rockdev.place_publication_readiness ORDER BY origin')).rows;
      expect(readiness).toEqual([{place_id:potential,origin:'CURATOR',approved_by:curator},{place_id:advanced,origin:'V1_MIGRATION',approved_by:null}]);
      expect((await admin.query('SELECT cutover_id FROM rockdev.place_publication_events WHERE place_id=$1',[advanced])).rows).toEqual([{cutover_id:persisted.cutover_id}]);
      expect((await admin.query('SELECT count(*)::int n FROM rockdev.catalog_projection_outbox WHERE superseded_by_cutover=$1 AND delivered_at IS NULL',[persisted.cutover_id])).rows[0].n).toBe(2);
      await expect(admin.query("UPDATE rockdev.catalog_projection_state SET contract_mode='V1'")).rejects.toThrow('cannot leave contract v2');
      await expect(admin.query(`INSERT INTO rockdev.catalog_projection_snapshots(revision,snapshot_id,payload,sha256) VALUES(999,$1,'{"contract":"rockdev.catalog-projection.v1"}',$2)`,
        [randomUUID(),'f'.repeat(64)])).rejects.toThrow('does not match producer mode');

      // First v2 snapshot continues from the confirmed head and names the exact gap.
      await producer.capture();const transition=RockdevCatalogProjectionV2Schema.parse((await latest()).payload);
      expect(transition.revision).toBe(backlog.at(-1)!+1);expect(transition.previousSha256).toBe(first.sha256);
      expect(transition.transition).toEqual({fromContract:'rockdev.catalog-projection.v1',cutoverId:persisted.cutover_id,confirmedRevision:Number(first.revision),
        confirmedSha256:first.sha256,skippedRevisions:backlog});
      const roots=(p:RockdevCatalogProjectionV2)=>p.nodes.filter(n=>!n.context).map(n=>n.id).sort();
      expect(roots(transition)).toEqual([advanced,potential].sort());
      expect(transition.nodes.find(n=>n.id===advanced)?.publication?.origin).toBe('V1_MIGRATION');
      expect(transition.nodes.find(n=>n.id===sector)).toMatchObject({context:true,publication:null});
      await drain();expect(v2.map(p=>p.revision)).toEqual([transition.revision]);expect(v1.length).toBe(sentBefore);
      expect(await publication.status(advanced,true)).toMatchObject({policy:'EXPLICIT_APPROVAL',delivery:'PUBLISHED',
        rockdbItemId:`rockdev:${transition.sourceId}:${advanced}`});
      expect((await publication.status(sector,false)).contextFor.map(r=>r.placeId).sort()).toEqual([advanced,potential].sort());

      // Stage change alone never publishes; approval at the current stage does.
      await bump(started,"standalone_lifecycle='DEVELOPMENT_ADVANCED'");await producer.capture();
      expect(roots(RockdevCatalogProjectionV2Schema.parse((await latest()).payload))).not.toContain(started);
      await bump(started,"standalone_lifecycle='DEVELOPMENT_STARTED'");
      const key=randomUUID(),approved=await approve(started,0,key);
      expect(approved).toMatchObject({delivery:'PENDING_PUBLICATION',readiness:{state:'APPROVED',revision:1}});
      expect(await approve(started,0,key)).toEqual(approved);
      await expect(approve(started,1,key)).rejects.toMatchObject({code:'idempotency_key_reused',status:409});
      await expect(approve(started,0)).rejects.toMatchObject({code:'stale_revision',status:409,detail:{currentRevision:1}});
      expect((await admin.query('SELECT count(*)::int n FROM rockdev.place_publication_events WHERE place_id=$1',[started])).rows[0].n).toBe(1);
      await producer.capture();await drain();
      const chained=v2.at(-1)!;expect(chained.transition).toBeNull();expect(roots(chained)).toContain(started);
      expect((await publication.status(started,true)).delivery).toBe('PUBLISHED');
      await bump(started);expect((await publication.status(started,true)).delivery).toBe('UPDATES_PENDING');
      await producer.capture();await drain();expect((await publication.status(started,true)).delivery).toBe('PUBLISHED');

      // Busted, deleted and quarantined places are excluded and cannot be approved.
      await expect(approve(busted)).rejects.toMatchObject({code:'place_not_eligible',detail:{reason:'BUSTED'}});
      await approve(gone);await approve(hidden);await producer.capture();await drain();
      expect(roots(v2.at(-1)!)).toEqual(expect.arrayContaining([gone,hidden]));
      await admin.query("UPDATE rockdev.boulders SET tombstoned_at=clock_timestamp(),tombstoned_by=$2,tombstone_reason='user_confirmed_mistake',aggregate_revision=aggregate_revision+1 WHERE id=$1",[gone,creator]);
      await admin.query(`INSERT INTO rockdev.product_place_quarantine(id,boulder_id,reason,provenance,quarantined_by) VALUES($1,$2,'Isolated fixture quarantine','{}',$3)`,[randomUUID(),hidden,creator]);
      await producer.capture();await drain();
      expect(roots(v2.at(-1)!)).not.toContain(gone);expect(roots(v2.at(-1)!)).not.toContain(hidden);
      expect(await publication.status(gone,true)).toMatchObject({eligible:false,ineligibleReason:'DELETED'});
      await expect(publication.status(hidden,true)).rejects.toMatchObject({code:'place_not_found',status:404});

      // Withdrawal keeps shared context while another approved place needs it; restoring needs a new approval.
      const preview=await publication.preview(started,'WITHDRAW');
      expect(preview.retainedContext.map(r=>r.placeId)).toEqual(expect.arrayContaining([sector,area]));
      expect(preview.parents.map(r=>r.placeId)).toEqual(expect.arrayContaining([sector,area]));
      expect((await publication.preview(sector,'APPROVE')).excludedDescendants).toBeGreaterThan(0);
      const before=(await publication.status(started,true)).readiness;
      const withdrawn=await publication.mutate(curator,started,'WITHDRAW',{idempotencyKey:randomUUID(),expectedRevision:before.revision});
      expect(withdrawn).toMatchObject({delivery:'WITHDRAWN',readiness:{state:'WITHDRAWN',withdrawnBy:curator}});
      await producer.capture();await drain();
      const after=v2.at(-1)!;expect(roots(after)).not.toContain(started);
      expect(after.nodes.find(n=>n.id===sector)?.rootIds.sort()).toEqual([advanced,potential].sort());
      const restored=await approve(started,withdrawn.readiness.revision);
      expect(restored.readiness).toMatchObject({state:'APPROVED',revision:3,origin:'CURATOR'});expect(restored.readiness.approvalId).not.toBe(before.approvalId);
      await expect(admin.query('UPDATE rockdev.place_publication_events SET origin=origin')).rejects.toThrow('immutable');

      // Delivery failure surfaces on the place and in a curator's work feed.
      v2Available=false;await producer.capture();await producer.deliver();
      expect(await publication.status(started,true)).toMatchObject({delivery:'DELIVERY_FAILED',lastError:'projection_delivery_http_503'});
      const feed=WorkFeedV1Schema.parse(await publication.workFeed(curator,{photo:true,topo:true,curate:true,admin:true}));
      expect(feed.items).toEqual(expect.arrayContaining([expect.objectContaining({kind:'PUBLICATION',id:`publication:${started}`,status:'NEEDS_ATTENTION'})]));
      const creatorFeed=await publication.workFeed(creator,{photo:false,topo:false,curate:false,admin:false});
      expect(creatorFeed.items.every(i=>i.kind==='RECENT_EDIT')).toBe(true);
    }finally{await new Promise<void>(r=>server.close(()=>r()));}
  },60_000);
});
