import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {ApproachRecordV3Schema} from '@topomare/rockdev-contracts';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {ApproachNetworkService} from '../src/rockdev/approach-network-service.js';
import {captureAccessRegroupSnapshot,transferRegroupedAccess} from '../src/rockdev/regrouping-access.js';
import {RockdevSharedApproachServiceV3} from '../src/rockdev/shared-approach-service-v3.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('access-preserving regrouping',()=>{
  it('unions paths by actual member movement and materializes inherited Area parking without changing geometry revisions',async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(),mutationId=randomUUID(),area=randomUUID(),source=randomUUID(),successor=randomUUID();
      const boulder=randomUUID(),parking=randomUUID(),approachId=randomUUID(),pathId=randomUUID(),segmentId=randomUUID();
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-regroup-access-fixture',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",
        ['a'.repeat(64),actor]);
      await owner.query("SELECT set_config('rockdev.human_actor_id',$1,true)",[actor]);
      await owner.query(`INSERT INTO rockdev.development_place_containers
        (id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by) VALUES
        ($1,'AREA',NULL,0,'Area','DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.5,40),4326),
          ST_MakeEnvelope(-8.6,39.9,-8.4,40.1,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$4),
        ($2,'SECTOR',$1,1,'Source','DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.51,40),4326),
          ST_MakeEnvelope(-8.53,39.98,-8.49,40.02,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$4),
        ($3,'SECTOR',$1,1,'Successor','DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.47,40),4326),
          ST_MakeEnvelope(-8.49,39.98,-8.45,40.02,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$4)`,[area,source,successor,actor]);
      await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
        position_source,creation_origin,standalone_lifecycle,feature_kind,parent_place_id,membership_mode)
        VALUES($1,NULL,'Moved member','DIRECT',$2,2,ST_SetSRID(ST_Point(-8.51,40),4326),
          'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER',$3,'AUTOMATIC')`,[boulder,actor,source]);
      await owner.query(`INSERT INTO rockdev.access_parkings(id,name,location,provenance,created_by)
        VALUES($1,'Area parking',ST_SetSRID(ST_Point(-8.55,40),4326),'{"source":"MANUAL"}'::jsonb,$2)`,[parking,actor]);
      await owner.query(`INSERT INTO rockdev.access_parking_place_links(parking_id,place_id,linked_by) VALUES($1,$2,$3)`,[parking,area,actor]);
      await owner.query(`UPDATE rockdev.shared_approach_runtime_state SET enabled=true,activated_at=clock_timestamp(),
        read_contract_version=3,write_contract_version=3 WHERE singleton`);
      const service=new RockdevSharedApproachServiceV3(pool,new ApproachNetworkService(pool,'/tmp/unused-regroup-network'));
      const common=()=>({mutationId:randomUUID(),observedAt:'2026-10-07T12:00:00Z'});
      await service.create(actor,{...common(),approachId,name:'Merged option',parkingId:parking,
        segments:[{segmentId,sections:[{mode:'FREE',coordinates:[[-8.55,40],[-8.44,40.04]]}]}],
        paths:[{pathId,segmentIds:[segmentId],notes:'Preserve me',characteristics:[]}],
        owners:[{sectorId:source,pathId},{sectorId:successor,pathId}]});
      let sourceAccess=await service.forPlace(actor,source),successorAccess=await service.forPlace(actor,successor);
      await service.preferences(actor,source,{...common(),expectedRevision:1,preferences:[{approachId,pathId,tier:1}]});
      await service.preferences(actor,successor,{...common(),expectedRevision:1,preferences:[{approachId,pathId,tier:2}]});
      sourceAccess=await service.forPlace(actor,source);successorAccess=await service.forPlace(actor,successor);
      expect(sourceAccess.approaches[0]!.owners.find(owner=>owner.sectorId===source)!.preferenceTier).toBe(1);
      expect(successorAccess.approaches[0]!.owners.find(owner=>owner.sectorId===successor)!.preferenceTier).toBe(2);
      const snapshot=await captureAccessRegroupSnapshot(owner);
      await owner.query(`UPDATE rockdev.boulders SET parent_place_id=$2,aggregate_revision=aggregate_revision+1,
        geometry_revision=geometry_revision+1 WHERE id=$1`,[boulder,successor]);
      await owner.query(`UPDATE rockdev.development_place_containers SET tombstoned_at=clock_timestamp(),tombstoned_by=$2,
        tombstone_reason='group_merged',aggregate_revision=aggregate_revision+1 WHERE id=$1`,[source,actor]);
      await transferRegroupedAccess(owner,actor,mutationId,snapshot);
      const owners=(await owner.query(`SELECT sector_id,path_id,preference_tier::int,retired_at IS NOT NULL retired
        FROM rockdev.shared_approach_owners WHERE approach_id=$1 ORDER BY sector_id`,[approachId])).rows;
      expect(owners).toEqual([
        {sector_id:source,path_id:pathId,preference_tier:1,retired:true},
        {sector_id:successor,path_id:pathId,preference_tier:1,retired:false},
      ].sort((a,b)=>a.sector_id.localeCompare(b.sector_id)));
      expect((await owner.query(`SELECT 1 FROM rockdev.access_parking_place_links WHERE parking_id=$1 AND place_id=$2`,
        [parking,successor])).rowCount).toBe(1);
      const record=ApproachRecordV3Schema.parse((await owner.query(`SELECT payload FROM rockdev.shared_approaches WHERE id=$1`,[approachId])).rows[0]!.payload);
      expect(record.owners.map(item=>item.sectorId)).toEqual([successor]);
      expect(record.paths[0]!.geometryRevision).toBe(1);expect(record.paths[0]!.notes).toBe('Preserve me');
      expect((await owner.query(`SELECT action FROM rockdev.shared_access_regroup_events WHERE mutation_id=$1 ORDER BY action`,[mutationId])).rows.map(row=>row.action))
        .toEqual(expect.arrayContaining(['ASSOCIATION_UNIONED','PARKING_INHERITED']));
    });
  },30_000);
});
