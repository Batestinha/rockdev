import {describe,expect,it} from 'vitest';
import {MapPreferencesService} from '../src/rockdev/map-preferences-service.js';
import type {DatabasePool} from '../src/database.js';
function database(){
  const events=new Map<string,string>(),values=new Map<string,Map<string,boolean>>();
  const query=async(sql:string,params:unknown[]=[])=>{
    const [actor,id,third,fourth]=params as [string,string,string|boolean,string];
    if(sql.startsWith('SELECT category'))return {rows:[...(values.get(actor)??new Map())].map(([category,enabled])=>({category,enabled}))};
    if(sql.startsWith('SELECT request_sha256'))return {rows:events.has(actor+id)?[{request_sha256:events.get(actor+id)}]:[]};
    if(sql.startsWith('INSERT INTO rockdev.map_preference_events'))events.set(actor+id,String(third));
    if(sql.startsWith('INSERT INTO rockdev.map_poi_preferences')){
      if(!events.has(actor+fourth))throw Error('Missing mutation event');
      if(!values.has(actor))values.set(actor,new Map());values.get(actor)!.set(id,Boolean(third));
    }
    return {rows:[]};
  };
  return {query,connect:async()=>({query,release:()=>{}})} as unknown as DatabasePool;
}
const actor='11111111-1111-4111-8111-111111111111';
describe('accepted category changes',()=>{
  it('merges independent device edits and makes an old retry return current state',async()=>{
    const service=new MapPreferencesService(database()),a={mutationId:crypto.randomUUID(),categories:{OUTDOORS:false}},
      b={mutationId:crypto.randomUUID(),categories:{FOOD:true}},c={mutationId:crypto.randomUUID(),categories:{OUTDOORS:true}};
    expect((await service.read(actor)).categories).toEqual(['OUTDOORS']);
    expect((await service.patch(actor,a)).categories).toEqual([]);
    expect((await service.patch(actor,b)).categories).toEqual(['FOOD']);
    expect((await service.patch(actor,c)).categories).toEqual(['OUTDOORS','FOOD']);
    expect((await service.patch(actor,a)).categories).toEqual(['OUTDOORS','FOOD']);
    expect((await service.read(crypto.randomUUID())).categories).toEqual(['OUTDOORS']);
    await expect(service.patch(actor,{...a,categories:{TRANSPORT:true}})).rejects.toThrow(/different settings/);
  });
  it('rejects unrestricted keys and empty patches',async()=>{
    const service=new MapPreferencesService(database());
    await expect(service.patch(actor,{mutationId:crypto.randomUUID(),categories:{}})).rejects.toThrow();
    await expect(service.patch(actor,{mutationId:crypto.randomUUID(),categories:{ADMIN:true}})).rejects.toThrow();
    await expect(service.patch(actor,{mutationId:crypto.randomUUID(),categories:{OUTDOORS:false},actorId:crypto.randomUUID()})).rejects.toThrow();
  });
});
