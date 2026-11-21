import {afterEach,describe,expect,it,vi} from 'vitest';
import {DiscoveryService,DISCOVERY_STATUS_FRESH_MS,STATUS_MAX_AGE_MS} from '../src/rockdev/discovery-service.js';

type Probe=DiscoveryService&{readStatus:()=>Promise<unknown>;statusToken:()=>Promise<string|undefined>};
// Without a token the status behaves as before 11-21 (an unreadable token reads every minute).
const service=(read:()=>Promise<unknown>,token:()=>Promise<string|undefined>=async()=>undefined)=>{const value=Object.create(DiscoveryService.prototype) as Probe;
  Object.assign(value,{statusGeneration:0});value.readStatus=read;value.statusToken=token;return value;};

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
  it("one read serves concurrent readers; a person's change marks it stale, even mid-read",async()=>{
    vi.useFakeTimers({now:0,toFake:['Date']});let calls=0;const pending:(()=>void)[]=[];
    const release=()=>{for(const done of pending.splice(0))done();};
    const detector=service(()=>new Promise(resolve=>{const n=++calls;pending.push(()=>resolve({read:n}));}));
    // The token is taken before the read, so the read starts a moment after status() is called.
    const started=(n:number)=>vi.waitFor(()=>expect(calls).toBe(n));
    const readers=Promise.all([detector.status(),detector.status(),detector.status()]);
    await started(1);release();expect(await readers).toEqual([{read:1},{read:1},{read:1}]);expect(calls).toBe(1);
    detector.markStatusStale();
    const before=detector.status();await started(2);detector.markStatusStale();
    const after=detector.status();await started(3);release();
    expect(await after).toEqual({read:3});
    await expect(before).resolves.toEqual({read:2});
    // The read begun before the change was not kept: the next reader gets the post-change status.
    expect(await detector.status()).toEqual({read:3});
  });
  it('past the minute, keeps the status while nothing it reads changed, and reads on a change and at the max age',async()=>{
    vi.useFakeTimers({now:0,toFake:['Date']});let calls=0,version=0;
    const detector=service(async()=>({read:++calls}),async()=>`${version}:rev`);
    expect(await detector.status()).toEqual({read:1});
    vi.setSystemTime(DISCOVERY_STATUS_FRESH_MS+1);
    expect(await detector.status()).toEqual({read:1});expect(calls).toBe(1);
    // Confirmed current as of now: the next minute is shared without asking again.
    expect(detector.statusObservedAt()).toBe(new Date(DISCOVERY_STATUS_FRESH_MS+1).toISOString());
    version++;vi.setSystemTime(2*DISCOVERY_STATUS_FRESH_MS+2);
    expect(await detector.status()).toEqual({read:2});
    for(let at=2*DISCOVERY_STATUS_FRESH_MS+2;at<2*DISCOVERY_STATUS_FRESH_MS+2+STATUS_MAX_AGE_MS;at+=DISCOVERY_STATUS_FRESH_MS+1){
      vi.setSystemTime(at);expect(await detector.status()).toEqual({read:2});}
    // Past the max age (and the minute since the last confirmation), the national read runs again.
    vi.setSystemTime(2*DISCOVERY_STATUS_FRESH_MS+2+STATUS_MAX_AGE_MS+DISCOVERY_STATUS_FRESH_MS);
    expect(await detector.status()).toEqual({read:3});
  });
  it('reads every minute as before when the token cannot be read, and after a change marks it stale',async()=>{
    vi.useFakeTimers({now:0,toFake:['Date']});let calls=0,readable=false;
    const detector=service(async()=>({read:++calls}),async()=>readable?'1:rev':undefined);
    expect(await detector.status()).toEqual({read:1});
    vi.setSystemTime(DISCOVERY_STATUS_FRESH_MS);expect(await detector.status()).toEqual({read:2});
    readable=true;vi.setSystemTime(2*DISCOVERY_STATUS_FRESH_MS);expect(await detector.status()).toEqual({read:3});
    vi.setSystemTime(3*DISCOVERY_STATUS_FRESH_MS);expect(await detector.status()).toEqual({read:3});
    detector.markStatusStale();expect(await detector.status()).toEqual({read:4});
  });
  it('a failed read is reported and not cached',async()=>{
    let fail=true;const detector=service(async()=>{if(fail)throw Error('database busy');return {read:1};});
    await expect(detector.status()).rejects.toThrow('database busy');
    fail=false;expect(await detector.status()).toEqual({read:1});
  });
});
