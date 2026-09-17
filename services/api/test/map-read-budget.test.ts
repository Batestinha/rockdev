import {describe,it,expect} from 'vitest';
import type {DatabasePool} from '../src/database.js';
import {budgetMapRead} from '../src/rockdev/map-read-budget.js';

describe('map database capacity',()=>{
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
