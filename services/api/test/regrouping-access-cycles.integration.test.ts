import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../src/database.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {captureAccessRegroupSnapshot,transferRegroupedAccess} from '../src/rockdev/regrouping-access.js';
import {RockdevSharedApproachServiceV3} from '../src/rockdev/shared-approach-service-v3.js';
import {ApproachNetworkService} from '../src/rockdev/approach-network-service.js';
import {RockdevGroupingPolicyService} from '../src/rockdev/grouping-policy-service.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
async function fixture(c:PoolClient,pool:DatabasePool){
  const actor=randomUUID(),area=randomUUID(),a=randomUUID(),b=randomUUID(),memberA=randomUUID(),memberB=randomUUID(),
    parking=randomUUID(),otherParking=randomUUID(),approachId=randomUUID(),paths=[randomUUID(),randomUUID()],segment=randomUUID();
  await c.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-regroup-cycles',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
  await c.query("SELECT set_config('rockdev.human_actor_id',$1,true)",[actor]);
  await c.query(`INSERT INTO rockdev.development_place_containers(id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by)
    VALUES($1,'AREA',NULL,0,'Area','DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.5,40),4326),ST_MakeEnvelope(-8.7,39.8,-8.3,40.2,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$4),
    ($2,'SECTOR',$1,1,'A','DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.51,40),4326),ST_MakeEnvelope(-8.53,39.98,-8.49,40.02,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$4),
    ($3,'SECTOR',$1,1,'B','DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.47,40),4326),ST_MakeEnvelope(-8.49,39.98,-8.45,40.02,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$4)`,[area,a,b,actor]);
  await c.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,position_source,creation_origin,standalone_lifecycle,feature_kind,parent_place_id,membership_mode)
    SELECT id,NULL,'Member','DIRECT',$2,2,ST_SetSRID(ST_Point(-8.51,40),4326),'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER',$3,'AUTOMATIC'
    FROM unnest($1::uuid[]) id`,[[memberA,memberB],actor,a]);
  await c.query(`INSERT INTO rockdev.access_parkings(id,name,location,notes,provenance,created_by)
    SELECT id,'Same name',ST_SetSRID(ST_Point(-8.55,40),4326),'Exact original note','{"source":"MANUAL"}',$2 FROM unnest($1::uuid[]) id`,[[parking,otherParking],actor]);
  await c.query(`INSERT INTO rockdev.access_parking_place_links(parking_id,place_id,linked_by) SELECT id,$2,$3 FROM unnest($1::uuid[]) id`,[[parking,otherParking],area,actor]);
  await c.query(`UPDATE rockdev.shared_approach_runtime_state SET enabled=true,activated_at=clock_timestamp(),read_contract_version=3,write_contract_version=3 WHERE singleton`);
  const service=new RockdevSharedApproachServiceV3(pool,new ApproachNetworkService(pool,'/tmp/unused-cycles-network'));
  await service.create(actor,{mutationId:randomUUID(),observedAt:new Date().toISOString(),approachId,name:'Distinct identical paths',parkingId:parking,
    segments:[{segmentId:segment,sections:[{mode:'FREE',coordinates:[[-8.55,40],[-8.44,40.04]]}]}],
    paths:paths.map(pathId=>({pathId,segmentIds:[segment],notes:pathId,characteristics:[]})),owners:paths.map(pathId=>({sectorId:a,pathId}))});
  const move=async(id:string,sector:string)=>c.query('UPDATE rockdev.boulders SET parent_place_id=$2,aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 WHERE id=$1',[id,sector]);
  const transfer=async(work:()=>Promise<unknown>)=>{const before=await captureAccessRegroupSnapshot(c);await work();await transferRegroupedAccess(c,actor,randomUUID(),before);};
  return {actor,area,a,b,memberA,memberB,parking,otherParking,approachId,paths,service,move,transfer};
}
describe.skipIf(!file)('regrouping cycles and hierarchy-only access changes',()=>{
  it('is a no-op when unchanged, and preserves both parking IDs when the same Sector changes Area',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const f=await fixture(c,pool),original=(await c.query('SELECT id,ST_AsEWKB(location) coordinates,name,notes,provenance FROM rockdev.access_parkings ORDER BY id')).rows;
      await f.transfer(async()=>{});expect((await c.query('SELECT count(*)::int count FROM rockdev.shared_access_regroup_events')).rows[0].count).toBe(0);
      await f.transfer(()=>c.query('UPDATE rockdev.development_place_containers SET parent_id=NULL,depth=0,aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 WHERE id=$1',[f.a]));
      const access=await f.service.forPlace(f.actor,f.a);expect(access.parkings.map(p=>p.parkingId).sort()).toEqual([f.parking,f.otherParking].sort());
      expect((await c.query('SELECT id,ST_AsEWKB(location) coordinates,name,notes,provenance FROM rockdev.access_parkings ORDER BY id')).rows).toEqual(original);
      const events=Number((await c.query('SELECT count(*) count FROM rockdev.shared_access_regroup_events')).rows[0].count);
      await f.transfer(async()=>{});expect(Number((await c.query('SELECT count(*) count FROM rockdev.shared_access_regroup_events')).rows[0].count)).toBe(events);
      expect(access.approaches[0]!.paths.map(path=>path.geometryRevision)).toEqual([1,1]);
    });
  });

  it('inherits every path on split, combines preference tiers on merge, and preserves identities through a repeated split',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const f=await fixture(c,pool);await f.transfer(()=>f.move(f.memberB,f.b));
      let a=await f.service.forPlace(f.actor,f.a),b=await f.service.forPlace(f.actor,f.b);
      expect(b.approaches[0]!.paths.map(p=>p.pathId).sort()).toEqual([...f.paths].sort());
      expect(b.parkings.map(p=>p.parkingId).sort()).toEqual([f.parking,f.otherParking].sort());
      for(const [sector,access,tier] of [[f.a,a,3],[f.b,b,1]] as const)await f.service.preferences(f.actor,sector,{mutationId:randomUUID(),observedAt:new Date().toISOString(),
        expectedRevision:access.preferenceRevision!,preferences:f.paths.map(pathId=>({approachId:f.approachId,pathId,tier}))});
      await f.transfer(async()=>{await f.move(f.memberB,f.a);await c.query("UPDATE rockdev.development_place_containers SET tombstoned_at=clock_timestamp(),tombstoned_by=$2,tombstone_reason='group_merged',aggregate_revision=aggregate_revision+1 WHERE id=$1",[f.b,f.actor]);});
      a=await f.service.forPlace(f.actor,f.a);expect(a.approaches[0]!.owners.filter(o=>o.sectorId===f.a).map(o=>o.preferenceTier)).toEqual([1,1]);
      expect((await c.query('SELECT retirement_kind FROM rockdev.shared_approach_owners WHERE sector_id=$1',[f.b])).rows.map(row=>row.retirement_kind)).toEqual(['REGROUPING','REGROUPING']);
      // Sector tombstones are permanent: a later split creates a new Sector,
      // while retaining the same approach and path identities.
      const nextSector=randomUUID();await f.transfer(async()=>{
        await c.query(`INSERT INTO rockdev.development_place_containers(id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by)
          SELECT $1,kind,parent_id,depth,'Repeated split',lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by
          FROM rockdev.development_place_containers WHERE id=$2`,[nextSector,f.b]);
        await f.move(f.memberB,nextSector);
      });f.b=nextSector;
      b=await f.service.forPlace(f.actor,f.b);expect(b.approaches[0]!.owners.filter(o=>o.sectorId===f.b)).toHaveLength(2);
      expect(b.approaches[0]!.paths.map(path=>path.geometryRevision)).toEqual([1,1]);
      const record=b.approaches[0]!;await f.service.owners(f.actor,f.approachId,{mutationId:randomUUID(),observedAt:new Date().toISOString(),expectedMembershipRevision:record.membershipRevision,
        owners:record.owners.filter(o=>!(o.sectorId===f.b&&o.pathId===f.paths[0])).map(o=>({sectorId:o.sectorId,pathId:o.pathId})),ownerContext:b.ownerContext});
      const before=(await c.query('SELECT record_revision FROM rockdev.shared_approaches WHERE id=$1',[f.approachId])).rows[0];
      await f.transfer(async()=>{});expect((await c.query('SELECT record_revision FROM rockdev.shared_approaches WHERE id=$1',[f.approachId])).rows[0]).toEqual(before);
      expect((await f.service.forPlace(f.actor,f.b)).approaches[0]!.owners.filter(o=>o.sectorId===f.b)).toHaveLength(1);
      expect((await c.query('SELECT retirement_kind FROM rockdev.shared_approach_owners WHERE sector_id=$1 AND path_id=$2',[f.b,f.paths[0]])).rows[0].retirement_kind).toBe('USER');
    });
  });

  it('retains newly orphaned access for review and makes the next unchanged regrouping a no-op',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const f=await fixture(c,pool);
      await f.transfer(()=>c.query('UPDATE rockdev.boulders SET parent_place_id=NULL,aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 WHERE id=ANY($1::uuid[])',[[f.memberA,f.memberB]]));
      expect((await c.query('SELECT count(*)::int count FROM rockdev.shared_approach_owners WHERE approach_id=$1 AND retired_at IS NULL',[f.approachId])).rows[0].count).toBe(2);
      const orphaned=(await c.query("SELECT action FROM rockdev.shared_access_regroup_events ORDER BY action")).rows;
      expect(orphaned.map(row=>row.action)).toEqual(['ASSOCIATION_ORPHANED','ASSOCIATION_ORPHANED','PARKING_ORPHANED','PARKING_ORPHANED']);
      await f.transfer(async()=>{});expect((await c.query('SELECT action FROM rockdev.shared_access_regroup_events ORDER BY action')).rows).toEqual(orphaned);
    });
  });

  it('rolls back hierarchy, approach transfers, revisions and audit when a parking would exceed its place-link capacity',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const f=await fixture(c,pool),places=Array.from({length:99},()=>randomUUID());
      await c.query(`INSERT INTO rockdev.development_place_containers(id,kind,depth,name,lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by)
        SELECT id,'AREA',0,'Existing parking owner','DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.5,40),4326),
          ST_MakeEnvelope(-8.7,39.8,-8.3,40.2,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$2 FROM unnest($1::uuid[]) id`,[places,f.actor]);
      await c.query('INSERT INTO rockdev.access_parking_place_links(parking_id,place_id,linked_by) SELECT $1,id,$3 FROM unnest($2::uuid[]) id',[f.parking,places,f.actor]);
      const before=(await c.query('SELECT record_revision,payload FROM rockdev.shared_approaches WHERE id=$1',[f.approachId])).rows;
      await c.query('SAVEPOINT over_capacity');
      await expect(f.transfer(()=>f.move(f.memberB,f.b))).rejects.toThrow('100-place parking association bound');
      await c.query('ROLLBACK TO SAVEPOINT over_capacity');
      expect((await c.query('SELECT parent_place_id FROM rockdev.boulders WHERE id=$1',[f.memberB])).rows[0].parent_place_id).toBe(f.a);
      expect((await c.query('SELECT record_revision,payload FROM rockdev.shared_approaches WHERE id=$1',[f.approachId])).rows).toEqual(before);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.shared_access_regroup_events')).rows[0].n).toBe(0);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.shared_approach_owners WHERE sector_id=$1',[f.b])).rows[0].n).toBe(0);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.access_parking_place_links WHERE parking_id=$1',[f.parking])).rows[0].n).toBe(100);
    });
  });

  it('counts every parking inherited from the new Area when enforcing the Sector response capacity',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const f=await fixture(c,pool),newArea=randomUUID();
      await c.query(`INSERT INTO rockdev.development_place_containers(id,kind,depth,name,lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by)
        SELECT $1,kind,depth,'Full Area',lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by
        FROM rockdev.development_place_containers WHERE id=$2`,[newArea,f.area]);
      await c.query(`WITH parking AS (INSERT INTO rockdev.access_parkings(id,name,location,provenance,created_by)
        SELECT gen_random_uuid(),'Existing new-Area parking',ST_SetSRID(ST_Point(-8.55,40),4326),'{"source":"MANUAL"}',$2
          FROM generate_series(1,1000) RETURNING id)
        INSERT INTO rockdev.access_parking_place_links(parking_id,place_id,linked_by) SELECT id,$1,$2 FROM parking`,[newArea,f.actor]);
      await c.query('SAVEPOINT full_successor');
      await expect(f.transfer(()=>c.query('UPDATE rockdev.development_place_containers SET parent_id=$2,aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 WHERE id=$1',[f.a,newArea])))
        .rejects.toThrow('1000-parking Sector response bound');
      await c.query('ROLLBACK TO SAVEPOINT full_successor');
      expect((await c.query('SELECT parent_id FROM rockdev.development_place_containers WHERE id=$1',[f.a])).rows[0].parent_id).toBe(f.area);
      expect((await f.service.forPlace(f.actor,f.a)).parkings.map(p=>p.parkingId).sort()).toEqual([f.parking,f.otherParking].sort());
      expect((await c.query('SELECT count(*)::int n FROM rockdev.shared_access_regroup_events')).rows[0].n).toBe(0);
    });
  });

  it('invalidates grouping previews after preference changes or a recorded parking suppression',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const f=await fixture(c,pool),grouping=new RockdevGroupingPolicyService(pool),policy=await grouping.read();
      const request={expectedRevision:policy.revision,distances:policy.distances};
      let preview=await grouping.preview(f.actor,request),access=await f.service.forPlace(f.actor,f.a);
      await f.service.preferences(f.actor,f.a,{mutationId:randomUUID(),observedAt:new Date().toISOString(),expectedRevision:access.preferenceRevision!,
        preferences:f.paths.map(pathId=>({approachId:f.approachId,pathId,tier:2}))});
      await expect(grouping.apply(f.actor,{...request,stateSha256:preview.stateSha256,mutationId:randomUUID()})).rejects.toMatchObject({code:'preview_stale'});
      preview=await grouping.preview(f.actor,request);
      await c.query(`INSERT INTO rockdev.access_parking_link_decisions(decision_id,parking_id,place_id,decision,actor_user_id,mutation_id,reason)
        VALUES($1,$2,$3,'SUPPRESS',$4,$5,'Preserve this explicit removal')`,[randomUUID(),f.parking,f.b,f.actor,randomUUID()]);
      await expect(grouping.apply(f.actor,{...request,stateSha256:preview.stateSha256,mutationId:randomUUID()})).rejects.toMatchObject({code:'preview_stale'});
      expect(await grouping.read()).toEqual(policy);
    });
  });
});
