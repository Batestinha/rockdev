import {describe,it,expect,vi} from 'vitest';
import type {DatabasePool} from '../src/database.js';
import {budgetMapRead,budgetOverlayRead,tryBudgetBackgroundMapRead} from '../src/rockdev/map-read-budget.js';

describe('map database capacity',()=>{
  it('admits background work only while foreground reads are idle, without queueing it',async()=>{
    const pool={} as DatabasePool,releases:(()=>void)[]=[],read=()=>new Promise<void>(resolve=>releases.push(resolve));
    const first=budgetMapRead(pool,read),second=budgetMapRead(pool,read),queued=budgetMapRead(pool,read),background=vi.fn(async()=>1);
    expect(await tryBudgetBackgroundMapRead(pool,background)).toEqual({admitted:false});
    releases.shift()!();await first;
    expect(await tryBudgetBackgroundMapRead(pool,background)).toEqual({admitted:false});
    releases.splice(0).forEach(release=>release());await Promise.all([second,queued]);
    expect(background).not.toHaveBeenCalled();
    expect(await tryBudgetBackgroundMapRead(pool,background)).toEqual({admitted:true,value:1});
  });
  it('bounds tile bursts without blocking object reads',async()=>{
    const pool={} as DatabasePool,releases:(()=>void)[]=[],started:string[]=[];
    const read=(name:string)=>()=>new Promise<void>(resolve=>{started.push(name);releases.push(resolve);});
    const tiles=[budgetOverlayRead(pool,read('tile 1')),budgetOverlayRead(pool,read('tile 2')),
      budgetOverlayRead(pool,read('tile 3'))];
    const object=budgetMapRead(pool,read('objects'));
    expect(started).toEqual(['tile 1','tile 2','objects']);
    releases.shift()!();await tiles[0];await Promise.resolve();
    expect(started).toEqual(['tile 1','tile 2','objects','tile 3']);
    releases.splice(0).forEach(release=>release());await Promise.all([...tiles,object]);
  });
  it('shares two slots across map reads and discards abandoned camera requests before they query',async()=>{
    const pool={} as DatabasePool,releases:(()=>void)[]=[],started:string[]=[];
    const read=(name:string)=>()=>new Promise<string>(resolve=>{started.push(name);releases.push(()=>resolve(name));});
    const first=budgetMapRead(pool,read('candidates')),second=budgetMapRead(pool,read('coverage'));
    const controller=new AbortController(),abandoned=budgetMapRead(pool,read('old camera'),controller.signal);
    const cancelled=expect(abandoned).rejects.toMatchObject({name:'AbortError'});
    const latest=budgetMapRead(pool,read('new camera'));
    expect(started).toEqual(['candidates','coverage']);controller.abort();await cancelled;
    releases.shift()!();await first;await Promise.resolve();
    expect(started).toEqual(['candidates','coverage','new camera']);
    releases.splice(0).forEach(release=>release());await Promise.all([second,latest]);
    await expect(budgetMapRead(pool,async()=>'healthy')).resolves.toBe('healthy');
  });
});
