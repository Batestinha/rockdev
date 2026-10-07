import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {RockdevSharedApproachServiceV3} from '../src/rockdev/shared-approach-service-v3.js';
import {ApproachNetworkService} from '../src/rockdev/approach-network-service.js';
import {RockdevOfflineApproachSyncV11} from '../src/rockdev/offline-approach-sync-v11.js';
import {RockdevOfflineSyncV11Service} from '../src/rockdev/offline-sync-v11-service.js';
import {RockdevOfflineSyncV9Service} from '../src/rockdev/offline-sync-v9-service.js';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import {CollaborationService} from '../src/rockdev/collaboration-service.js';
import type {AccessService} from '../src/access-service.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('entry-free shared approaches v3',()=>{
  it('supports many-to-many Sector paths, arbitrary arrivals and association-scoped forks',async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(),sectorA=randomUUID(),sectorB=randomUUID(),parking=randomUUID();
      const approachId=randomUUID(),sharedPath=randomUUID(),alternativePath=randomUUID();
      const sharedSegment=randomUUID(),northSegment=randomUUID(),southSegment=randomUUID();
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-access-v3-fixture',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",
        ['a'.repeat(64),actor]);
      await owner.query(`INSERT INTO rockdev.development_place_containers
        (id,kind,depth,name,lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by) VALUES
        ($1,'SECTOR',0,'Sector A','DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.50,40),4326),
          ST_MakeEnvelope(-8.51,39.99,-8.49,40.01,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$3),
        ($2,'SECTOR',0,'Sector B','DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.48,40),4326),
          ST_MakeEnvelope(-8.49,39.99,-8.47,40.01,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$3)`,[sectorA,sectorB,actor]);
      await owner.query(`INSERT INTO rockdev.access_parkings(id,name,location,provenance,created_by)
        VALUES($1,'Shared parking',ST_SetSRID(ST_Point(-8.52,40),4326),'{"source":"MANUAL"}'::jsonb,$2)`,[parking,actor]);
      await owner.query(`INSERT INTO rockdev.access_parking_place_links(parking_id,place_id,linked_by)
        VALUES($1,$2,$4),($1,$3,$4)`,[parking,sectorA,sectorB,actor]);
      await owner.query(`UPDATE rockdev.shared_approach_runtime_state SET enabled=true,activated_at=clock_timestamp(),
        read_contract_version=3,write_contract_version=3 WHERE singleton`);
      const service=new RockdevSharedApproachServiceV3(pool,new ApproachNetworkService(pool,'/tmp/unused-v3-network'));
      const common=()=>({mutationId:randomUUID(),observedAt:'2026-10-07T12:00:00Z'});
      const created=await service.create(actor,{...common(),approachId,name:'Two alternatives',parkingId:parking,
        segments:[
          {segmentId:sharedSegment,sections:[{mode:'FREE',coordinates:[[-8.52,40],[-8.51,40.001]]}]},
          {segmentId:northSegment,sections:[{mode:'FREE',coordinates:[[-8.51,40.001],[-8.46,40.03]]}]},
          {segmentId:southSegment,sections:[{mode:'FREE',coordinates:[[-8.51,40.001],[-8.47,39.97]]}]},
        ],paths:[
          {pathId:sharedPath,segmentIds:[sharedSegment,northSegment],notes:'North',characteristics:[]},
          {pathId:alternativePath,segmentIds:[sharedSegment,southSegment],notes:'South',characteristics:[]},
        ],owners:[{sectorId:sectorA,pathId:sharedPath},{sectorId:sectorB,pathId:sharedPath},{sectorId:sectorA,pathId:alternativePath}]});
      expect(created.schemaVersion).toBe(3);
      const accessA=await service.forPlace(actor,sectorA),accessB=await service.forPlace(actor,sectorB);
      expect(accessA.approaches[0]!.owners.filter(owner=>owner.sectorId===sectorA)).toHaveLength(2);
      expect(accessB.approaches[0]!.owners.filter(owner=>owner.pathId===sharedPath)).toHaveLength(2);
      expect(accessA.approaches[0]!.paths.find(path=>path.pathId===sharedPath)!.coordinates.at(-1)).toEqual([-8.46,40.03]);
      const allowed={check:async()=>({allowed:true})} as unknown as AccessService,
        legacySync=new RockdevOfflineSyncV9Service(pool,allowed,new RockdevPlaceService(pool,allowed),new CollaborationService(pool)),
        offline=new RockdevOfflineSyncV11Service(pool,legacySync,new RockdevOfflineApproachSyncV11(allowed,service)),
        operationId=randomUUID(),batch={schemaVersion:11 as const,contract:'topomare.rockdev.offline-sync.v11' as const,
          batchId:randomUUID(),deviceId:randomUUID(),createdAt:'2026-10-07T12:01:00Z',operations:[{kind:'APPROACH_PATH' as const,
            operationId,observedAt:'2026-10-07T12:01:00Z',approachId,pathId:alternativePath,selectedSectorIds:[sectorA],
            ownerContext:accessA.ownerContext.filter(context=>context.pathId===alternativePath),notes:{expectedRevision:1,value:'Saved offline'}}]};
      const synced=await offline.submit(actor,batch);expect(synced).toMatchObject({stage:'COMMITTED',results:[{status:'APPLIED',recordId:alternativePath,
        approachMutation:{schemaVersion:3,resourceKind:'PATH',resourceId:alternativePath}}]});
      expect((await offline.submit(actor,batch)).replayed).toBe(true);
      expect((await service.forPlace(actor,sectorA)).approaches[0]!.paths.find(path=>path.pathId===alternativePath)!.notes).toBe('Saved offline');
      const forked=await service.path(actor,approachId,sharedPath,{...common(),selectedSectorIds:[sectorA],
        ownerContext:accessA.ownerContext,notes:{expectedRevision:1,value:'A-only note'}});
      expect(forked.forkedPathId).toBeDefined();
      const afterA=await service.forPlace(actor,sectorA),afterB=await service.forPlace(actor,sectorB);
      expect(afterA.approaches[0]!.owners.find(owner=>owner.sectorId===sectorA&&owner.pathId===forked.forkedPathId)).toBeDefined();
      expect(afterB.approaches[0]!.owners.find(owner=>owner.sectorId===sectorB)!.pathId).toBe(sharedPath);
      expect(afterB.approaches[0]!.paths.find(path=>path.pathId===sharedPath)!.notes).toBe('North');
      await service.preferences(actor,sectorA,{...common(),expectedRevision:1,preferences:afterA.approaches[0]!.owners
        .filter(owner=>owner.sectorId===sectorA).map(owner=>({approachId,pathId:owner.pathId,tier:1}))});
      expect((await service.forPlace(actor,sectorA)).approaches[0]!.owners.filter(owner=>owner.sectorId===sectorA)
        .every(owner=>owner.preferenceTier===1&&owner.preferred)).toBe(true);
    });
  },30_000);
});
