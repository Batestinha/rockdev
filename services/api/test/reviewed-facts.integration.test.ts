import {RockdevPhotoService,type RockdevMediaGateway} from '../src/rockdev/photo-service.js';
import {randomUUID} from 'node:crypto';
import {afterAll,describe,it,expect} from 'vitest';
import pg,{type PoolClient} from 'pg';
import type {DatabasePool} from '../src/database.js';
import {ReviewedFactsService,reviewedFactDigest} from '../src/rockdev/reviewed-facts-service.js';
import type {ReviewedFactBoundary,FactAuthorization} from '../src/rockdev/reviewed-fact-boundary.js';
import type {ReviewedPlaceDraftV1} from '@topomare/rockdev-contracts';
const url=process.env.ROCKDEV_TEST_DATABASE_URL;
const actor=randomUUID(),pool=url?new pg.Pool({connectionString:url,max:2}):undefined;
afterAll(async()=>{await pool?.end();});
function claim(d:ReviewedPlaceDraftV1):FactAuthorization{return {schemaVersion:1,contract:'platform.reviewed-delivery.v1',id:randomUUID(),
  applicationKey:'rockdev',destination:'rockdb',approvingUserId:actor,payloadSha256:d.payloadSha256,idempotencyKey:d.payload.idempotencyKey};}
const boundary:ReviewedFactBoundary={verify:async()=>{},deliver:async(_id,p)=>({schemaVersion:2,contract:'catalog.approved-delivery.receipt.v2',
  id:randomUUID(),payloadSha256:reviewedFactDigest(p),idempotencyKey:p.idempotencyKey,receivedAt:new Date().toISOString(),revisionIds:p.facts.map(f=>f.revisionId),through:1})};
