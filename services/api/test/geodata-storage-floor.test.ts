import {describe,expect,it} from 'vitest';
import {geodataBytesRequired,geodataStorageSettings,GEODATA_BUDGET_BYTES_DEFAULT} from '../src/rockdev/geodata-storage-floor.js';

const GiB=1024**3,settings=geodataStorageSettings({});
const space=(freeFraction:number)=>({totalBytes:1600*GiB,availableBytes:Math.round(1600*GiB*freeFraction)});

describe('managed geodata storage floor',()=>{
  it('defaults to the 512 GiB budget and 28% free on the API map cache volume',()=>{
    expect(settings).toEqual({budgetBytes:GEODATA_BUDGET_BYTES_DEFAULT,minimumFreeFraction:.28,path:'/map-cache'});
    expect(geodataStorageSettings({ROCKDEV_GEODATA_BUDGET_BYTES:String(100*GiB),ROCKDEV_GEODATA_MINIMUM_FREE_FRACTION:'0.3',ROCKDEV_GEODATA_FREE_SPACE_PATH:'/x'}))
      .toEqual({budgetBytes:100*GiB,minimumFreeFraction:.3,path:'/x'});
  });
  it('never accepts a floor below the host storage contract',()=>{
    expect(()=>geodataStorageSettings({ROCKDEV_GEODATA_MINIMUM_FREE_FRACTION:'0.2'})).toThrow();
    expect(()=>geodataStorageSettings({ROCKDEV_GEODATA_BUDGET_BYTES:'-1'})).toThrow();
  });
  it('admits a file only when the volume keeps the floor after it and every pending reservation',()=>{
    const base={accountedBytes:51*GiB,incomingBytes:2*GiB,pendingBytes:0,settings};
    expect(geodataBytesRequired({...base,space:space(.40)})).toBe(0);
    // 2026-11-08: 24.99% free while 460 GiB under budget must not admit.
    const atContract=space(.2499);
    expect(geodataBytesRequired({...base,space:atContract})).toBe(Math.ceil(1600*GiB*.28)+2*GiB-atContract.availableBytes);
    const justAbove={totalBytes:1600*GiB,availableBytes:Math.ceil(1600*GiB*.28)+2*GiB};
    expect(geodataBytesRequired({...base,space:justAbove})).toBe(0);
    expect(geodataBytesRequired({...base,pendingBytes:GiB,space:justAbove})).toBe(GiB);
  });
  it('still enforces the budget, and refuses new files when the volume cannot be read',()=>{
    expect(geodataBytesRequired({accountedBytes:511*GiB,incomingBytes:2*GiB,pendingBytes:0,space:space(.5),settings})).toBe(GiB);
    expect(geodataBytesRequired({accountedBytes:0,incomingBytes:2*GiB,pendingBytes:0,space:null,settings})).toBe(2*GiB);
  });
  it('lets an already reserved file continue',()=>{
    expect(geodataBytesRequired({accountedBytes:51*GiB,incomingBytes:0,pendingBytes:9*GiB,space:null,settings})).toBe(0);
  });
});
