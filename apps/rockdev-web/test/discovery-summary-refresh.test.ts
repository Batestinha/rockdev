import {afterEach,describe,expect,it,vi} from 'vitest';
import {discoverySummaryRetry,discoverySummaryTimer} from '../src/discovery-summary-refresh.js';
afterEach(()=>vi.useRealTimers());
describe('discovery summary retries',()=>{
  it('backs off unchanged progress and resets when the revision changes',()=>{
    let state=discoverySummaryRetry(undefined,'a');const delays=[state.delay];
    for(let i=0;i<6;i++){state=discoverySummaryRetry(state,'a');delays.push(state.delay);}
    expect(delays).toEqual([30000,60000,120000,240000,480000,600000,600000]);
    expect(discoverySummaryRetry(state,'b').delay).toBe(30000);
  });
  it('suspends hidden tabs, resumes once, and stops after exact counts or disposal',()=>{
    vi.useFakeTimers();const visibility=Object.assign(new EventTarget(),{hidden:false}),load=vi.fn();
    const timer=discoverySummaryTimer(load,visibility);timer.schedule(30000);
    visibility.hidden=true;visibility.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(600000);expect(load).not.toHaveBeenCalled();
    visibility.hidden=false;visibility.dispatchEvent(new Event('visibilitychange'));expect(load).toHaveBeenCalledTimes(1);
    timer.complete();visibility.dispatchEvent(new Event('visibilitychange'));timer.schedule(1);vi.advanceTimersByTime(1);
    expect(load).toHaveBeenCalledTimes(1);timer.destroy();visibility.dispatchEvent(new Event('visibilitychange'));
    expect(load).toHaveBeenCalledTimes(1);
  });
});
