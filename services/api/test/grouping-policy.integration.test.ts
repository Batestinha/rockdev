import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {RockdevGroupingPolicyService} from '../src/rockdev/grouping-policy-service.js';
import {reconcilePlaceGroups} from '../src/rockdev/place-grouping.js';
import type {PoolClient} from 'pg';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE,actor=randomUUID();
async function boulder(client:PoolClient,metres:number){
  const id=randomUUID();await client.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,
    location,position_source,creation_origin,standalone_lifecycle,feature_kind)
    VALUES($1,NULL,$2,'DIRECT',$3,2,ST_Project(ST_SetSRID(ST_Point(-4.2,40),4326)::geography,
      $4::double precision,pi()/2)::geometry,'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER')`,
    [id,'Distance test '+id.slice(0,8),actor,metres]);return id;
}
async function memberships(client:PoolClient,ids:string[]){return (await client.query(`SELECT b.id,b.parent_place_id sector,
  s.parent_id area,a.parent_id region FROM rockdev.boulders b JOIN rockdev.development_place_containers s ON s.id=b.parent_place_id
  JOIN rockdev.development_place_containers a ON a.id=s.parent_id WHERE b.id=ANY($1::uuid[]) ORDER BY b.id`,[ids])).rows;}
describe.skipIf(!file)('geographic container distance policy',()=>{
  it('previews without changing evidence, applies every distance, and uses the policy on later edits',async()=>
    discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const ids=[];for(const metres of [0,80,700,6500])ids.push(await boulder(owner,metres));
      await reconcilePlaceGroups(owner,actor,randomUUID());
      const service=new RockdevGroupingPolicyService(pool),policy=await service.read(),before=await memberships(owner,ids);
      expect(new Set(before.map(row=>row.sector)).size).toBe(4);
      expect(new Set(before.map(row=>row.area)).size).toBe(3);
      expect(new Set(before.map(row=>row.region)).size).toBe(2);
      const evidence=(await owner.query('SELECT count(*)::int n FROM rockdev.place_grouping_events')).rows[0].n;
      const distances={sectorMetres:100,areaMetres:1000,regionMetres:10000};
      const preview=await service.preview(actor,{expectedRevision:policy.revision,distances});
      expect(await memberships(owner,ids)).toEqual(before);
      expect((await owner.query('SELECT count(*)::int n FROM rockdev.place_grouping_events')).rows[0].n).toBe(evidence);
      expect(await service.read()).toEqual(policy);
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
      await expect(service.apply(actor,{...request,distances:{...distances,sectorMetres:101}})).rejects.toMatchObject({code:'idempotency_conflict'});
      const later=await boulder(owner,170);await reconcilePlaceGroups(owner,actor,randomUUID());
      const updated=await memberships(owner,[ids[1]!,later]);expect(updated[0].sector).toBe(updated[1].sector);
      // New distances apply to future physical edits, without replacing the
      // stable Boulder identities or changing retained earlier receipts.
      expect(await service.apply(actor,request)).toEqual(applied);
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
