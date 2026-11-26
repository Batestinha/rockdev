import {describe,expect,it,vi} from 'vitest';
import {RockdevOfflineFieldService} from '../src/rockdev/offline-field-service.js';

type Shared=<T>(key:string,build:()=>Promise<T>)=>Promise<T>;
const service=()=>{const offline=new RockdevOfflineFieldService({} as never,{} as never);
  return (offline as unknown as {sharedManifestBuild:Shared}).sharedManifestBuild.bind(offline) as Shared;};
const deferred=<T>()=>{let resolve!:(value:T)=>void,reject!:(error:unknown)=>void;
  const promise=new Promise<T>((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));

describe('national manifest builds (11-20: CPU-bound on the event loop)',()=>{
  it('shares the running build between requests for the same account and selection',async()=>{
    const shared=service(),gate=deferred<string>();let builds=0;
    const build=async()=>{builds++;return gate.promise;};
    const a=shared('v16:user:',build),b=shared('v16:user:',build);
    await tick();gate.resolve('manifest');
    expect(await a).toBe('manifest');expect(await b).toBe('manifest');expect(builds).toBe(1);
    // Once settled, a later request builds again (no stale cache).
    expect(await shared('v16:user:',async()=>{builds++;return 'next';})).toBe('next');expect(builds).toBe(2);
  });
  it('runs builds one at a time across accounts',async()=>{
    const shared=service(),gate=deferred<string>(),order:string[]=[];
    const a=shared('v16:a:',async()=>{order.push('a start');const value=await gate.promise;order.push('a end');return value;});
    const b=shared('v16:b:',async()=>{order.push('b start');return 'b';});
    await tick();expect(order).toEqual(['a start']);
    gate.resolve('a');expect(await a).toBe('a');expect(await b).toBe('b');
    expect(order).toEqual(['a start','a end','b start']);
  });
  it('a failed build reaches every waiter and does not block the next one',async()=>{
    const shared=service(),gate=deferred<string>();
    const a=shared('v16:user:',async()=>gate.promise),b=shared('v16:user:',async()=>'unused');
    await tick();gate.reject(new Error('statement timeout'));
    await expect(a).rejects.toThrow('statement timeout');await expect(b).rejects.toThrow('statement timeout');
    expect(await shared('v16:user:',async()=>'recovered')).toBe('recovered');
  });
  it('expires queued downloads without starting another build or blocking retries', async () => {
    vi.useFakeTimers();
    try {
      const shared = service();
      const gate = deferred<string>();
      const waitingBuild = vi.fn(async () => 'fresh manifest');
      const active = shared('v16:reader-a:', () => gate.promise);
      const first = shared('v16:reader-b:', waitingBuild);
      const duplicate = shared('v16:reader-b:', waitingBuild);
      const second = shared('v16:reader-c:', waitingBuild);
      const expired = [first, duplicate, second].map(result =>
        expect(result).rejects.toMatchObject({code: 'workspace_busy'}));
      await vi.advanceTimersByTimeAsync(120_000);
      await Promise.all(expired);
      expect(waitingBuild).not.toHaveBeenCalled();

      const retry = shared('v16:reader-b:', waitingBuild);
      expect(waitingBuild).not.toHaveBeenCalled();
      gate.resolve('first manifest');
      await expect(active).resolves.toBe('first manifest');
      await expect(retry).resolves.toBe('fresh manifest');
      expect(waitingBuild).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