async function fixture(run:(client:PoolClient,db:DatabasePool)=>Promise<void>){
  if(new URL(url!).pathname!=='/rockdev_scanner_unattended')throw Error('Use the isolated scanner unattended database');
  const client=await pool!.connect();let serial=0;const stack:string[]=[];
  const scoped={query:async(sql:string,args?:unknown[])=>{
    if(/^BEGIN(?:\s|$)/u.test(sql)){const savepoint=`reviewed_facts_${++serial}`;stack.push(savepoint);return client.query(`SAVEPOINT ${savepoint}`);}
    if(sql==='COMMIT')return client.query(`RELEASE SAVEPOINT ${stack.pop()!}`);
    if(sql==='ROLLBACK')return client.query(`ROLLBACK TO SAVEPOINT ${stack.pop()!}`);
    return client.query(sql,args);
  },release:()=>{}} as unknown as PoolClient;
  try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');await client.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'synthetic-reviewed-facts',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);await run(client,{query:client.query.bind(client),connect:async()=>scoped} as unknown as DatabasePool);}
  finally{await client.query('ROLLBACK');client.release();}
}
async function place(client:PoolClient,scanner=false){const id=randomUUID();
  await client.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,position_source,creation_origin,standalone_lifecycle,feature_kind)
    VALUES($1,NULL,'Synthetic reviewed Boulder','DIRECT',$2,2,ST_SetSRID(ST_Point(-9.1,38.4),4326),$3,$4,'POTENTIAL_UNVISITED','BOULDER')`,
    [id,actor,scanner?'DETECTOR':'MANUAL','DIRECT']);return id;}
describe.skipIf(!url)('reviewed place publishing on PostgreSQL',()=>{
  it('includes active problems and protected topo references, and rejects changes made after the preview',async()=>fixture(async(c,db)=>{
    const id=await place(c),sha='a'.repeat(64),pixel='b'.repeat(64);
    const gateway:RockdevMediaGateway={authorizeUpload:async()=>({uploadUrl:'https://media.example/upload',uploadMethod:'PUT',requiredHeaders:{}}),
      finalizeUpload:async()=>({objectKey:`sha256/aa/${sha}`,sha256:sha,byteSize:2048,mimeType:'image/jpeg',width:100,height:100,
        canonicalPixelSha256:pixel,pixelDecoderSha256:'c'.repeat(64),verifiedAt:new Date().toISOString()}),
      authorizeRead:async()=>({url:'https://media.example/photo',expiresAt:new Date(Date.now()+60000).toISOString()})};
    const photos=new RockdevPhotoService(db,{check:async()=>({allowed:true})} as never,gateway);
    const upload=await photos.createUploadIntent(actor,id,{mutationId:randomUUID(),fileName:'fixture.jpg',byteSize:2048,mimeType:'image/jpeg',sha256:sha,width:100,height:100,capturedAt:new Date().toISOString()});
    const photo=await photos.completeUpload(actor,upload.uploadId,{}),topo=await photos.startTopo(actor,photo.photoId,{expectedBackgroundPixelSha256:pixel});
    const line=await photos.createLine(actor,topo.drawingDocumentId,{mutationId:randomUUID(),problemName:'Reviewed line',description:'Sit start and top out.',observedAt:new Date().toISOString(),characteristics:[]});
    const revision=Number((await c.query('SELECT aggregate_revision FROM rockdev.boulders WHERE id=$1',[id])).rows[0].aggregate_revision);
    const service=new ReviewedFactsService(db,boundary),draft=await service.prepare(actor,id,{mutationId:randomUUID(),expectedAggregateRevision:revision,visibility:'PRIVATE'});
    expect(draft.payload.facts.find(f=>f.field==='climbing_problem')).toMatchObject({sourceSubjectId:line.lineId,subjectKind:'problem',value:{name:'Reviewed line',topoSourceId:topo.drawingDocumentId}});
    expect(draft.payload.facts.find(f=>f.field==='protected_source_reference')).toMatchObject({value:{photoCanonicalPixelSha256:pixel,access:'PROTECTED_SOURCE_REFERENCE'}});
    expect(JSON.stringify(draft.payload)).not.toContain('sha256/aa/');
    await c.query("UPDATE rockdev.topo_lines SET description='Changed after preview',metadata_revision=metadata_revision+1 WHERE id=$1",[line.lineId]);
    await expect(service.approve(actor,draft.snapshotId,{expectedPayloadSha256:draft.payloadSha256,authorization:claim(draft)})).rejects.toMatchObject({code:'place_changed_since_review'});
  }));

  it('does not republish a Busted place as positive climbing geography',async()=>fixture(async(c,db)=>{
    const id=await place(c);await c.query("UPDATE rockdev.boulders SET standalone_lifecycle='BUSTED',aggregate_revision=aggregate_revision+1 WHERE id=$1",[id]);
    const revision=Number((await c.query('SELECT aggregate_revision FROM rockdev.boulders WHERE id=$1',[id])).rows[0].aggregate_revision);
    await expect(new ReviewedFactsService(db,boundary).prepare(actor,id,{mutationId:randomUUID(),expectedAggregateRevision:revision})).rejects.toMatchObject({code:'retired_place_requires_withdrawal'});
  }));
  it('shares useful unfinished place geography once, then sends later reviewed changes automatically',async()=>fixture(async(c,db)=>{
    const id=await place(c),service=new ReviewedFactsService(db,boundary),request={mutationId:randomUUID(),expectedAggregateRevision:1,visibility:'PRIVATE'};
    const draft=await service.prepare(actor,id,request);expect(await service.prepare(actor,id,request)).toEqual(draft);
    expect((await service.status(id)).shared).toBe(false);
    expect(draft.payload.facts.find(f=>f.field==='spatial_observation')?.value).toMatchObject({role:'subject_position',positionalUncertainty:null,extent:null});
    const authorization=claim(draft);
    const status=await service.approve(actor,draft.snapshotId,{authorization,expectedPayloadSha256:draft.payloadSha256});
    expect(status).toMatchObject({shared:true,delivery:'PENDING',changedSinceReview:false});
    await service.approve(actor,draft.snapshotId,{authorization,expectedPayloadSha256:draft.payloadSha256});
    expect((await c.query('SELECT count(*)::int n FROM rockdev.reviewed_fact_outbox')).rows[0].n).toBe(1);
    await service.deliverOne();expect((await service.status(id)).delivery).toBe('DELIVERED');
    await c.query("UPDATE rockdev.boulders SET name='Reviewed correction',aggregate_revision=aggregate_revision+1 WHERE id=$1",[id]);
    expect((await service.status(id)).changedSinceReview).toBe(true);
    const change=await service.prepare(actor,id,{...request,mutationId:randomUUID(),expectedAggregateRevision:2});
    expect(change.payload.facts).toHaveLength(1);expect(change.payload.facts[0]).toMatchObject({field:'name',revision:2,value:'Reviewed correction'});
    await service.approve(actor,change.snapshotId,{authorization:claim(change),expectedPayloadSha256:change.payloadSha256});
    expect((await service.status(id)).delivery).toBe('PENDING');await service.deliverOne();expect((await service.status(id)).delivery).toBe('DELIVERED');
  }));
  it('refuses stale snapshots and changed actors, while retaining exact immutable evidence',async()=>fixture(async(c,db)=>{
    const id=await place(c),service=new ReviewedFactsService(db,boundary),draft=await service.prepare(actor,id,{mutationId:randomUUID(),expectedAggregateRevision:1});
    await expect(service.approve(randomUUID(),draft.snapshotId,{authorization:claim(draft),expectedPayloadSha256:draft.payloadSha256})).rejects.toMatchObject({code:'review_authorization_mismatch'});
    await c.query("UPDATE rockdev.boulders SET name='New unreviewed name',aggregate_revision=aggregate_revision+1 WHERE id=$1",[id]);
    await expect(service.approve(actor,draft.snapshotId,{authorization:claim(draft),expectedPayloadSha256:draft.payloadSha256})).rejects.toMatchObject({code:'place_changed_since_review'});
    await c.query('SAVEPOINT immutable_test');
    await expect(c.query("UPDATE rockdev.reviewed_fact_drafts SET payload='{}' WHERE id=$1",[draft.snapshotId])).rejects.toThrow('immutable');
    await c.query('ROLLBACK TO SAVEPOINT immutable_test');
  }));
  it('retains scanner ancestry, exact proof, withdrawals and retryable delivery',async()=>fixture(async(c,db)=>{
    const id=await place(c,true);let failing=true;
    const service=new ReviewedFactsService(db,{...boundary,deliver:async(...args)=>{if(failing)throw Error('synthetic temporary outage');return boundary.deliver(...args);}});
    const draft=await service.prepare(actor,id,{mutationId:randomUUID(),expectedAggregateRevision:1});
    expect(draft.payload.facts.every(f=>f.derivation.scannerDerived)).toBe(true);
    const authorization=claim(draft);await service.approve(actor,draft.snapshotId,{authorization,expectedPayloadSha256:draft.payloadSha256});
    const proof=await service.proof({schemaVersion:1,contract:'rockdev.review-seal.request.v1',authorizationId:authorization.id,payloadSha256:draft.payloadSha256,idempotencyKey:draft.payload.idempotencyKey});
    const {evidenceSha256,...unsigned}=proof;expect(reviewedFactDigest(unsigned)).toBe(evidenceSha256);
    await service.deliverOne();expect((await service.status(id)).delivery).toBe('RETRYING');
    failing=false;await c.query('UPDATE rockdev.reviewed_fact_outbox SET next_attempt_at=clock_timestamp()');await service.deliverOne();
    expect((await service.status(id)).delivery).toBe('DELIVERED');
    const withdrawn=await service.prepare(actor,id,{mutationId:randomUUID(),expectedAggregateRevision:1,withdraw:true,reason:'Human review withdrew these claims'});
    expect(withdrawn.payload.facts.every(f=>f.operation==='retract'&&f.value===null&&f.derivation.scannerDerived)).toBe(true);
    await service.approve(actor,withdrawn.snapshotId,{authorization:claim(withdrawn),expectedPayloadSha256:withdrawn.payloadSha256});
    expect((await service.status(id)).shared).toBe(false);
  }));
});
