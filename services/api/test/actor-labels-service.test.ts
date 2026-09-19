import {describe,expect,it,vi} from 'vitest';
import {RockdevActorLabelsService} from '../src/rockdev/actor-labels-service.js';

const used='30000000-0000-4000-8000-000000000091';
const other='30000000-0000-4000-8000-000000000092';
describe('RockDev actor labels',()=>{
  it('asks Platform only for actors referenced by visible places',async()=>{
    const db={query:vi.fn(async()=>({rows:[{id:used}]}))};
    const platform={lookup:vi.fn(async()=>[{id:used,displayName:'Ana'}])};
    const service=new RockdevActorLabelsService(db as never,platform as never);
    expect(await service.lookup([used,other])).toEqual([{id:used,displayName:'Ana'}]);
    expect(platform.lookup).toHaveBeenCalledWith([used]);
    expect(db.query.mock.calls[0]?.[0]).toContain('development_place_containers');
  });
});
