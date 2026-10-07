import {describe,expect,it,vi} from 'vitest';
import {Google3DLoadService} from '../src/rockdev/google-3d-load-service.js';

describe('read-only Google 3D admission status',()=>{
  it.each([
    [149,4499,{allowed:true}],
    [150,4499,{allowed:false,period:'DAY',resetsAt:'2030-01-02T00:00:00.000Z'}],
    [150,4500,{allowed:false,period:'MONTH',resetsAt:'2030-02-01T00:00:00.000Z'}],
  ])('checks daily %s and monthly %s without reserving an allowance',async(daily,monthly,expected)=>{
    const query=vi.fn(async(_sql:string)=>({rows:[{daily,monthly,next_day:new Date('2030-01-02T00:00:00Z'),next_month:new Date('2030-02-01T00:00:00Z')}]}));
    expect(await new Google3DLoadService({query} as never).status()).toEqual(expected);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[0]).not.toMatch(/INSERT|UPDATE|DELETE|pg_advisory/u);
  });
  it('fails closed on database failure',async()=>{
    const query=vi.fn(async()=>{throw new Error('Database unavailable');});
    await expect(new Google3DLoadService({query} as never).status()).rejects.toThrow('Database unavailable');
  });
});
