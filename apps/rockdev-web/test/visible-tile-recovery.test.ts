import {afterEach,describe,expect,it,vi} from 'vitest';
import {VisibleTileRecovery} from '../src/visible-tile-recovery.js';
afterEach(()=>vi.useRealTimers());
describe('bounded visible tile recovery',()=>{
  it('retries the exact failed XYZ and backs off to a maximum five-minute interval',async()=>{
    vi.useFakeTimers();const retry=vi.fn(async()=>false),recovered=vi.fn(),queue=new VisibleTileRecovery(()=>true,retry,recovered),tile={x:17,y:23,z:8};
    queue.mark(tile);await vi.advanceTimersByTimeAsync(60000);expect(retry).toHaveBeenCalledWith(tile);
    await vi.advanceTimersByTimeAsync(120000);expect(retry).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(240000);expect(retry).toHaveBeenCalledTimes(3);
    retry.mockResolvedValue(true);await vi.advanceTimersByTimeAsync(300000);expect(recovered).toHaveBeenCalledOnce();expect(queue.snapshot()).toEqual([]);
    queue.destroy();expect(vi.getTimerCount()).toBe(0);
  });
  it('cancels offscreen, replaced and disposed work without retrying an unrelated tile',async()=>{
    vi.useFakeTimers();let visible=true;const retry=vi.fn(async()=>true),queue=new VisibleTileRecovery(()=>visible,retry,()=>{});
    queue.mark({x:1,y:1,z:3});visible=false;queue.refresh();await vi.advanceTimersByTimeAsync(300000);expect(retry).not.toHaveBeenCalled();
    visible=true;queue.mark({x:2,y:1,z:3});queue.destroy();await vi.advanceTimersByTimeAsync(300000);expect(retry).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);
  });
  it('caps waiting records and does not duplicate scheduled requests',()=>{
    vi.useFakeTimers();const queue=new VisibleTileRecovery(()=>true,async()=>true,()=>{});
    for(let x=0;x<100;x++){queue.mark({x,y:1,z:8});queue.mark({x,y:1,z:8});}
    expect(queue.snapshot()).toHaveLength(64);expect(vi.getTimerCount()).toBe(64);queue.destroy();expect(vi.getTimerCount()).toBe(0);
  });
});
