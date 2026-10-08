import {afterEach,describe,expect,it,vi} from 'vitest';
// @ts-expect-error Pinned Cesium runtime exports omit private type declarations.
import {JobScheduler,JobType} from 'cesium';
import {cesiumUploadBudget} from '../src/cesium-upload-budget.js';

afterEach(()=>vi.restoreAllMocks());
describe('native Cesium GPU upload scheduling',()=>{
  it('bounds motion work and restores the exact original per-viewer budgets',()=>{
    const scheduler=new JobScheduler(),other=new JobScheduler();
    const budget=cesiumUploadBudget({scene:{jobScheduler:scheduler}} as never);
    expect(scheduler.totalBudget).toBe(50);budget.setMoving(true);
    expect(scheduler.totalBudget).toBe(6);expect(scheduler._budgets.map((b:{total:number})=>b.total)).toEqual([2,2,2]);
    expect(other.totalBudget).toBe(50);budget.setMoving(false);
    expect(scheduler._budgets.map((b:{total:number})=>b.total)).toEqual([10,10,30]);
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
});
