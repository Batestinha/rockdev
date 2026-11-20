import {afterEach,describe,expect,it,vi} from 'vitest';
import {DiscoveryService,DISCOVERY_STATUS_FRESH_MS,DISCOVERY_STATUS_STALE_MS} from '../src/rockdev/discovery-service.js';

type Probe=DiscoveryService&{readStatus:()=>Promise<unknown>};
const service=(read:()=>Promise<unknown>)=>{const value=Object.create(DiscoveryService.prototype) as Probe;value.readStatus=read;return value;};
const settle=()=>new Promise(resolve=>setImmediate(resolve));

describe('detector status (11-20: a national read per Rockdev page load)',()=>{
  afterEach(()=>vi.useRealTimers());
  it('serves a fresh status, refreshes a stale one in the background, waits for an expired one',async()=>{
    vi.useFakeTimers({now:0,toFake:['Date']});let calls=0;
    const detector=service(async()=>({read:++calls}));
    expect(await detector.status()).toEqual({read:1});
    expect(await detector.status()).toEqual({read:1});expect(calls).toBe(1);
    vi.setSystemTime(DISCOVERY_STATUS_FRESH_MS+1);
    expect(await detector.status()).toEqual({read:1});await settle();expect(calls).toBe(2);
    expect(await detector.status()).toEqual({read:2});
    vi.setSystemTime(DISCOVERY_STATUS_FRESH_MS+1+DISCOVERY_STATUS_STALE_MS+1);
    expect(await detector.status()).toEqual({read:3});
  });
  it('shares one refresh between concurrent readers and keeps the last status when a refresh fails',async()=>{
    vi.useFakeTimers({now:0,toFake:['Date']});let calls=0,fail=false;
    const detector=service(async()=>{calls++;if(fail)throw Error('database busy');return {read:calls};});
    await Promise.all([detector.status(),detector.status(),detector.status()]);expect(calls).toBe(1);
    fail=true;vi.setSystemTime(DISCOVERY_STATUS_FRESH_MS+1);
    expect(await detector.status()).toEqual({read:1});await settle();
    expect(await detector.status()).toEqual({read:1});
    vi.setSystemTime(DISCOVERY_STATUS_FRESH_MS+DISCOVERY_STATUS_STALE_MS+2);
    await expect(detector.status()).rejects.toThrow('database busy');
  });
});
