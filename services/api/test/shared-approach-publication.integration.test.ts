import {createHash,randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {canonicalJson,CATALOG_V5_FAMILY_CONTRACTS,CHARACTERISTIC_REGISTRY_CONTRACT,
  CHARACTERISTIC_REGISTRY_VERSION,CHARACTERISTIC_REGISTRY_SHA256,type CatalogPublicationReceiptV1} from '@topomare/rockdev-contracts';
import type {AccessService} from '../src/access-service.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {ApproachNetworkService} from '../src/rockdev/approach-network-service.js';
import {RockdevSharedApproachService} from '../src/rockdev/shared-approach-service.js';
import {RockdevPromotionService} from '../src/rockdev/promotion-service.js';
import {RockdevCatalogBindingService} from '../src/rockdev/catalog-binding-service.js';
import {HttpRockdbCatalogProposalBoundary} from '../src/rockdev/catalog-proposal-boundary.js';
import {RockdevPhotoService,type RockdevMediaGateway} from '../src/rockdev/photo-service.js';
import {RockdevTopoWorkflowService} from '../src/rockdev/topo-workflow-service.js';
import {loadPlacePromotionSharedAccess} from '../src/rockdev/promotion-shared-access.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('shared approach Catalog publication with real PostGIS guards',()=>{
  it('publishes all owners through exact v5 HTTP, rejects unresolved owners, retains immutable replay and ignores unrelated drafts',async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(),region=randomUUID(),area=randomUUID(),sectorA=randomUUID(),sectorB=randomUUID(),boulder=randomUUID();
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-shared-publication-fixture',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
      await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
        position_source,creation_origin,standalone_lifecycle,feature_kind,parent_place_id,membership_mode)
        VALUES($1,NULL,'Unrelated topo draft','DIRECT',$2,2,ST_SetSRID(ST_Point(-8.5,40),4326),
          'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER',NULL,'AUTOMATIC')`,[boulder,actor]);
      await owner.query('UPDATE rockdev.shared_approach_runtime_state SET enabled=true,activated_at=clock_timestamp() WHERE singleton');
      const access={check:async()=>({allowed:true})} as unknown as AccessService;
      const sha='a'.repeat(64),gateway:RockdevMediaGateway={
        authorizeUpload:async()=>({uploadUrl:'https://media.example/upload',uploadMethod:'PUT',requiredHeaders:{}}),
        finalizeUpload:async()=>({objectKey:`sha256/aa/${sha}`,sha256:sha,byteSize:2048,mimeType:'image/jpeg',
          width:100,height:100,canonicalPixelSha256:'b'.repeat(64),pixelDecoderSha256:'c'.repeat(64),verifiedAt:new Date().toISOString()}),
        authorizeRead:async()=>({url:'https://media.example/photo',expiresAt:new Date(Date.now()+60000).toISOString()}),
      };
      const photos=new RockdevPhotoService(pool,access,gateway),topos=new RockdevTopoWorkflowService(pool,photos,gateway);
      const upload=await photos.createUploadIntent(actor,boulder,{mutationId:randomUUID(),fileName:'draft.jpg',byteSize:2048,
        mimeType:'image/jpeg',sha256:sha,width:100,height:100,capturedAt:new Date().toISOString()});
      const photo=await photos.completeUpload(actor,upload.uploadId,{}),drawing=await topos.startTopo(actor,photo.photoId);
      await topos.createProblem(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),problemName:null,description:'',observedAt:new Date().toISOString(),characteristics:[]},true);
      for(const [id,parent,kind,depth] of [[region,null,'REGION',0],[area,region,'AREA',1],[sectorA,area,'SECTOR',2],[sectorB,area,'SECTOR',2]])
        await owner.query(`INSERT INTO rockdev.development_place_containers
          (id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by)
          VALUES($1,$2::rockdev.place_kind,$3,$4,$2::text,'DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.5,40),4326),
            ST_MakeEnvelope(-8.51,39.99,-8.49,40.01,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$5)`,[id,kind,parent,depth,actor]);
      await owner.query("UPDATE rockdev.boulders SET parent_place_id=$2,standalone_lifecycle='DEVELOPMENT_ADVANCED',aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 WHERE id=$1",[boulder,sectorA]);
      await owner.query("UPDATE rockdev.development_place_containers SET footprint=ST_MakeEnvelope(-8.51,39.99,-8.49,40.01,4326),geometry_revision=geometry_revision+1,aggregate_revision=aggregate_revision+1 WHERE id=ANY($1::uuid[])",[[region,area,sectorA,sectorB]]);
      await owner.query('SET LOCAL ROLE rockdev_api');
      const approaches=new RockdevSharedApproachService(pool,new ApproachNetworkService(pool,'/tmp/unused-shared-publication-network'));
      const common=()=>({mutationId:randomUUID(),observedAt:new Date().toISOString()}),parkingId=randomUUID(),entryA=randomUUID(),entryB=randomUUID();
      const start:[number,number]=[-8.5050000000001,40],fork:[number,number]=[-8.502,40],a:[number,number]=[-8.5,40.001],b:[number,number]=[-8.5,39.999];
      await approaches.createParking(actor,{...common(),parkingId,name:'Parking',location:{type:'Point',coordinates:start},placeIds:[sectorA,sectorB],provenance:{source:'MANUAL'}});
      for(const [entryPointId,sectorId,coordinates] of [[entryA,sectorA,a],[entryB,sectorB,b]] as const)
        await approaches.createEntry(actor,{...common(),entryPointId,sectorId,name:'Named arrival',location:{type:'Point',coordinates},provenance:{source:'MANUAL'}});
      const approachId=randomUUID(),trunk=randomUUID(),branchA=randomUUID(),branchB=randomUUID(),pathA=randomUUID(),pathB=randomUUID();
      await approaches.create(actor,{...common(),approachId,name:'Shared walking approach',parkingId,
        segments:[{segmentId:trunk,sections:[{mode:'FREE',coordinates:[start,fork]}]},
          {segmentId:branchA,sections:[{mode:'FREE',coordinates:[fork,a]}]},{segmentId:branchB,sections:[{mode:'FREE',coordinates:[fork,b]}]}],
        paths:[{pathId:pathA,entryPointId:entryA,segmentIds:[trunk,branchA],notes:'Wet steps',characteristics:[]},
          {pathId:pathB,entryPointId:entryB,segmentIds:[trunk,branchB],notes:'',characteristics:[]}],owners:[{sectorId:sectorA,pathId:pathA},{sectorId:sectorB,pathId:pathB}]});
      await approaches.preferences(actor,sectorA,{...common(),expectedRevision:1,preferences:[{approachId,tier:2}]});
      const requests:Array<{url:string;body:unknown}>=[],proposalId=randomUUID();
      let acceptedReceipt:CatalogPublicationReceiptV1|undefined;
      const http=new HttpRockdbCatalogProposalBoundary('http://rockdb-api:3000',10_000,(async(url,init)=>{
        requests.push({url:String(url),body:init?.body?JSON.parse(String(init.body)):null});
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer isolated-curator');
        if(String(url).endsWith('/publication'))return acceptedReceipt?Response.json(acceptedReceipt):Response.json({error:'publication_pending'},{status:409});
        if(String(url).endsWith('/capabilities'))return Response.json({schemaVersion:5,contract:'topomare.rockdb.catalog-capabilities.v5',
          proposalContract:'topomare.rockdb.catalog-proposal.v5',characteristicRegistry:{contract:CHARACTERISTIC_REGISTRY_CONTRACT,
            version:CHARACTERISTIC_REGISTRY_VERSION,sha256:CHARACTERISTIC_REGISTRY_SHA256},
          families:Object.entries(CATALOG_V5_FAMILY_CONTRACTS).map(([family,contract])=>({family,contract}))});
        return Response.json({id:proposalId,state:'SUBMITTED',payloadSha256:createHash('sha256').update(canonicalJson(requests.at(-1)!.body)).digest('hex'),created:true});
      }) as typeof fetch);
      const promotions=new RockdevPromotionService(pool,access,http);
      const allReadiness=await promotions.readiness(actor,area,'ALL',5);expect(allReadiness.ready).toBe(false);
      expect(allReadiness.blockers[0]!.message).toMatch(/unfinished|description|drawing|verification/iu);
      const ready=await promotions.readiness(actor,area,'APPROACHES',5);expect(ready.ready,JSON.stringify(ready.blockers)).toBe(true);
      const revision=async(id:string)=>Number((await owner.query('SELECT aggregate_revision FROM rockdev.development_place_containers WHERE id=$1',[id])).rows[0].aggregate_revision);
      const freeze={mutationId:randomUUID(),selectedPlaceId:area,expectedAggregateRevision:await revision(area),visibility:'MEMBERS' as const,scope:'APPROACHES' as const};
      const sealed=await promotions.createPlaceSnapshot(actor,freeze,5);expect(sealed.schemaVersion).toBe(5);
      if(sealed.schemaVersion!==5)throw Error('v5 snapshot required');
      expect(sealed.media).toEqual({photos:[],exports:[]});expect(sealed.subtree.every(p=>p.kind!=='BOULDER')).toBe(true);
      const shared=sealed.envelope.changes.find(c=>'paths' in c)!;
      if(!('paths' in shared))throw Error('shared access required');
      expect(shared.owners).toHaveLength(2);expect(shared.owners.map(o=>o.preferenceTier)).toEqual([2,null]);
      expect(shared.paths.every(p=>p.segmentIds[0]===trunk)).toBe(true);expect(shared.paths[0]!.coordinates[0]).toEqual(start);
      expect(await promotions.createPlaceSnapshot(actor,freeze,5)).toEqual(sealed);
      const submit={mutationId:randomUUID(),expectedSnapshotSha256:sealed.snapshotSha256,expectedAggregateRevision:freeze.expectedAggregateRevision};
      expect((await promotions.submitPlaceSnapshot(actor,sealed.snapshotId,submit,{authorization:'Bearer isolated-curator'},5)).replayed).toBe(false);
      expect((await promotions.submitPlaceSnapshot(actor,sealed.snapshotId,submit,{authorization:'Bearer isolated-curator'},5)).replayed).toBe(true);
      expect(requests.map(r=>r.url)).toEqual(['http://rockdb-api:3000/v5/catalog/capabilities','http://rockdb-api:3000/v5/catalog/proposals']);
      expect((await owner.query('SELECT rockdb_endpoint_version FROM rockdev.place_catalog_submissions_v2 WHERE snapshot_id=$1',[sealed.snapshotId])).rows[0].rockdb_endpoint_version).toBe('v5');
      const sectorFreeze={...freeze,mutationId:randomUUID(),selectedPlaceId:sectorA,expectedAggregateRevision:await revision(sectorA)};
      await expect(promotions.createPlaceSnapshot(actor,sectorFreeze,5)).rejects.toMatchObject({code:'snapshot_not_ready',message:expect.stringContaining(sectorB)});
      const identities=new RockdevCatalogBindingService(pool,access,http);
      const importRequest={mutationId:randomUUID(),expectedSnapshotSha256:sealed.snapshotSha256};
      await expect(identities.reconcile(actor,sealed.snapshotId,importRequest,{authorization:'Bearer isolated-curator'}))
        .rejects.toMatchObject({code:'snapshot_not_ready'});
      const entities=sealed.envelope.changes.map(c=>({localRef:c.localRef,entityId:randomUUID(),version:c.localRef===`place:${sectorB}`?3:1}));
      const canonicalB=entities.find(e=>e.localRef===`place:${sectorB}`)!.entityId;
      const publishedResult={proposalId,entities};
      acceptedReceipt={schemaVersion:1,contract:'topomare.rockdb.publication-receipt.v1',sourceSystem:'ROCKDEV',
        sourceRecordId:sealed.envelope.sourceRecordId,sourceVersion:sealed.envelope.sourceVersion,submittedByUserId:actor,
        payloadSha256:createHash('sha256').update(canonicalJson(sealed.envelope)).digest('hex'),requestSha256:'e'.repeat(64),
        resultSha256:createHash('sha256').update(canonicalJson(publishedResult)).digest('hex'),result:publishedResult,publishedAt:new Date().toISOString()};
      await expect(identities.reconcile(randomUUID(),sealed.snapshotId,importRequest,{authorization:'Bearer isolated-curator'}))
        .rejects.toMatchObject({code:'snapshot_not_found'});
      await expect(identities.reconcile(actor,sealed.snapshotId,{...importRequest,expectedSnapshotSha256:'f'.repeat(64)},{authorization:'Bearer isolated-curator'}))
        .rejects.toMatchObject({code:'snapshot_review_mismatch'});
      const imported=await identities.reconcile(actor,sealed.snapshotId,importRequest,{authorization:'Bearer isolated-curator'});
      expect(imported.bindings).toHaveLength(entities.length);expect(imported.replayed).toBe(false);
      const requestCount=requests.length;
      expect(await identities.reconcile(actor,sealed.snapshotId,importRequest,{authorization:'Bearer isolated-curator'})).toEqual({...imported,replayed:true});
      expect(await identities.reconcile(actor,sealed.snapshotId,{...importRequest,mutationId:randomUUID()},{authorization:'Bearer isolated-curator'})).toEqual({...imported,replayed:true});
      expect(requests).toHaveLength(requestCount);
      expect((await owner.query('SELECT count(*)::int n FROM rockdev.catalog_entity_binding_history WHERE proposal_id=$1',[proposalId])).rows[0].n).toBe(entities.length);
      await owner.query('SAVEPOINT identity_history_guard');
      await expect(owner.query('UPDATE rockdev.catalog_publication_imports SET receipt=receipt WHERE snapshot_id=$1',[sealed.snapshotId])).rejects.toThrow(/permission denied/iu);
      await owner.query('ROLLBACK TO SAVEPOINT identity_history_guard');
      await owner.query('RESET ROLE');
      await expect(owner.query('UPDATE rockdev.catalog_publication_imports SET receipt=receipt WHERE snapshot_id=$1',[sealed.snapshotId])).rejects.toThrow(/immutable/iu);
      await owner.query('ROLLBACK TO SAVEPOINT identity_history_guard');
      await owner.query('SET LOCAL ROLE rockdev_api');
      await expect(owner.query('UPDATE rockdev.catalog_entity_bindings_v3 SET catalog_version=catalog_version+1 WHERE resource_id=$1',[sectorB])).rejects.toThrow(/receipt/iu);
      await owner.query('ROLLBACK TO SAVEPOINT identity_history_guard');
      await owner.query('RELEASE SAVEPOINT identity_history_guard');
      const partial=await promotions.createPlaceSnapshot(actor,sectorFreeze,5);if(partial.schemaVersion!==5)throw Error('v5 expected');
      const partialApproach=partial.envelope.changes.find(c=>'paths' in c)!;if(!('owners' in partialApproach))throw Error('owners expected');
      expect(partialApproach.targetCatalogEntityId).toBe(entities.find(e=>e.localRef===`access:approach:${approachId}`)!.entityId);
      expect(partial.envelope.changes.filter(c=>c.entityKind==='PLACE').every(c=>c.targetCatalogEntityId!==undefined)).toBe(true);
      expect(partialApproach.owners.some(o=>o.sector.kind==='CATALOG'&&o.sector.catalogEntityId===canonicalB&&o.sector.catalogVersion===3)).toBe(true);
      const before=await approaches.forPlace(actor,sectorA);
      await approaches.path(actor,approachId,pathB,{...common(),ownerContext:before.ownerContext,notes:{expectedRevision:1,value:'Changed outside the selected Sector'}});
      await expect(promotions.submitPlaceSnapshot(actor,partial.snapshotId,{...submit,mutationId:randomUUID(),expectedSnapshotSha256:partial.snapshotSha256,
        expectedAggregateRevision:sectorFreeze.expectedAggregateRevision},{authorization:'Bearer isolated-curator'},5)).rejects.toMatchObject({code:'aggregate_revision_conflict'});
      expect((await promotions.createPlaceSnapshot(actor,sectorFreeze,5)).snapshotSha256).toBe(partial.snapshotSha256);
      const fresh=await promotions.createPlaceSnapshot(actor,{...sectorFreeze,mutationId:randomUUID(),expectedAggregateRevision:await revision(sectorA)},5);
      if(fresh.schemaVersion!==5)throw Error('v5 required');
      // A subsequent accepted publication advances versions while retaining the
      // same canonical identities and every earlier receipt and binding.
      const nextProposalId=randomUUID();
      const nextHttp={submitSealedPlaceSnapshot:async()=>({id:nextProposalId,state:'SUBMITTED',payloadSha256:createHash('sha256').update(canonicalJson(fresh.envelope)).digest('hex'),created:true}),
        loadPublicationReceipt:async()=>{
          const result={proposalId:nextProposalId,entities:fresh.envelope.changes.map(c=>({localRef:c.localRef,entityId:entities.find(e=>e.localRef===c.localRef)!.entityId,version:2}))};
          return {...acceptedReceipt!,sourceRecordId:fresh.envelope.sourceRecordId,sourceVersion:fresh.envelope.sourceVersion,payloadSha256:createHash('sha256').update(canonicalJson(fresh.envelope)).digest('hex'),
            result,resultSha256:createHash('sha256').update(canonicalJson(result)).digest('hex')};
        }};
      await new RockdevPromotionService(pool,access,nextHttp).submitPlaceSnapshot(actor,fresh.snapshotId,
        {mutationId:randomUUID(),expectedSnapshotSha256:fresh.snapshotSha256,expectedAggregateRevision:await revision(sectorA)}, {},5);
      const advanced=await new RockdevCatalogBindingService(pool,access,nextHttp).reconcile(actor,fresh.snapshotId,
        {mutationId:randomUUID(),expectedSnapshotSha256:fresh.snapshotSha256},{});
      expect(advanced.bindings.every(b=>b.catalogVersion===2)).toBe(true);
      expect((await owner.query('SELECT catalog_version::int v FROM rockdev.catalog_entity_bindings_v3 WHERE resource_id=$1',[approachId])).rows[0].v).toBe(2);
      expect((await owner.query('SELECT count(*)::int n FROM rockdev.catalog_entity_binding_history WHERE resource_id=$1',[approachId])).rows[0].n).toBe(2);
      expect((await identities.reconcile(actor,sealed.snapshotId,importRequest,{authorization:'Bearer isolated-curator'})).bindings).toEqual(imported.bindings);
      expect((await owner.query('SELECT snapshot_sha256 FROM rockdev.place_promotion_snapshots_v2 WHERE id=$1',[sealed.snapshotId])).rows[0].snapshot_sha256).toBe(sealed.snapshotSha256);
      const retiringAccess=await approaches.forPlace(actor,sectorA),retiring=retiringAccess.approaches[0]!;
      await approaches.retire(actor,approachId,{...common(),expectedIdentityRevision:retiring.identityRevision,
        expectedMembershipRevision:retiring.membershipRevision,ownerContext:retiringAccess.ownerContext,reason:'Access closed for every owner'});
      await approaches.retireEndpoint(actor,entryA,'ENTRY_POINT',{...common(),expectedRevision:1,ownerContext:[],reason:'Arrival no longer available'});
      const retirementSnapshot=await promotions.createPlaceSnapshot(actor,{...sectorFreeze,mutationId:randomUUID(),expectedAggregateRevision:await revision(sectorA)},5);
      if(retirementSnapshot.schemaVersion!==5)throw Error('v5 retirement required');
      const retirementChange=retirementSnapshot.envelope.changes.find(c=>'paths' in c)!;
      if(!('retirement' in retirementChange))throw Error('Shared retirement evidence required');
      expect(retirementChange.retirement!.reason).toBe('Access closed for every owner');
      expect(retirementSnapshot.envelope.changes.some(c=>c.entityKind==='ACCESS_FEATURE'&&c.featureKind==='SECTOR_MARKER')).toBe(false);
      const retirementProposalId=randomUUID(),retirementHttp={
        submitSealedPlaceSnapshot:async()=>({id:retirementProposalId,state:'SUBMITTED',created:true,
          payloadSha256:createHash('sha256').update(canonicalJson(retirementSnapshot.envelope)).digest('hex')}),
        loadPublicationReceipt:async()=>{
          const result={proposalId:retirementProposalId,entities:retirementSnapshot.envelope.changes.map(c=>({localRef:c.localRef,
            entityId:entities.find(e=>e.localRef===c.localRef)!.entityId,version:3}))};
          return {...acceptedReceipt!,sourceRecordId:retirementSnapshot.envelope.sourceRecordId,sourceVersion:retirementSnapshot.envelope.sourceVersion,
            payloadSha256:createHash('sha256').update(canonicalJson(retirementSnapshot.envelope)).digest('hex'),result,
            resultSha256:createHash('sha256').update(canonicalJson(result)).digest('hex')};
        }};
      await new RockdevPromotionService(pool,access,retirementHttp).submitPlaceSnapshot(actor,retirementSnapshot.snapshotId,
        {mutationId:randomUUID(),expectedSnapshotSha256:retirementSnapshot.snapshotSha256,expectedAggregateRevision:await revision(sectorA)}, {},5);
      await new RockdevCatalogBindingService(pool,access,retirementHttp).reconcile(actor,retirementSnapshot.snapshotId,
        {mutationId:randomUUID(),expectedSnapshotSha256:retirementSnapshot.snapshotSha256},{});
      expect((await loadPlacePromotionSharedAccess(owner,retirementSnapshot.subtree,true)).access.approaches).toEqual([]);
    });
  },30_000);
});
