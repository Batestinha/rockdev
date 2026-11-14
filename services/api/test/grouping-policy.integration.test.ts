import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {RockdevGroupingPolicyService} from '../src/rockdev/grouping-policy-service.js';
import {reconcilePlaceGroups} from '../src/rockdev/place-grouping.js';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import {RockdevBrowseV2Service} from '../src/rockdev/browse-v2-service.js';
import type {PoolClient} from 'pg';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE,actor=randomUUID();
async function boulder(client:PoolClient,metres:number){
  await client.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-grouping-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",["a".repeat(64),actor]);
  const id=randomUUID();await client.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,
    location,position_source,creation_origin,standalone_lifecycle,feature_kind)
    VALUES($1,NULL,$2,'DIRECT',$3,2,ST_Project(ST_SetSRID(ST_Point(-4.2,40),4326)::geography,
      $4::double precision,pi()/2)::geometry,'MANUAL','DIRECT','DEVELOPMENT_STARTED','BOULDER')`,
    [id,'Distance test '+id.slice(0,8),actor,metres]);return id;
}
async function memberships(client:PoolClient,ids:string[]){return (await client.query(`SELECT b.id,b.parent_place_id sector,
  s.parent_id area,a.parent_id region FROM rockdev.boulders b JOIN rockdev.development_place_containers s ON s.id=b.parent_place_id
  JOIN rockdev.development_place_containers a ON a.id=s.parent_id WHERE b.id=ANY($1::uuid[]) ORDER BY b.id`,[ids])).rows;}
describe.skipIf(!file)('geographic container distance policy',()=>{
  it('supports the historical migration bootstrap before name components exist',async()=>discoveryDatabaseFixture(file!,async owner=>{
    const id=await boulder(owner,0);
    await owner.query('ALTER TABLE rockdev.development_place_containers RENAME COLUMN name_components TO future_name_components');
    await reconcilePlaceGroups(owner,actor,randomUUID());
    expect((await memberships(owner,[id]))[0]!.sector).toBeTruthy();
  }));
  it('retains parent names even when merging children empties their original Area and Region',async()=>discoveryDatabaseFixture(file!,async owner=>{
    const ids=[await boulder(owner,0),await boulder(owner,6500)];
    await reconcilePlaceGroups(owner,actor,randomUUID());
    const before=await memberships(owner,ids);
    for(const kind of ['sector','area','region']){
      expect(new Set(before.map(row=>row[kind])).size).toBe(2);
      for(const [i,row] of before.entries())await owner.query('UPDATE rockdev.development_place_containers SET name=$2,aggregate_revision=aggregate_revision+1 WHERE id=$1',[row[kind],`${kind} ${i===0?'Amores':'Califórnia'}`]);
    }
    await reconcilePlaceGroups(owner,actor,randomUUID(),{sectorMetres:7000,areaMetres:8000,regionMetres:10000});
    const after=await memberships(owner,ids);
    for(const kind of ['sector','area','region']){
      expect(new Set(after.map(row=>row[kind])).size).toBe(1);
      expect((await owner.query('SELECT name_components FROM rockdev.development_place_containers WHERE id=$1',[after[0]![kind]])).rows[0].name_components.sort())
        .toEqual([`${kind} Amores`,`${kind} Califórnia`].sort());
    }
  }));
  it('previews without changing evidence, applies every distance, and uses the policy on later edits',async()=>
    discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const ids=[];for(const metres of [0,80,700,6500])ids.push(await boulder(owner,metres));
      await reconcilePlaceGroups(owner,actor,randomUUID());
      const service=new RockdevGroupingPolicyService(pool),policy=await service.read(),before=await memberships(owner,ids);
      expect(new Set(before.map(row=>row.sector)).size).toBe(4);
      expect(new Set(before.map(row=>row.area)).size).toBe(3);
      expect(new Set(before.map(row=>row.region)).size).toBe(2);
      const namedGroups=[...new Set(before.map(row=>row.sector))];
      for(const [i,id] of namedGroups.entries())await owner.query('UPDATE rockdev.development_place_containers SET name=$2,aggregate_revision=aggregate_revision+1 WHERE id=$1',[id,['Amores','Califórnia','Pedra, Mar e Sol','Outro'][i]]);
      for(const kind of ['area','region'])for(const [i,id] of [...new Set(before.map(row=>row[kind]))].entries())
        await owner.query('UPDATE rockdev.development_place_containers SET name=$2,aggregate_revision=aggregate_revision+1 WHERE id=$1',[id,`${kind} named ${i}`]);
      const evidence=(await owner.query('SELECT count(*)::int n FROM rockdev.place_grouping_events')).rows[0].n;
      const distances={sectorMetres:100,areaMetres:1000,regionMetres:10000};
      const preview=await service.preview(actor,{expectedRevision:policy.revision,distances});
      expect(await memberships(owner,ids)).toEqual(before);
      expect((await owner.query('SELECT count(*)::int n FROM rockdev.place_grouping_events')).rows[0].n).toBe(evidence);
      expect(await service.read()).toEqual(policy);
      expect((await owner.query('SELECT count(*)::int n FROM rockdev.development_place_containers WHERE cardinality(name_components)>0')).rows[0].n).toBe(0);
      for(const kind of ['SECTOR','AREA','REGION'] as const)expect(preview.changes[kind].retired).toBeGreaterThan(0);
      const request={expectedRevision:policy.revision,distances,stateSha256:preview.stateSha256,mutationId:randomUUID()};
      const applied=await service.apply(actor,request);
      expect(applied.changes).toEqual(preview.changes);
      expect(applied.policy).toMatchObject({revision:policy.revision+1,distances,updatedBy:actor});
      expect(await service.apply(actor,request)).toEqual(applied);
      const after=await memberships(owner,ids);
      expect(new Set(after.map(row=>row.sector)).size).toBe(3);
      expect(new Set(after.map(row=>row.area)).size).toBe(2);
      expect(new Set(after.map(row=>row.region)).size).toBe(1);
      const composed=(await owner.query(`SELECT id,name_components FROM rockdev.development_place_containers
        WHERE id=ANY($1::uuid[])`,[[...new Set(after.map(row=>row.sector))]])).rows;
      expect(composed.flatMap(row=>row.name_components).sort()).toEqual(['Amores','Califórnia','Pedra, Mar e Sol','Outro'].sort());
      expect(composed.some(row=>row.name_components.length===2)).toBe(true);
      for(const kind of ['area','region']){
        const names=(await owner.query('SELECT name_components FROM rockdev.development_place_containers WHERE id=ANY($1::uuid[])',[[...new Set(after.map(row=>row[kind]))]])).rows.flatMap(row=>row.name_components);
        expect(new Set(names).size).toBe(new Set(before.map(row=>row[kind])).size);
      }
      await reconcilePlaceGroups(owner,actor,randomUUID());
      expect((await owner.query('SELECT id,name_components FROM rockdev.development_place_containers WHERE id=ANY($1::uuid[])',
        [composed.map(row=>row.id)])).rows).toEqual(composed);
      await expect(service.apply(actor,{...request,distances:{...distances,sectorMetres:101}})).rejects.toMatchObject({code:'idempotency_conflict'});
      const later=await boulder(owner,170);await reconcilePlaceGroups(owner,actor,randomUUID());
      const updated=await memberships(owner,[ids[1]!,later]);expect(updated[0].sector).toBe(updated[1].sector);
      // New distances apply to future physical edits, without replacing the
      // stable Boulder identities or changing retained earlier receipts.
      expect(await service.apply(actor,request)).toEqual(applied);
    }));
  it('keeps names through merge/split/remerge, makes every name searchable, and respects explicit renames',async()=>discoveryDatabaseFixture(file!,async(owner,pool)=>{
    const ids=[await boulder(owner,0),await boulder(owner,80),await boulder(owner,160)];
    const distances={sectorMetres:50,areaMetres:500,regionMetres:5000};
    await reconcilePlaceGroups(owner,actor,randomUUID(),distances);
    const initial=await memberships(owner,ids);
    for(const [i,row] of initial.entries())await owner.query('UPDATE rockdev.development_place_containers SET name=$2,aggregate_revision=aggregate_revision+1 WHERE id=$1',
      [row.sector,['Amores','Califórnia','Pedra, Mar e Sol'][i]]);
    await reconcilePlaceGroups(owner,actor,randomUUID(),{...distances,sectorMetres:100});
    const merged=(await memberships(owner,ids))[0]!.sector;
    const names=(await owner.query('SELECT name_components FROM rockdev.development_place_containers WHERE id=$1',[merged])).rows[0].name_components;
    expect(names).toHaveLength(3);
    const access={currentActor:()=>({topomareUserId:actor}),check:async()=>({allowed:true})};
    const places=new RockdevPlaceService(pool,access as never),browse=new RockdevBrowseV2Service(pool);
    for(const q of names){
      expect((await places.browse(actor,'SEARCH',{q})).places.some(place=>place.placeId===merged)).toBe(true);
      expect((await browse.page({q,mode:'FLAT',archive:'ACTIVE',sort:'PATH_ASC',limit:100,characteristicFilters:[]})).nodes.some(node=>node.placeId===merged)).toBe(true);
      expect((await places.inventory(actor,{q,kind:'SECTOR',limit:100})).entries.some((entry:{placeId?:string})=>entry.placeId===merged)).toBe(true);
    }
    await reconcilePlaceGroups(owner,actor,randomUUID(),distances);
    expect(new Set((await memberships(owner,ids)).map(row=>row.sector)).size).toBe(3);
    await reconcilePlaceGroups(owner,actor,randomUUID(),{...distances,sectorMetres:100});
    const final=(await memberships(owner,ids))[0]!.sector;
    expect((await owner.query('SELECT name_components FROM rockdev.development_place_containers WHERE id=$1',[final])).rows[0].name_components).toEqual(names);
    await owner.query('UPDATE rockdev.development_place_containers SET name=$2,aggregate_revision=aggregate_revision+1 WHERE id=$1',[final,'Chosen new name']);
    expect((await owner.query('SELECT name_components FROM rockdev.development_place_containers WHERE id=$1',[final])).rows[0].name_components).toEqual([]);
    await reconcilePlaceGroups(owner,actor,randomUUID(),{...distances,sectorMetres:100});
    expect((await owner.query('SELECT name_components FROM rockdev.development_place_containers WHERE id=$1',[final])).rows[0].name_components).toEqual(['Chosen new name']);
  }));
  it('rejects stale place previews and concurrent policy revisions atomically',async()=>discoveryDatabaseFixture(file!,async(owner,pool)=>{
    const id=await boulder(owner,0);await reconcilePlaceGroups(owner,actor,randomUUID());
    const service=new RockdevGroupingPolicyService(pool),policy=await service.read();
    const preview=await service.preview(actor,{expectedRevision:policy.revision,distances:policy.distances});
    await owner.query('UPDATE rockdev.boulders SET name=$2,aggregate_revision=aggregate_revision+1 WHERE id=$1',[id,'Concurrent name']);
    await expect(service.apply(actor,{expectedRevision:policy.revision,distances:policy.distances,
      stateSha256:preview.stateSha256,mutationId:randomUUID()})).rejects.toMatchObject({code:'preview_stale'});
    expect(await service.read()).toEqual(policy);
    const fresh=await service.preview(actor,{expectedRevision:policy.revision,distances:policy.distances});
    await service.apply(actor,{expectedRevision:policy.revision,distances:policy.distances,stateSha256:fresh.stateSha256,mutationId:randomUUID()});
    await expect(service.apply(actor,{expectedRevision:policy.revision,distances:policy.distances,
      stateSha256:fresh.stateSha256,mutationId:randomUUID()})).rejects.toMatchObject({code:'revision_conflict'});
  }));
  it('retains applied revisions as immutable evidence',async()=>discoveryDatabaseFixture(file!,async(owner)=>{
    await owner.query('SAVEPOINT immutable_policy');
    await expect(owner.query('UPDATE rockdev.geographic_grouping_policy_revisions SET sector_metres=51 WHERE revision=1')).rejects.toThrow();
    await owner.query('ROLLBACK TO SAVEPOINT immutable_policy');
    await owner.query('SAVEPOINT immutable_policy_delete');
    await expect(owner.query('DELETE FROM rockdev.geographic_grouping_policy_revisions WHERE revision=1')).rejects.toThrow();
    await owner.query('ROLLBACK TO SAVEPOINT immutable_policy_delete');
  }));
});
