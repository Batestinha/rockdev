import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {ApproachRecordSchema,approachLength} from '@topomare/rockdev-contracts';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {RockdevAccessRouteService} from '../src/rockdev/access-route-service.js';
import {RockdevSharedApproachService} from '../src/rockdev/shared-approach-service.js';
import {ApproachNetworkService} from '../src/rockdev/approach-network-service.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('retained legacy Sector approach conversion',()=>{
  it('keeps route bytes and receipts, converts valid Sector geometry, retains Boulder history and permits independent edits',async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(),sector=randomUUID(),parking=randomUUID(),entry=randomUUID(),boulder=randomUUID();
      const start:[number,number]=[-8.505,40],end:[number,number]=[-8.5,40.001];
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-legacy-approach-fixture',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
      await owner.query(`INSERT INTO rockdev.development_place_containers
        (id,kind,depth,name,lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by)
        VALUES($1,'SECTOR',0,'Historical Sector','POTENTIAL_UNVISITED',ST_SetSRID(ST_Point(-8.5,40),4326),
          ST_MakeEnvelope(-8.51,39.99,-8.49,40.01,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$2)`,[sector,actor]);
      await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
        position_source,creation_origin,standalone_lifecycle,feature_kind,parent_place_id,membership_mode)
        VALUES($1,NULL,'Historical Boulder','DIRECT',$2,2,ST_SetSRID(ST_Point(-8.5,40.001),4326),
          'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER',$3,'AUTOMATIC')`,[boulder,actor,sector]);
      await owner.query(`INSERT INTO rockdev.access_parkings(id,name,location,provenance,created_by)
        VALUES($1,'Historical parking',ST_SetSRID(ST_Point(-8.505,40),4326),' {"source":"MANUAL"}'::jsonb,$2)`,[parking,actor]);
      await owner.query('INSERT INTO rockdev.access_parking_place_links(parking_id,place_id,linked_by) VALUES($1,$2,$3)',[parking,sector,actor]);
      await owner.query(`INSERT INTO rockdev.sector_access_points(id,sector_id,name,location,provenance,created_by)
        VALUES($1,$2,'Named entry',ST_SetSRID(ST_Point(-8.5,40.001),4326),'{"source":"MANUAL"}'::jsonb,$3)`,[entry,sector,actor]);
      const legacy=new RockdevAccessRouteService(pool),common=()=>({mutationId:randomUUID(),observedAt:'2026-09-30T10:00:00Z'});
      const requests=[{kind:'SECTOR_ACCESS_POINT' as const,accessPointId:entry},{kind:'BOULDER' as const,boulderId:boulder}];
      const routes=[];
      for(const destination of requests){
        const request={...common(),name:'Saved walking approach',parkingId:parking,destination,notes:'Preserved note',provenance:{source:'MANUAL' as const},
          legs:[{legId:randomUUID(),from:{kind:'PARKING' as const,parkingId:parking},to:destination,direction:'BOTH' as const,geometry:{type:'LineString' as const,coordinates:[start,end]}}],
          characteristics:[{key:'APPROACH_SAFETY' as const,valueSchemaVersion:1 as const,value:{stars:2 as const}}]};
        routes.push({request,response:await legacy.createRoute(actor,request)});
      }
      const before=(await owner.query(`SELECT to_jsonb(r) payload FROM rockdev.approach_routes r ORDER BY id`)).rows;
      const receipts=(await owner.query('SELECT to_jsonb(m) payload FROM rockdev.access_mutations m ORDER BY mutation_id')).rows;
      expect((await owner.query('SELECT rockdev.convert_historical_sector_approaches() result')).rows[0]!.result).toEqual({converted:1,historical:1});
      expect((await owner.query('SELECT rockdev.convert_historical_sector_approaches() result')).rows[0]!.result).toEqual({converted:0,historical:0});
      expect((await owner.query(`SELECT to_jsonb(r) payload FROM rockdev.approach_routes r ORDER BY id`)).rows).toEqual(before);
      expect((await owner.query('SELECT to_jsonb(m) payload FROM rockdev.access_mutations m ORDER BY mutation_id')).rows).toEqual(receipts);
      const converted=ApproachRecordSchema.parse((await owner.query('SELECT payload FROM rockdev.shared_approaches WHERE id=$1',[routes[0]!.response.resourceId])).rows[0]!.payload);
      expect(converted.owners).toHaveLength(1);expect(converted.owners[0]).toMatchObject({sectorId:sector,preferenceTier:null,preferred:false});
      expect(converted.paths[0]!.coordinates).toEqual([start,end]);expect(converted.paths[0]!.distanceMetres).toBeCloseTo(approachLength([start,end]),2);
      expect(converted.paths[0]!.characteristics[0]).toMatchObject({key:'APPROACH_SAFETY',value:{stars:2},actorUserId:actor,status:'ACTIVE'});
      expect((await owner.query('SELECT disposition,approach_id FROM rockdev.legacy_approach_migrations WHERE route_id=$1',[routes[1]!.response.resourceId])).rows[0])
        .toMatchObject({disposition:'SECTOR_REASSIGNMENT_REQUIRED',approach_id:null});
      await owner.query('UPDATE rockdev.shared_approach_runtime_state SET enabled=true,activated_at=clock_timestamp() WHERE singleton');
      await owner.query('SET LOCAL ROLE rockdev_api');
      const service=new RockdevSharedApproachService(pool,new ApproachNetworkService(pool,'/tmp/unused-legacy-network'));
      const access=await service.forPlace(actor,sector),pathId=converted.paths[0]!.pathId;
      await service.path(actor,converted.approachId,pathId,{...common(),ownerContext:access.ownerContext,notes:{expectedRevision:1,value:'Independent new note'}});
      expect((await service.forPlace(actor,sector)).approaches[0]!.paths[0]!.notes).toBe('Independent new note');
      const historical=(await service.forPlace(actor,boulder)).historicalRoutes!;
      expect(historical).toHaveLength(1);expect(historical[0]!.disposition).toBe('SECTOR_REASSIGNMENT_REQUIRED');
      expect((await service.forPlace(actor,boulder)).approaches).toEqual([]);
      const reassignPath=randomUUID(),reassignSegment=randomUUID(),sourceId=routes[1]!.response.resourceId;
      const reassign={...common(),approachId:sourceId,name:'Explicit Sector approach',parkingId:parking,
        legacyRoute:{routeId:sourceId,expectedRevision:1},segments:[{segmentId:reassignSegment,sections:[{mode:'FREE' as const,coordinates:[start,end]}]}],
        paths:[{pathId:reassignPath,entryPointId:entry,segmentIds:[reassignSegment],notes:'Preserved note',characteristics:[]}],owners:[{sectorId:sector,pathId:reassignPath}]};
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
  },30_000);
});
