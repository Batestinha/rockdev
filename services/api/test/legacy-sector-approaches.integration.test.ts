import {createHash,randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {ApproachRecordV3Schema,approachLength,canonicalJson,CatalogProposalEnvelopeV4Schema,RockdevPlacePromotionSnapshotV4Schema,type CatalogPublicationReceiptV1} from '@topomare/rockdev-contracts';
import {historicalAccessFixture} from './historical-access-fixture.js';
import {RockdevAccessRouteService} from '../src/rockdev/access-route-service.js';
import {RockdevSharedApproachServiceV3} from '../src/rockdev/shared-approach-service-v3.js';
import {ApproachNetworkService} from '../src/rockdev/approach-network-service.js';
import type {AccessService} from '../src/access-service.js';
import {RockdevPromotionService} from '../src/rockdev/promotion-service.js';
import {RockdevCatalogBindingService} from '../src/rockdev/catalog-binding-service.js';
import {loadPlacePromotionAccess} from '../src/rockdev/promotion-access.js';
import type {RockdevCatalogProposalSubmitter} from '../src/rockdev/catalog-proposal-boundary.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('retained legacy Sector approach conversion',()=>{
  it('keeps route bytes and receipts, converts valid Sector geometry, retains Boulder history and permits independent edits',async()=>{
    await historicalAccessFixture(async(owner,pool,upgrade)=>{
      const actor=randomUUID(),sector=randomUUID(),parking=randomUUID(),entry=randomUUID(),boulder=randomUUID();
      const start:[number,number]=[-8.505,40],end:[number,number]=[-8.49,40.001];
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-legacy-approach-fixture',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
      await owner.query(`INSERT INTO rockdev.development_place_containers
        (id,kind,depth,name,lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by)
        VALUES($1,'SECTOR',0,'Historical Sector','DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.5,40),4326),
          ST_MakeEnvelope(-8.51,39.99,-8.49,40.01,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$2)`,[sector,actor]);
      await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
        position_source,creation_origin,standalone_lifecycle,feature_kind,parent_place_id,membership_mode)
        VALUES($1,NULL,'Historical Boulder','DIRECT',$2,2,ST_SetSRID(ST_Point(-8.49,40.001),4326),
          'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER',$3,'AUTOMATIC')`,[boulder,actor,sector]);
      await owner.query(`INSERT INTO rockdev.access_parkings(id,name,location,provenance,created_by)
        VALUES($1,'Historical parking',ST_SetSRID(ST_Point(-8.505,40),4326),' {"source":"MANUAL"}'::jsonb,$2)`,[parking,actor]);
      await owner.query('INSERT INTO rockdev.access_parking_place_links(parking_id,place_id,linked_by) VALUES($1,$2,$3)',[parking,sector,actor]);
      await owner.query(`INSERT INTO rockdev.sector_access_points(id,sector_id,name,location,provenance,created_by)
        VALUES($1,$2,'Named entry',ST_SetSRID(ST_Point(-8.49,40.001),4326),'{"source":"MANUAL"}'::jsonb,$3)`,[entry,sector,actor]);
      const legacy=new RockdevAccessRouteService(pool),common=()=>({mutationId:randomUUID(),observedAt:'2026-09-30T10:00:00Z'});
      const requests=[{kind:'SECTOR_ACCESS_POINT' as const,accessPointId:entry},{kind:'BOULDER' as const,boulderId:boulder}];
      const hash=(value:unknown)=>createHash('sha256').update(canonicalJson(value)).digest('hex');
      const routes=[];
      for(const destination of requests){
        const request={...common(),name:'Saved walking approach',parkingId:parking,destination,notes:'Preserved note',provenance:{source:'MANUAL' as const},
          legs:[{legId:randomUUID(),from:{kind:'PARKING' as const,parkingId:parking},to:destination,direction:'BOTH' as const,geometry:{type:'LineString' as const,coordinates:[start,end]}}],
          characteristics:[{key:'APPROACH_SAFETY' as const,valueSchemaVersion:1 as const,value:{stars:2 as const}}]};
        // Historical data is seeded at its declared schema boundary, without
        // sending a retired Boulder destination to today's write API.
        const id=randomUUID(),response={resourceKind:'APPROACH_ROUTE',resourceId:id,resultingRevision:1,replayed:false};
        await owner.query(`INSERT INTO rockdev.approach_routes(id,name,parking_id,destination_access_point_id,destination_boulder_id,
          notes,provenance,geometry,distance_metres,created_by)
          VALUES($1,$2,$3,$4,$5,$6,$7,ST_GeomFromGeoJSON($8),$9,$10)`,[id,request.name,parking,
          destination.kind==='SECTOR_ACCESS_POINT'?destination.accessPointId:null,destination.kind==='BOULDER'?destination.boulderId:null,
          request.notes,request.provenance,JSON.stringify(request.legs[0]!.geometry),approachLength([start,end]),actor]);
        await owner.query(`INSERT INTO rockdev.approach_route_legs(route_id,leg_id,sequence,from_endpoint,to_endpoint,direction,geometry)
          VALUES($1,$2,0,$3,$4,'BOTH',ST_GeomFromGeoJSON($5))`,[id,request.legs[0]!.legId,request.legs[0]!.from,destination,JSON.stringify(request.legs[0]!.geometry)]);
        await owner.query(`INSERT INTO rockdev.subject_characteristics(approach_route_id,key,value_schema_version,payload,
          observer_user_id,observed_at,source,basis_geometry_revision,status) VALUES($1,'APPROACH_SAFETY',1,'{"stars":2}',$2,$3,'WEB',1,'ACTIVE')`,[id,actor,request.observedAt]);
        await owner.query(`INSERT INTO rockdev.access_mutations(mutation_id,actor_user_id,resource_kind,resource_id,request_sha256,
          resulting_revision,observed_at,after_value,response_snapshot) VALUES($1,$2,'APPROACH_ROUTE',$3,$4,1,$5,$6,$7)`,
          [request.mutationId,actor,id,hash({resourceKind:'APPROACH_ROUTE',request}),request.observedAt,request,response]);
        routes.push({request,response});
      }
      const before=(await owner.query(`SELECT to_jsonb(r) payload FROM rockdev.approach_routes r ORDER BY id`)).rows;
      const receipts=(await owner.query('SELECT to_jsonb(m) payload FROM rockdev.access_mutations m ORDER BY mutation_id')).rows;
      await upgrade();
      expect((await owner.query('SELECT disposition,count(*)::int n FROM rockdev.legacy_approach_migrations GROUP BY disposition ORDER BY disposition')).rows)
        .toEqual([{disposition:'CONVERTED',n:1},{disposition:'SECTOR_REASSIGNMENT_REQUIRED',n:1}]);
      // Seed an already-issued historical v4 publication with its strict contract
      // and real legacy access records. Current ALL readiness is independently
      // tested; it must not be bypassed to fabricate an Advanced Boulder here.
      // Import and v5 refresh use the real services and SQL evidence guards.
      const grants={check:async()=>({allowed:true})} as unknown as AccessService;
      let accepted:CatalogPublicationReceiptV1|undefined,proposalId=randomUUID();
      const boundary:RockdevCatalogProposalSubmitter={submitSealedPlaceSnapshot:async(_client,_snapshotId,payloadSha256)=>({id:proposalId,state:'SUBMITTED',
        payloadSha256,created:true}),loadPublicationReceipt:async()=>{
        if(!accepted)throw Error('Synthetic curator acceptance required');return accepted;
      }};
      const promotions=new RockdevPromotionService(pool,grants,boundary),identities=new RockdevCatalogBindingService(pool,grants,boundary);
      const revision=async()=>Number((await owner.query('SELECT aggregate_revision FROM rockdev.development_place_containers WHERE id=$1',[sector])).rows[0]!.aggregate_revision);
      const current=await promotions.createPlaceSnapshot(actor,{mutationId:randomUUID(),selectedPlaceId:sector,
        expectedAggregateRevision:await revision(),visibility:'MEMBERS',scope:'APPROACHES'},6);
      if(current.schemaVersion!==6)throw Error('Current v6 fixture required');
      const access=await loadPlacePromotionAccess(owner,[sector],true);
      const {scope:_scope,envelope:currentEnvelope,access:_access,snapshotSha256:_sha,...base}=current;
      const snapshotId=randomUUID();
      const envelope=CatalogProposalEnvelopeV4Schema.parse({...currentEnvelope,schemaVersion:4,
        contract:'topomare.rockdb.catalog-proposal.v4',sourceVersion:`aggregate:${await revision()}:snapshot:${snapshotId}`,
        idempotencyKey:`rockdev-place-promotion:${snapshotId}`,
        changes:[...currentEnvelope.changes.filter(c=>c.entityKind==='PLACE'),...access.changes],
        provenance:[...currentEnvelope.provenance,...access.provenance]});
      const payload={...base,schemaVersion:4,contract:'topomare.rockdev.place-promotion.v4',snapshotId,access:access.access,envelope};
      const old=RockdevPlacePromotionSnapshotV4Schema.parse({...payload,snapshotSha256:hash(payload)});
      await owner.query('BEGIN');
      await owner.query(`INSERT INTO rockdev.place_promotion_snapshots_v2
        (id,mutation_id,selected_container_place_id,actor_user_id,request_sha256,selected_aggregate_revision,
          canonical_payload,snapshot_sha256,sealed_at) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)`,
        [snapshotId,randomUUID(),sector,actor,hash({fixture:'already-issued-v4'}),await revision(),
          canonicalJson(payload),old.snapshotSha256,old.sealedAt]);
      const member=old.subtree[0]!;
      await owner.query(`INSERT INTO rockdev.place_promotion_snapshot_members_v2
        (snapshot_id,ordinal,member_kind,container_place_id,aggregate_revision,geometry_revision,member_sha256)
        VALUES($1,0,'SELECTED',$2,$3,$4,$5)`,[snapshotId,sector,member.aggregateRevision,member.geometryRevision,hash(member)]);
      await owner.query('COMMIT');
      await owner.query(`INSERT INTO rockdev.place_catalog_submissions_v2
        (id,snapshot_id,request_id,proposal_id,request_sha256,response_sha256,rockdb_endpoint_version,submitted_by)
        VALUES($1,$2,$3,$4,$5,$6,'v4',$7)`,[randomUUID(),snapshotId,randomUUID(),proposalId,
          hash({fixture:'historical-v4-submit'}),hash({proposalId}),actor]);
      const canonicalIds=new Map(old.envelope.changes.map(c=>[c.localRef,randomUUID()]));
      const oldResult={proposalId,entities:old.envelope.changes.map(c=>({localRef:c.localRef,entityId:canonicalIds.get(c.localRef)!,version:1}))};
      accepted={schemaVersion:1,contract:'topomare.rockdb.publication-receipt.v1',sourceSystem:'ROCKDEV',
        submittedByUserId:actor,sourceRecordId:old.envelope.sourceRecordId,sourceVersion:old.envelope.sourceVersion,
        payloadSha256:hash(old.envelope),requestSha256:hash({proposalId,reason:'Synthetic acceptance of the historical route'}),
        publishedAt:'2026-09-30T12:00:00Z',result:oldResult,resultSha256:hash(oldResult)};
      const oldRefresh={mutationId:randomUUID(),expectedSnapshotSha256:old.snapshotSha256};
      const oldImported=await identities.reconcile(actor,old.snapshotId,oldRefresh,{});
      const convertedId=routes[0]!.response.resourceId,canonicalApproach=canonicalIds.get(`access:approach:${convertedId}`)!;
      expect(oldImported.bindings.find(b=>b.resourceId===convertedId)).toMatchObject({resourceKind:'APPROACH_ROUTE',
        catalogEntityId:canonicalApproach,catalogVersion:1});
      const oldHistory=(await owner.query('SELECT to_jsonb(h) payload FROM rockdev.catalog_entity_binding_history h WHERE resource_id=$1',[convertedId])).rows;
      expect((await owner.query('SELECT rockdev.convert_historical_sector_approaches() result')).rows[0]!.result).toEqual({converted:0,historical:0});
      expect((await owner.query(`SELECT to_jsonb(r) payload FROM rockdev.approach_routes r ORDER BY id`)).rows).toEqual(before);
      expect((await owner.query('SELECT to_jsonb(m) payload FROM rockdev.access_mutations m ORDER BY mutation_id')).rows).toEqual(receipts);
      const converted=ApproachRecordV3Schema.parse((await owner.query('SELECT payload FROM rockdev.shared_approaches WHERE id=$1',[routes[0]!.response.resourceId])).rows[0]!.payload);
      expect(converted.owners).toHaveLength(1);expect(converted.owners[0]).toMatchObject({sectorId:sector,preferenceTier:null,preferred:false});
      expect(converted.paths[0]!.coordinates).toEqual([start,end]);expect(converted.paths[0]!.distanceMetres).toBeCloseTo(approachLength([start,end]),2);
      expect(converted.paths[0]!.characteristics[0]).toMatchObject({key:'APPROACH_SAFETY',value:{stars:2},actorUserId:actor,status:'ACTIVE'});
      expect((await owner.query('SELECT disposition,approach_id FROM rockdev.legacy_approach_migrations WHERE route_id=$1',[routes[1]!.response.resourceId])).rows[0])
        .toMatchObject({disposition:'SECTOR_REASSIGNMENT_REQUIRED',approach_id:null});
      await owner.query('UPDATE rockdev.shared_approach_runtime_state SET enabled=true,activated_at=clock_timestamp(),read_contract_version=3,write_contract_version=3 WHERE singleton');
      await owner.query('SET ROLE rockdev_api');
      const service=new RockdevSharedApproachServiceV3(pool,new ApproachNetworkService(pool,'/tmp/unused-legacy-network'));
      const sharedAccess=await service.forPlace(actor,sector),pathId=converted.paths[0]!.pathId;
      await service.path(actor,converted.approachId,pathId,{...common(),selectedSectorIds:[sector],ownerContext:sharedAccess.ownerContext,notes:{expectedRevision:1,value:'Independent new note'}});
      expect((await service.forPlace(actor,sector)).approaches[0]!.paths[0]!.notes).toBe('Independent new note');
      const shared=await promotions.createPlaceSnapshot(actor,{mutationId:randomUUID(),selectedPlaceId:sector,
        expectedAggregateRevision:await revision(),visibility:'MEMBERS',scope:'APPROACHES'},6);
      if(shared.schemaVersion!==6)throw Error('Shared v6 snapshot required');
      expect(shared.envelope.changes.find(c=>'paths' in c)).toMatchObject({approachId:convertedId,
        targetCatalogEntityId:canonicalApproach,baseCatalogVersion:1});
      proposalId=randomUUID();
      await promotions.submitPlaceSnapshot(actor,shared.snapshotId,{mutationId:randomUUID(),expectedSnapshotSha256:shared.snapshotSha256,
        expectedAggregateRevision:await revision()}, {},6);
      const nextResult={proposalId,entities:shared.envelope.changes.map(c=>({localRef:c.localRef,entityId:canonicalIds.get(c.localRef)!,version:2}))};
      accepted={...accepted,sourceRecordId:shared.envelope.sourceRecordId,sourceVersion:shared.envelope.sourceVersion,
        payloadSha256:hash(shared.envelope),requestSha256:hash({proposalId,reason:'Synthetic acceptance of the converted approach'}),
        result:nextResult,resultSha256:hash(nextResult)};
      const sharedRefresh={mutationId:randomUUID(),expectedSnapshotSha256:shared.snapshotSha256};
      const sharedImported=await identities.reconcile(actor,shared.snapshotId,sharedRefresh,{});
      expect(sharedImported.bindings.find(b=>b.resourceId===convertedId)).toMatchObject({resourceKind:'APPROACH_ROUTE',
        catalogEntityId:canonicalApproach,catalogVersion:2});
      expect((await identities.reconcile(actor,shared.snapshotId,sharedRefresh,{})).replayed).toBe(true);
      expect((await owner.query('SELECT resource_kind,catalog_entity_id,catalog_version::int FROM rockdev.catalog_entity_bindings_v3 WHERE resource_id=$1',[convertedId])).rows)
        .toEqual([{resource_kind:'APPROACH_ROUTE',catalog_entity_id:canonicalApproach,catalog_version:2}]);
      expect((await owner.query('SELECT to_jsonb(h) payload FROM rockdev.catalog_entity_binding_history h WHERE resource_id=$1 AND proposal_id=$2',[convertedId,oldResult.proposalId])).rows)
        .toEqual(oldHistory);
      expect((await identities.reconcile(actor,old.snapshotId,oldRefresh,{})).bindings).toEqual(oldImported.bindings);
      expect((await owner.query('SELECT snapshot_sha256 FROM rockdev.place_promotion_snapshots_v2 WHERE id=$1',[old.snapshotId])).rows[0]!.snapshot_sha256)
        .toBe(old.snapshotSha256);
      const historical=(await service.forPlace(actor,boulder)).historicalRoutes!;
      expect(historical).toHaveLength(1);expect(historical[0]!.disposition).toBe('SECTOR_REASSIGNMENT_REQUIRED');
      expect((await service.forPlace(actor,boulder)).approaches).toEqual([]);
      const reassignPath=randomUUID(),reassignSegment=randomUUID(),sourceId=routes[1]!.response.resourceId;
      const reassign={...common(),approachId:sourceId,name:'Explicit Sector approach',parkingId:parking,
        legacyRoute:{routeId:sourceId,expectedRevision:1},segments:[{segmentId:reassignSegment,sections:[{mode:'FREE' as const,coordinates:[start,end]}]}],
        paths:[{pathId:reassignPath,segmentIds:[reassignSegment],notes:'Preserved note',characteristics:[]}],owners:[{sectorId:sector,pathId:reassignPath}]};
      await expect(service.create(actor,{...reassign,legacyRoute:{routeId:sourceId,expectedRevision:2}})).rejects.toThrow('historical approach revision changed');
      await expect(service.create(actor,{...reassign,segments:[{segmentId:reassignSegment,sections:[{mode:'FREE',coordinates:[start,[-8.502,40.0005],end]}]}]}))
        .rejects.toThrow('preserve the exact historical path');
      await service.create(actor,reassign);expect((await service.create(actor,reassign)).replayed).toBe(true);
      const reassigned=(await service.forPlace(actor,sector)).approaches.find(a=>a.approachId===sourceId)!;
      expect(reassigned.paths[0]!.coordinates).toEqual([start,end]);expect(reassigned.owners[0]!.preferenceTier).toBeNull();
      expect(reassigned.paths[0]!.characteristics[0]).toMatchObject({key:'APPROACH_SAFETY',value:{stars:2},actorUserId:actor,status:'NEEDS_REVIEW'});
      expect((await service.forPlace(actor,boulder)).historicalRoutes![0]!.reassignedApproachId).toBe(sourceId);
      expect((await owner.query(`SELECT to_jsonb(r) payload FROM rockdev.approach_routes r ORDER BY id`)).rows).toEqual(before);
      expect((await owner.query('SELECT to_jsonb(m) payload FROM rockdev.access_mutations m ORDER BY mutation_id')).rows).toEqual(receipts);
      expect((await legacy.createRoute(actor,routes[0]!.request)).replayed).toBe(true);
      await expect(legacy.createRoute(actor,{...routes[0]!.request,...common()})).rejects.toThrow('Historical approach routes');
    });
  },120_000);
});
