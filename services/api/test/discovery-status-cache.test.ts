import {afterEach,describe,expect,it,vi} from 'vitest';
import {DiscoveryService,DISCOVERY_STATUS_FRESH_MS} from '../src/rockdev/discovery-service.js';

type Probe=DiscoveryService&{readStatus:()=>Promise<unknown>};
const service=(read:()=>Promise<unknown>)=>{const value=Object.create(DiscoveryService.prototype) as Probe;
  Object.assign(value,{statusGeneration:0});value.readStatus=read;return value;};

describe('detector status (11-20: a national read per Rockdev page load)',()=>{
  afterEach(()=>vi.useRealTimers());
  it('shares a status for a minute, then waits for a fresh one: nothing older is shown as current',async()=>{
    vi.useFakeTimers({now:0,toFake:['Date']});let calls=0;
    const detector=service(async()=>({read:++calls}));
    expect(await detector.status()).toEqual({read:1});
    expect(detector.statusObservedAt()).toBe('1970-01-01T00:00:00.000Z');
    vi.setSystemTime(DISCOVERY_STATUS_FRESH_MS-1);
    expect(await detector.status()).toEqual({read:1});expect(calls).toBe(1);
    vi.setSystemTime(DISCOVERY_STATUS_FRESH_MS);
    expect(await detector.status()).toEqual({read:2});
  });
  it('one read serves concurrent readers; a person\\'s change marks it stale, even mid-read',async()=>{
    vi.useFakeTimers({now:0,toFake:['Date']});let calls=0;const pending:(()=>void)[]=[];
    const release=()=>{for(const done of pending.splice(0))done();};
    const detector=service(()=>new Promise(resolve=>{const n=++calls;pending.push(()=>resolve({read:n}));}));
    const readers=Promise.all([detector.status(),detector.status(),detector.status()]);
    release();expect(await readers).toEqual([{read:1},{read:1},{read:1}]);expect(calls).toBe(1);
    detector.markStatusStale();
    const before=detector.status();detector.markStatusStale();
    const after=detector.status();release();
    expect(await after).toEqual({read:3});
    await expect(before).resolves.toEqual({read:2});
    // The read begun before the change was not kept: the next reader gets the post-change status.
    expect(await detector.status()).toEqual({read:3});
  });
  it('a failed read is reported and not cached',async()=>{
    let fail=true;const detector=service(async()=>{if(fail)throw Error('database busy');return {read:1};});
    await expect(detector.status()).rejects.toThrow('database busy');
    fail=false;expect(await detector.status()).toEqual({read:1});
  });
});
