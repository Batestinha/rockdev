import {afterEach,describe,expect,it,vi} from 'vitest';
import {Event as CesiumEvent} from 'cesium';
// @ts-expect-error Pinned Cesium runtime exports omit private type declarations.
import {JobScheduler,JobType} from 'cesium';
import {cesiumUploadBudget} from '../src/cesium-upload-budget.js';
import {attachCesiumMotionQuality} from '../src/cesium-motion-quality.js';

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
describe('native Cesium GPU upload scheduling',()=>{
  it('bounds motion work and restores the exact original per-viewer budgets',()=>{
    const scheduler=new JobScheduler(),other=new JobScheduler();
    const budget=cesiumUploadBudget({scene:{jobScheduler:scheduler}} as never);
    expect(scheduler.totalBudget).toBe(12);budget.setMoving(true);
    expect(scheduler.totalBudget).toBe(6);expect(scheduler._budgets.map((b:{total:number})=>b.total)).toEqual([2,2,2]);
    expect(other.totalBudget).toBe(50);budget.setMoving(false);
    expect(scheduler._budgets.map((b:{total:number})=>b.total)).toEqual([4,4,4]);
    budget.setMoving(true);budget.dispose();expect(scheduler.totalBudget).toBe(50);
    budget.setMoving(true);expect(scheduler.totalBudget).toBe(50);
  });
  it('keeps native queue backpressure and resumes deferred jobs on the next frame',()=>{
    let time=0;vi.spyOn(JobScheduler,'getTimestamp').mockImplementation(()=>time);
    const scheduler=new JobScheduler(),budget=cesiumUploadBudget({scene:{jobScheduler:scheduler}} as never);
    const work={execute:vi.fn(()=>{time+=2;})};budget.setMoving(true);
    expect(scheduler.execute(work,JobType.TEXTURE)).toBe(true);
    expect(scheduler.execute(work,JobType.PROGRAM)).toBe(true);
    expect(scheduler.execute(work,JobType.BUFFER)).toBe(true);
    expect(scheduler.execute(work,JobType.BUFFER)).toBe(false);expect(work.execute).toHaveBeenCalledTimes(3);
    scheduler.resetBudgets();expect(scheduler.execute(work,JobType.BUFFER)).toBe(true);budget.dispose();
  });
  it('does not mutate an unknown scheduler shape',()=>{
    const scheduler={_totalBudget:50,_budgets:[{total:50}]};
    const budget=cesiumUploadBudget({scene:{jobScheduler:scheduler}} as never);
    budget.setMoving(true);expect(scheduler._totalBudget).toBe(50);expect(budget.snapshot()).toBeUndefined();budget.dispose();
  });
  it('protects the first pointer frame without resizing a click depth buffer',()=>{
    vi.stubGlobal('window',new EventTarget());vi.stubGlobal('document',new EventTarget());
    const scheduler=new JobScheduler(),viewer={canvas:new EventTarget(),resolutionScale:1,isDestroyed:()=>false,
      scene:{jobScheduler:scheduler,postUpdate:new CesiumEvent(),postRender:new CesiumEvent(),requestRender:vi.fn()},
      camera:{moveStart:new CesiumEvent(),positionWC:{x:0,y:0,z:1},heading:0,pitch:-1,roll:0}};
    const remove=attachCesiumMotionQuality(viewer as never,{maximumScreenSpaceError:16} as never,false);
    viewer.canvas.dispatchEvent(new Event('pointerdown'));expect(scheduler.totalBudget).toBe(6);expect(viewer.resolutionScale).toBe(1);
    window.dispatchEvent(new Event('pointerup'));expect(scheduler.totalBudget).toBe(12);expect(viewer.resolutionScale).toBe(1);
    viewer.canvas.dispatchEvent(new Event('pointerdown'));window.dispatchEvent(new Event('blur'));expect(scheduler.totalBudget).toBe(12);
    remove();expect(scheduler.totalBudget).toBe(50);
  });
});
