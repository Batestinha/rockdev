import {EventEmitter} from 'node:events';
import type {Pool} from 'pg';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {DrawpileWorkerWake} from '../src/rockdev/drawpile-worker-wake.js';

function fixture(){
  const client=Object.assign(new EventEmitter(),{query:vi.fn().mockResolvedValue({rows:[]}),release:vi.fn()});
  const pool={connect:vi.fn().mockResolvedValue(client)},errors=vi.fn();
  return {client,pool,errors,wake:new DrawpileWorkerWake(pool as unknown as Pool,5000,errors)};
}
afterEach(()=>vi.useRealTimers());
describe('committed Drawpile work wakeups',()=>{
  it('retains notifications received during a claim or before the idle wait',async()=>{
    vi.useFakeTimers();const {client,wake}=fixture();await wake.listen();wake.beginCycle();
    client.emit('notification',{channel:'another_service'});expect(vi.getTimerCount()).toBe(0);
    client.emit('notification',{channel:'rockdev_drawpile_work'});await wake.wait();expect(vi.getTimerCount()).toBe(0);
    wake.beginCycle();const waiting=wake.wait();await Promise.resolve();expect(vi.getTimerCount()).toBe(1);
    client.emit('notification',{channel:'rockdev_drawpile_work'});await waiting;expect(vi.getTimerCount()).toBe(0);
    wake.close();expect(client.release).toHaveBeenCalledWith(true);expect(client.listenerCount('notification')).toBe(0);
  });
  it('polls and reconnects after listener loss without losing durable work or leaking clients',async()=>{
    vi.useFakeTimers();const {client,pool,errors,wake}=fixture();await wake.listen();
    client.emit('error',new Error('Synthetic listener disconnect'));expect(errors).toHaveBeenCalledTimes(1);
    wake.beginCycle();const waiting=wake.wait();await Promise.resolve();await vi.advanceTimersByTimeAsync(5000);await waiting;
    await wake.listen();expect(pool.connect).toHaveBeenCalledTimes(2);wake.close();
    expect(client.release).toHaveBeenCalledTimes(2);expect(vi.getTimerCount()).toBe(0);
  });
  it('unblocks idle shutdown and destroys a connection that finishes opening after disposal',async()=>{
    vi.useFakeTimers();const {client,pool,wake}=fixture();let opened:((value:typeof client)=>void)|undefined;
    pool.connect.mockImplementation(()=>new Promise(resolve=>{opened=resolve;}));const waiting=wake.wait();wake.close();
    opened?.(client);await waiting;expect(client.release).toHaveBeenCalledOnce();expect(vi.getTimerCount()).toBe(0);
  });
});
