import {afterEach,expect,it,vi} from 'vitest';
import {CesiumRuntimeState,watchVisibleDeadline} from '../src/cesium-runtime-state.js';
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
it('bounds admission, engine and root as part of one visible startup deadline',async()=>{
  vi.useFakeTimers();const failed=vi.fn(),state=new CesiumRuntimeState();state.watch(()=>true,failed);
  await vi.advanceTimersByTimeAsync(15000);state.enter('engine');
  await vi.advanceTimersByTimeAsync(15000);state.enter('root');
  await vi.advanceTimersByTimeAsync(15000);expect(failed).toHaveBeenCalledOnce();expect(state.phase).toBe('failed');
  expect(state.abort.signal.aborted).toBe(true);expect(state.snapshot().events.at(-2)?.failure).toBe('TIMEOUT');
  state.dispose();expect(vi.getTimerCount()).toBe(0);
});
it('pauses hidden time and preserves the remaining deadline on return',async()=>{
  vi.useFakeTimers();const doc=new EventTarget();vi.stubGlobal('document',doc);
  let active=true;const expired=vi.fn(),stop=watchVisibleDeadline(()=>active,expired);
  await vi.advanceTimersByTimeAsync(10000);active=false;doc.dispatchEvent(new globalThis.Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(120000);expect(expired).not.toHaveBeenCalled();
  active=true;doc.dispatchEvent(new globalThis.Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(35000);expect(expired).toHaveBeenCalledOnce();stop();
});
it('allows refinement failure diagnostics after readiness without rearming startup failure',async()=>{
  vi.useFakeTimers();const state=new CesiumRuntimeState(),expired=vi.fn();state.watch(()=>true,expired);
  state.enter('ready');state.finish();state.enter('degraded');state.fault({statusCode:503,message:'https://private.invalid/?key=secret'});
  await vi.advanceTimersByTimeAsync(60000);expect(expired).not.toHaveBeenCalled();
  for(let i=0;i<200;i++)state.fault(Error('secret'));
  expect(state.snapshot().events).toHaveLength(128);expect(JSON.stringify(state.snapshot())).not.toContain('secret');state.dispose();
});
