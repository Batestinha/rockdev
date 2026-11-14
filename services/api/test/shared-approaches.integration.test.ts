import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {ApproachCreateRequestV3Schema,type RockdevAccessPlaceResponseV3} from '@topomare/rockdev-contracts';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {ApproachNetworkService} from '../src/rockdev/approach-network-service.js';
import {RockdevSharedApproachServiceV3} from '../src/rockdev/shared-approach-service-v3.js';
import {RockdevBrowseV2Service} from '../src/rockdev/browse-v2-service.js';
import {RockdevOfflineFieldService} from '../src/rockdev/offline-field-service.js';
import {RockdevOfflineApproachSyncV11} from '../src/rockdev/offline-approach-sync-v11.js';
import {RockdevOfflineSyncV11Service} from '../src/rockdev/offline-sync-v11-service.js';
import {RockdevOfflineSyncV9Service} from '../src/rockdev/offline-sync-v9-service.js';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import {CollaborationService} from '../src/rockdev/collaboration-service.js';
import type {AccessService} from '../src/access-service.js';
import {nationalMapCatalog} from '../../../scripts/tests/national-map-catalog-fixture.js';
import {readFile} from 'node:fs/promises';
import {RockdevMapCatalogV3Schema,canonicalJson} from '@topomare/rockdev-contracts';
import {createHash} from 'node:crypto';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('shared approaches against isolated PostGIS',()=>{
  it('persists independent components, owner forks, atomic tiers, endpoint connectors and immutable replay',async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(),region=randomUUID(),area=randomUUID(),sectorA=randomUUID(),sectorB=randomUUID(),boulder=randomUUID();
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-shared-approach-fixture',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
      await owner.query(`INSERT INTO rockdev.development_place_containers
        (id,kind,depth,name,lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by)
        VALUES($1,'REGION',0,'Approach region','DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.5,40),4326),
          ST_MakeEnvelope(-8.52,39.98,-8.48,40.02,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$2)`,[region,actor]);
      for(const [id,parent,kind,depth] of [[area,region,'AREA',1],[sectorA,area,'SECTOR',2],[sectorB,area,'SECTOR',2]])
        await owner.query(`INSERT INTO rockdev.development_place_containers
          (id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by)
          VALUES($1,$2::rockdev.place_kind,$3,$4,$2::text,'DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.5,40),4326),
            ST_MakeEnvelope(-8.51,39.99,-8.49,40.01,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$5)`,[id,kind,parent,depth,actor]);
      await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
        position_source,creation_origin,standalone_lifecycle,feature_kind,parent_place_id,membership_mode)
        VALUES($1,NULL,'No inherited approaches','DIRECT',$2,2,ST_SetSRID(ST_Point(-8.5,40),4326),
          'MANUAL','DIRECT','DEVELOPMENT_STARTED','BOULDER',$3,'AUTOMATIC')`,[boulder,actor,sectorA]);
      await owner.query(`UPDATE rockdev.shared_approach_runtime_state SET enabled=true,activated_at=clock_timestamp(),read_contract_version=3,write_contract_version=3 WHERE singleton`);
      await owner.query('SET LOCAL ROLE rockdev_api');
      const service=new RockdevSharedApproachServiceV3(pool,new ApproachNetworkService(pool,'/tmp/unused-synthetic-network'));
      const common=()=>({mutationId:randomUUID(),observedAt:new Date().toISOString()}),parkingId=randomUUID();
      const start:[number,number]=[-8.505,40],fork:[number,number]=[-8.502,40],a:[number,number]=[-8.49,40.001],b:[number,number]=[-8.49,39.999];
      await expect(service.createParking(actor,{...common(),parkingId:randomUUID(),name:'Invalid Boulder parking',location:{type:'Point',coordinates:start},placeIds:[boulder],provenance:{source:'MANUAL'}}))
        .rejects.toThrow();
      await service.createParking(actor,{...common(),parkingId,name:'Parking',location:{type:'Point',coordinates:start},placeIds:[sectorA,sectorB],provenance:{source:'MANUAL'}});
      const approachId=randomUUID(),trunk=randomUUID(),branchA=randomUUID(),branchB=randomUUID(),pathA=randomUUID(),pathB=randomUUID();
      const request=ApproachCreateRequestV3Schema.parse({...common(),approachId,name:'Shared approach',parkingId,
        segments:[{segmentId:trunk,sections:[{mode:'FREE',coordinates:[start,fork]}]},
          {segmentId:branchA,sections:[{mode:'FREE',coordinates:[fork,a]}]},{segmentId:branchB,sections:[{mode:'FREE',coordinates:[fork,b]}]}],
        paths:[{pathId:pathA,segmentIds:[trunk,branchA],notes:'Original note',characteristics:[
          {key:'APPROACH_SAFETY',valueSchemaVersion:1,value:{stars:2}},{key:'APPROACH_STEEPNESS',valueSchemaVersion:1,value:{stars:1}}]},
          {pathId:pathB,segmentIds:[trunk,branchB],characteristics:[{key:'APPROACH_STEEPNESS',valueSchemaVersion:1,value:{stars:3}}]}],
        owners:[{sectorId:sectorA,pathId:pathA},{sectorId:sectorB,pathId:pathB}]});
      const created=await service.create(actor,request);expect(created.replayed).toBe(false);
      expect((await service.create(actor,request)).replayed).toBe(true);
      await expect(service.create(actor,{...request,name:'Changed receipt'})).rejects.toMatchObject({code:'idempotency_conflict'});
      const read=()=>service.forPlace(actor,sectorA),initial=await read();expect(initial.approaches).toHaveLength(1);
      const allParking=await service.parkingContext(parkingId);expect(allParking.ownerContext).toHaveLength(initial.ownerContext.length);
      expect(allParking.ownerContext).toEqual(expect.arrayContaining(initial.ownerContext));
      expect(allParking.sectorNames.map(s=>s.sectorId).sort()).toEqual([sectorA,sectorB].sort());
      const access={check:async()=>({allowed:true})} as unknown as AccessService;
      const catalog=nationalMapCatalog(RockdevMapCatalogV3Schema.parse(JSON.parse(await readFile(
        new URL('../../../scripts/tests/current-geospatial-fixture.json',import.meta.url),'utf8')).catalog));
      const workspace=await new RockdevOfflineFieldService(pool,access,catalog).nationalWorkspaceManifestV14(actor,service);
      expect(workspace.access.approaches).toEqual(initial.approaches);
      expect(workspace.access.ownerContext).toEqual(initial.ownerContext);
      expect(workspace.access.parkings.find(p=>p.parkingId===parkingId)?.location.coordinates).toEqual(start);
      const {snapshot,...state}=workspace;expect(snapshot.accountId).toBe(actor);
      expect(snapshot.stateSha256).toBe(createHash('sha256').update(canonicalJson(state)).digest('hex'));
      const revoked={check:async()=>({allowed:false})} as unknown as AccessService;
      const legacySync=new RockdevOfflineSyncV9Service(pool,revoked,new RockdevPlaceService(pool,revoked),new CollaborationService(pool));
      const sync=new RockdevOfflineSyncV11Service(pool,legacySync,new RockdevOfflineApproachSyncV11(revoked,service));
      const {mutationId,...originalCreate}=request;
      const original={...originalCreate,kind:'APPROACH_CREATE',operationId:mutationId};
      const second={kind:'APPROACH_IDENTITY',operationId:randomUUID(),observedAt:request.observedAt,dependsOn:[mutationId],
        approachId,expectedIdentityRevision:1,name:'Revoked name',ownerContext:initial.ownerContext};
      const third={...second,operationId:randomUUID(),dependsOn:[second.operationId],name:'Failed dependency'};
      const batch={schemaVersion:11,contract:'topomare.rockdev.offline-sync.v11',batchId:randomUUID(),deviceId:randomUUID(),createdAt:request.observedAt,
        operations:[original,second,third]};
      const synced=await sync.submit(actor,batch);
      expect(synced.stage).toBe('NEEDS_REVIEW');expect(synced.results.map(r=>r.status)).toEqual(['APPLIED','REVOKED','REJECTED']);
      expect(synced.results[0]!.approachMutation?.mutationId).toBe(mutationId);
      const restarted=new RockdevOfflineSyncV11Service(pool,legacySync,new RockdevOfflineApproachSyncV11(revoked,service));
      expect((await restarted.submit(actor,batch)).replayed).toBe(true);
      expect((await restarted.status(actor,batch.batchId))?.results).toEqual(synced.results);
      expect(await legacySync.status(actor,batch.batchId)).toBeUndefined();
      expect(await sync.status(randomUUID(),batch.batchId)).toBeUndefined();
      const dependent={...second,operationId:randomUUID(),dependsOn:undefined,
        journalDependencies:[{batchId:batch.batchId,operationId:original.operationId}]};
      const dependentBatch={...batch,batchId:randomUUID(),operations:[dependent]};
      expect((await sync.submit(actor,dependentBatch)).results[0]!.status).toBe('REVOKED');
      const failedDependency={...dependent,operationId:randomUUID(),journalDependencies:[{batchId:batch.batchId,operationId:second.operationId}]};
      expect((await sync.submit(actor,{...dependentBatch,batchId:randomUUID(),operations:[failedDependency]})).results[0])
        .toMatchObject({status:'REJECTED',reason:'dependency_failed'});
      const missingDependency={...dependent,operationId:randomUUID(),journalDependencies:[{batchId:randomUUID(),operationId:randomUUID()}]};
      expect((await sync.submit(actor,{...dependentBatch,batchId:randomUUID(),operations:[missingDependency]})))
        .toMatchObject({stage:'RETRY_PENDING',results:[{status:'DEFERRED',reason:'dependency_pending'}]});
      expect((await sync.submit(actor,{...dependentBatch,batchId:randomUUID(),deviceId:randomUUID(),operations:[{...dependent,operationId:randomUUID()}]})).results[0]!.status)
        .toBe('REJECTED');
      const fieldOperation={kind:'FIELD_PATCH',operationId:randomUUID(),observedAt:request.observedAt,recordKind:'PLACE',recordId:sectorA,
        fieldKey:'NAME',expectedFieldRevision:workspace.fieldRevisions.find(f=>f.recordId===sectorA&&f.fieldKey==='NAME')?.revision??1,value:'Renamed Sector'};
      const fieldBatch={...dependentBatch,batchId:randomUUID(),operations:[fieldOperation]};
      const grantedLegacy=new RockdevOfflineSyncV9Service(pool,access,new RockdevPlaceService(pool,access),new CollaborationService(pool));
      const grantedSync=new RockdevOfflineSyncV11Service(pool,grantedLegacy,new RockdevOfflineApproachSyncV11(access,service));
      expect((await grantedSync.submit(actor,fieldBatch)).results[0]!.status).toBe('APPLIED');
      expect((await sync.submit(actor,{...dependentBatch,batchId:randomUUID(),operations:[{...dependent,operationId:randomUUID(),
        journalDependencies:[{batchId:fieldBatch.batchId,operationId:fieldOperation.operationId}]}]})).results[0]!.status).toBe('REVOKED');
      await expect(sync.submit(actor,{...batch,batchId:randomUUID()})).rejects.toMatchObject({code:'idempotency_conflict'});
      expect((await service.forPlace(actor,boulder)).approaches).toEqual([]);expect((await service.forPlace(actor,boulder)).preferenceRevision).toBeNull();
      const wrong=ApproachCreateRequestV3Schema.parse({...request,...common(),approachId:randomUUID(),owners:[{sectorId:boulder,pathId:pathA}],paths:[request.paths[0]]});
      await expect(service.create(actor,wrong)).rejects.toThrow();
      await service.preferences(actor,sectorA,{...common(),expectedRevision:1,preferences:[{approachId,pathId:pathA,tier:2}]});
      const ranked=await read();expect(ranked.approaches[0]!.owners.find(o=>o.sectorId===sectorA)!.preferred).toBe(true);
      const notesRequest={...common(),selectedSectorIds:[sectorA],ownerContext:ranked.ownerContext,notes:{expectedRevision:1,value:'Concurrent note'}};
      await service.path(actor,approachId,pathA,notesRequest);
      const geomRequest={...common(),expectedSegmentRevision:1,selectedOwners:[{sectorId:sectorA,pathId:pathA}],ownerContext:[ranked.ownerContext.find(o=>o.pathId===pathA)!],
        sections:[{mode:'FREE' as const,coordinates:[start,[-8.5035,40.0001] as [number,number],fork]}]};
      const edited=await service.segment(actor,approachId,trunk,geomRequest);expect(edited.forkedSegmentId).toBeDefined();
      expect((await service.segment(actor,approachId,trunk,geomRequest)).replayed).toBe(true);
      const fresh=await read(),current=fresh.approaches[0]!;
      expect(current.paths.find(p=>p.pathId===pathA)!.notes).toBe('Concurrent note');
      expect(current.paths.find(p=>p.pathId===pathA)!.geometryRevision).toBe(2);
      expect(current.paths.find(p=>p.pathId===pathA)!.characteristics[0]!.status).toBe('NEEDS_REVIEW');
      expect(current.paths.find(p=>p.pathId===pathB)).toEqual(ranked.approaches[0]!.paths.find(p=>p.pathId===pathB));
      expect(fresh.preferenceRevision).toBe(2);
      await expect(service.segment(actor,approachId,edited.forkedSegmentId!,{...geomRequest,...common()})).rejects.toThrow('Path geometry changed');
      await service.path(actor,approachId,pathA,{...common(),selectedSectorIds:[sectorA],ownerContext:fresh.ownerContext,characteristics:{expectedRevision:1,expectedGeometryRevision:2,
        value:[{key:'APPROACH_SAFETY',valueSchemaVersion:1,value:{stars:2}},{key:'APPROACH_STEEPNESS',valueSchemaVersion:1,value:{stars:1}}]}});
      const filters={characteristicFilters:[{key:'APPROACH_SAFETY',acceptedStars:[2]},{key:'APPROACH_STEEPNESS',acceptedStars:[3]}]};
      expect((await service.forPlace(actor,sectorA,filters)).approaches).toHaveLength(0);
      const browse=new RockdevBrowseV2Service(pool);
      const mixed=[{key:'APPROACH_SAFETY' as const,facetId:'stars',value:[2]},
        {key:'APPROACH_STEEPNESS' as const,facetId:'stars',value:[3]}];
      expect((await browse.page({mode:'FLAT',kind:'SECTOR',characteristicFilters:mixed})).nodes).toEqual([]);
      expect(await browse.matchingMapPlaceIds([{placeId:sectorA,kind:'SECTOR'},{placeId:sectorB,kind:'SECTOR'},
        {placeId:boulder,kind:'BOULDER'}],[{key:'APPROACH_STEEPNESS',facetId:'stars',value:[3]}],false)).toEqual(new Set([sectorB]));
      const steep=await browse.page({mode:'FLAT',characteristicFilters:[{key:'APPROACH_STEEPNESS',facetId:'stars',value:[3]}]});
      expect(steep.nodes.map(n=>n.placeId)).toEqual([sectorB]);
      const beforeMove=await read();
      const move={...common(),expectedRevision:1,name:'Parking',location:{type:'Point' as const,coordinates:[-8.5051,40] as [number,number]},placeIds:[sectorA,sectorB],provenance:{source:'MANUAL' as const},ownerContext:beforeMove.ownerContext};
      await expect(service.updateParking(actor,parkingId,{...move,ownerContext:[move.ownerContext.find(o=>o.pathId===pathA)!]})).rejects.toMatchObject({code:'missing_owner_context'});
      await service.updateParking(actor,parkingId,move);
      const moved=await read();for(const p of moved.approaches[0]!.paths)expect(p.coordinates[0]).toEqual(move.location.coordinates);
      expect(moved.approaches[0]!.paths.find(p=>p.pathId===pathA)!.coordinates[1]).toEqual(start);
      expect(moved.preferenceRevision).toBe(2);
      await expect(service.retireParking(actor,parkingId,{...common(),expectedRevision:2,reason:'Retire',ownerContext:moved.ownerContext})).rejects.toThrow('every active approach');
      await service.preferences(actor,sectorA,{...common(),expectedRevision:2,preferences:[{approachId,pathId:pathA,tier:null}]});
      expect((await read()).approaches[0]!.owners.find(o=>o.sectorId===sectorA)!.preferred).toBe(false);
      const outsideApproach=randomUUID(),outsidePath=randomUUID(),outsideSegment=randomUUID();
      await service.create(actor,ApproachCreateRequestV3Schema.parse({...common(),approachId:outsideApproach,name:'Other Sector parking use',parkingId,
        segments:[{segmentId:outsideSegment,sections:[{mode:'FREE',coordinates:[move.location.coordinates,b]}]}],
        paths:[{pathId:outsidePath,segmentIds:[outsideSegment]}],owners:[{sectorId:sectorB,pathId:outsidePath}]}));
      expect((await read()).approaches).toHaveLength(1);
      expect((await service.parkingContext(parkingId)).ownerContext).toHaveLength(3);
      const beforeOwners=await read(),savedPathA=structuredClone(beforeOwners.approaches[0]!.paths.find(p=>p.pathId===pathA)!);
      await service.owners(actor,approachId,{...common(),expectedMembershipRevision:1,owners:[{sectorId:sectorA,pathId:pathA}],
        ownerContext:beforeOwners.ownerContext.filter(c=>c.pathId===pathB),newSegments:[],newPaths:[]});
      const newBranch=randomUUID(),newPath=randomUUID(),prefix=beforeOwners.approaches[0]!.paths.find(p=>p.pathId===pathB)!.segmentIds.slice(0,-1);
      const restoredRequest={...common(),expectedMembershipRevision:2,owners:[{sectorId:sectorA,pathId:pathA},{sectorId:sectorB,pathId:newPath}],
        sharedSegmentRevisions:beforeOwners.approaches[0]!.segments.filter(s=>prefix.includes(s.segmentId)).map(s=>({segmentId:s.segmentId,expectedRevision:s.revision})),
        ownerContext:[],newSegments:[{segmentId:newBranch,sections:[{mode:'FREE' as const,coordinates:[fork,[-8.501,40.0002] as [number,number],b]}]}],
        newPaths:[{pathId:newPath,segmentIds:[...prefix,newBranch],notes:'New shared branch',characteristics:[]}]};
      await service.owners(actor,approachId,restoredRequest);expect((await service.owners(actor,approachId,restoredRequest)).replayed).toBe(true);
      const restored=(await read()).approaches[0]!;expect(restored.membershipRevision).toBe(3);
      expect(restored.owners.find(o=>o.sectorId===sectorB)!.membershipRevision).toBe(3);
      expect(restored.paths.find(p=>p.pathId===pathA)).toEqual(savedPathA);
      expect(restored.paths.find(p=>p.pathId===newPath)!.segmentIds).toEqual([...prefix,newBranch]);
      expect((await owner.query(`SELECT count(*)::int n FROM rockdev.shared_approach_component_revisions
        WHERE approach_id=$1 AND component_kind='GEOMETRY' AND component_id=$2`,[approachId,pathB])).rows[0].n).toBeGreaterThan(0);
      await owner.query('RESET ROLE');await owner.query(`UPDATE rockdev.shared_approach_runtime_state SET enabled=false WHERE singleton`);await owner.query('SET LOCAL ROLE rockdev_api');
      expect((await service.create(actor,request)).replayed).toBe(true);
      await expect(service.create(actor,{...request,...common(),approachId:randomUUID()})).rejects.toThrow('not enabled');
      const counts=(await owner.query<{revisions:number;components:number;mutations:number}>(`SELECT
        (SELECT count(*)::int FROM rockdev.shared_approach_revisions WHERE approach_id=$1) revisions,
        (SELECT count(*)::int FROM rockdev.shared_approach_component_revisions WHERE approach_id=$1) components,
        (SELECT count(*)::int FROM rockdev.shared_approach_mutations WHERE actor_user_id=$2) mutations`,[approachId,actor])).rows[0]!;
      expect(counts.revisions).toBe(7);expect(counts.components).toBeGreaterThan(12);// V3 has no two standalone entry-point mutations.
      expect(counts.mutations).toBe(11);
    });
  },30_000);
});
