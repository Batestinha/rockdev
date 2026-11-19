import {describe,it,expect} from 'vitest';
import {ClimbingCache,DELIVERY_LOG_INTERVAL_MS} from '../src/rockdev/climbing-cache.js';

describe('owner deliveries after a replica page',()=>{
  it('never throw out of the pass, and log a repeating failure at most once per interval',async()=>{
    const logged:number[]=[];
    const cache=new ClimbingCache({} as never,{} as never,(_error,failures)=>{logged.push(failures);});
    const deliver=(cache as unknown as {deliver:(work:()=>Promise<void>,now?:number)=>Promise<void>}).deliver.bind(cache);
    const reject=async()=>{throw Object.assign(Error('authorization_required'),{status:401});};
    await expect(deliver(reject,0)).resolves.toBeUndefined();expect(logged).toEqual([1]);
    await deliver(reject,1000);expect(logged).toEqual([1]);
    await deliver(reject,DELIVERY_LOG_INTERVAL_MS);expect(logged).toEqual([1,3]);
    let ran=false;await deliver(async()=>{ran=true;},DELIVERY_LOG_INTERVAL_MS+1);expect(ran).toBe(true);expect(logged).toEqual([1,3]);
  });
});
