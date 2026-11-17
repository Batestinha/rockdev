import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {ownerFixture} from './climbing-owner-fixture.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import {CollaborationService} from '../src/rockdev/collaboration-service.js';
import type {AccessService} from '../src/access-service.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
async function setup(c:Parameters<Parameters<typeof discoveryDatabaseFixture>[1]>[0],pool:Parameters<Parameters<typeof discoveryDatabaseFixture>[1]>[1]){
  const actor=randomUUID();
  await c.query(`SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-owner-editor',$2::uuid)
    WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)`,['a'.repeat(64),actor]);
  const access={currentActor:()=>({topomareUserId:actor}),check:async()=>({allowed:true})} as unknown as AccessService;
  // This retained local record has no photo. Development comes from the owner
  // fixture below; current local creation cannot assign it manually.
  const place=(await new RockdevPlaceService(pool,access).createBoulder(actor,{mutationId:randomUUID(),name:'Retained draft',
    parentPlaceId:null,expectedParentAggregateRevision:null,featureKind:'BOULDER',
    location:{type:'Point',coordinates:[-8.5,40]},positionSource:'MANUAL'},undefined,'BUSTED')).place;
  const target={recordKind:'PLACE' as const,recordId:place.placeId,fieldKey:'NAME'};
  const region=ownerFixture(randomUUID(),'Fixture region',{kind:'REGION',parentId:null}).record;
  const area=ownerFixture(randomUUID(),'Fixture area',{kind:'AREA',parentId:region.id}).record;
  const sector=ownerFixture(randomUUID(),'Fixture sector',{kind:'SECTOR',parentId:area.id}).record;
  const owner=ownerFixture(place.placeId,'Retained draft',{parentId:sector.id}),service=new CollaborationService(pool,owner.client);
  for(const record of [region,area,sector,owner.record])await c.query(
    'INSERT INTO rockdev.climbing_cache(id,revision,available,aliases,record) VALUES($1,$2,true,$3,$4)',
    [record.id,record.revision,[record.id],JSON.stringify(record)]);
  await c.query('UPDATE rockdev.climbing_cache_state SET configured=true,ready=true,refreshed_at=clock_timestamp()');
  return {actor,target,owner,service};
}
describe.skipIf(!file)('existing editor commands with climbing ownership',()=>{
  it('keeps saved field revisions, commits through the owner and projects only its accepted value',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,target,owner,service}=await setup(c,pool);
      const legacy=new CollaborationService(pool);
      const draft=await legacy.read(target);
      const lease=await service.acquire(actor,target,{},'original-browser-credential');
      expect(lease.fieldRevision).toBe(draft.fieldRevision);
      // A source changed another field while the name draft stayed open.
      owner.sourceEdit({description:'New source description'});
      const saved=await service.mutate(actor,target,{mutationId:randomUUID(),leaseId:lease.leaseId,
        expectedFieldRevision:draft.fieldRevision,value:'Owner name'},'original-browser-credential');
      expect(owner.writes).toBe(1);expect(owner.record).toMatchObject({name:'Owner name',description:'New source description'});
      expect(saved).toMatchObject({value:'Owner name',fieldRevision:draft.fieldRevision+1});
      expect((await c.query('SELECT name FROM rockdev.boulders WHERE id=$1',[target.recordId])).rows[0].name).toBe('Retained draft');
      const projection=(await c.query('SELECT snapshot FROM rockdev.service_projection_ledger_v6 WHERE record_id=$1',[target.recordId])).rows[0].snapshot;
      expect(projection.record.name).toBe('Owner name');
      const intents=(await c.query('SELECT * FROM rockdev.climbing_field_intents WHERE actor_user_id=$1',[actor])).rows;
      expect(JSON.stringify(intents)).not.toContain('original-browser-credential');
      expect(owner.credentials.every(value=>value==='original-browser-credential')).toBe(true);
    });
  });
  it('recovers a lost owner reply after lease expiry, once, and rechecks access on replay',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,target,owner,service}=await setup(c,pool);
      const lease=await service.acquire(actor,target,{},'browser-before-reconnect');
      const request={mutationId:randomUUID(),leaseId:lease.leaseId,expectedFieldRevision:lease.fieldRevision,value:'Saved by owner'};
      owner.loseNextReply();
      await expect(service.mutate(actor,target,request,'browser-before-reconnect')).rejects.toMatchObject({status:503});
      expect(owner.record.name).toBe('Saved by owner');expect(owner.writes).toBe(1);
      expect((await c.query('SELECT name FROM rockdev.boulders WHERE id=$1',[target.recordId])).rows[0].name).toBe('Retained draft');
      expect((await c.query('SELECT 1 FROM rockdev.climbing_field_intents WHERE mutation_id=$1',[request.mutationId])).rowCount).toBe(1);
      await c.query(`UPDATE rockdev.collaboration_field_leases SET acquired_at=clock_timestamp()-interval '60 seconds',
        expires_at=clock_timestamp()-interval '1 second' WHERE record_id=$1`,[target.recordId]);
      const offline={...target,mutationId:request.mutationId,expectedFieldRevision:lease.fieldRevision,value:request.value};
      const saved=await service.mutateOffline(actor,offline,'browser-after-reconnect');
      expect(saved.value).toBe('Saved by owner');expect(owner.writes).toBe(1);
      expect(await service.mutateOffline(actor,offline,'browser-after-reconnect')).toMatchObject({replayed:true,fieldRevision:saved.fieldRevision});
      expect((await c.query("SELECT 1 FROM rockdev.collaboration_events WHERE mutation_id=$1 AND event_kind='COMMIT'",[request.mutationId])).rowCount).toBe(1);
      owner.revoke();
      await expect(service.mutateOffline(actor,offline,'browser-revoked')).rejects.toMatchObject({status:403});
      expect(owner.writes).toBe(1);
    });
  });
  it('rejects a saved draft changed by a source and reads the canonical value without a local fallback',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const {actor,target,owner,service}=await setup(c,pool);
      const draft=await new CollaborationService(pool).read(target);
      owner.sourceEdit({name:'Guidebook correction'});
      await expect(service.mutateOffline(actor,{...target,mutationId:randomUUID(),expectedFieldRevision:draft.fieldRevision,
        value:'My retained draft'},'browser')).rejects.toMatchObject({code:'field_stale',current:{value:'Guidebook correction'}});
      expect(owner.writes).toBe(0);
      expect(await service.read(target,'browser')).toMatchObject({value:'Guidebook correction',fieldRevision:draft.fieldRevision+1});
      owner.revoke();await expect(service.read(target,'browser')).rejects.toMatchObject({status:403});
    });
  });
});
