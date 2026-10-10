import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {DEFAULT_CONTAINER_BOUNDARY_COLORS} from '@topomare/rockdev-contracts';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {RockdevMapAppearanceService} from '../src/rockdev/map-appearance-service.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('shared container colors with real PostgreSQL',()=>{
  it('persists shared colors, retains audit history, retries idempotently and rejects lost updates',async()=>discoveryDatabaseFixture(file!,async(client,pool)=>{
    const service=new RockdevMapAppearanceService(pool),actor=randomUUID(),before=await service.read();
    expect(before.containerColors).toEqual(DEFAULT_CONTAINER_BOUNDARY_COLORS);
    const request={expectedRevision:before.revision,mutationId:randomUUID(),containerColors:{REGION:'#7e22ce',AREA:'#06b6d4',SECTOR:'#e65100'}};
    const saved=await service.update(actor,request);expect(saved.revision).toBe(before.revision+1);expect(saved.updatedBy).toBe(actor);
    expect(saved.containerColors).toEqual({REGION:'#7E22CE',AREA:'#06B6D4',SECTOR:'#E65100'});
    expect(await new RockdevMapAppearanceService(pool).read()).toEqual(saved);
    expect(await service.update(actor,request)).toEqual(saved);
    await expect(service.update(actor,{...request,containerColors:DEFAULT_CONTAINER_BOUNDARY_COLORS})).rejects.toMatchObject({code:'idempotency_conflict'});
    await expect(service.update(randomUUID(),{...request,mutationId:randomUUID()})).rejects.toMatchObject({code:'revision_conflict'});
    const reset=await service.update(actor,{expectedRevision:saved.revision,mutationId:randomUUID(),containerColors:DEFAULT_CONTAINER_BOUNDARY_COLORS});
    expect(reset.containerColors).toEqual(before.containerColors);expect(reset.revision).toBe(before.revision+2);
    expect(await service.update(actor,request)).toEqual(saved);expect(await service.read()).toEqual(reset);
    const history=await client.query('SELECT revision,actor_user_id,mutation_id,request_sha256 FROM rockdev.map_appearance_revisions ORDER BY revision');
    expect(history.rows).toHaveLength(3);expect(history.rows[1]).toMatchObject({actor_user_id:actor,mutation_id:request.mutationId,request_sha256:expect.stringMatching(/^[a-f0-9]{64}$/)});
  }));
  it('rejects malformed colors before any SQL mutation',async()=>discoveryDatabaseFixture(file!,async(client,pool)=>{
    const service=new RockdevMapAppearanceService(pool);
    await expect(service.update(randomUUID(),{expectedRevision:1,mutationId:randomUUID(),containerColors:{...DEFAULT_CONTAINER_BOUNDARY_COLORS,SECTOR:'transparent'}})).rejects.toThrow();
    expect((await client.query('SELECT count(*)::int count FROM rockdev.map_appearance_revisions')).rows[0].count).toBe(1);
  }));
  it.each(['UPDATE rockdev.map_appearance_revisions SET sector_color=\'#FFFFFF\'','DELETE FROM rockdev.map_appearance_revisions','TRUNCATE rockdev.map_appearance_revisions'])('protects the immutable audit trail: %s',async sql=>discoveryDatabaseFixture(file!,async(client)=>{
    await client.query('SAVEPOINT denied_mutation');
    await expect(client.query(sql)).rejects.toThrow(/immutable/);
    await client.query('ROLLBACK TO SAVEPOINT denied_mutation');
  }));
});
