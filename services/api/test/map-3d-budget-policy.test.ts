import {describe,it,expect} from 'vitest';
import {providerDay,releaseDailyBudget,consumeBudget,type DailyBank} from '../src/rockdev/map-3d-budget-policy.js';
const empty=():DailyBank=>({bank:0,lastReleaseDay:null,todayRelease:0,carriedBalance:0});
describe('provider calendar rolling credit bank',()=>{
  it('releases the accepted remainder-based rates, not hard-coded 32/160',()=>{
    expect(releaseDailyBudget(empty(),1000,'2026-10-01','2026-11-01').bank).toBe(32);
    expect(releaseDailyBudget(empty(),5000,'2026-10-01','2026-11-01').bank).toBe(161);
  });
  it.each([28,29,30,31])('never over-releases and spends the entire %i-day monthly allocation',days=>{
    const start='2026-01-01',end=new Date(Date.parse(start+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
    let state=empty(),remaining=1000,spent=0;
    for(let i=0;i<days;i++){
      const today=new Date(Date.parse(start+'T00:00:00Z')+i*86400000).toISOString().slice(0,10);
      state=releaseDailyBudget(state,remaining,today,end);
      const allowance=state.bank;
      for(let n=0;n<allowance;n++){state=consumeBudget(state,remaining,false);remaining--;spent++;}
      expect(state.bank).toBe(0);
    }
    expect(spent).toBe(1000);expect(remaining).toBe(0);
  });
  it('carries unused credits and catches up idle days without a daily reset',()=>{
    const first=releaseDailyBudget(empty(),1000,'2026-10-01','2026-11-01');
    const afterUse=consumeBudget(first,1000,false);
    const later=releaseDailyBudget(afterUse,999,'2026-10-04','2026-11-01');
    expect(later.bank).toBe(127);expect(later.todayRelease).toBe(32);expect(later.carriedBalance).toBe(95);
    expect(releaseDailyBudget(later,999,'2026-10-04','2026-11-01')).toEqual(later);
  });
  it('starts mid-month with no retrospective bank',()=>{
    expect(releaseDailyBudget(empty(),920,'2026-10-09','2026-11-01')).toMatchObject({bank:40,carriedBalance:0});
  });
  it('development reduces unreleased monthly credit before normal bank',()=>{
    const state=releaseDailyBudget(empty(),1000,'2026-10-01','2026-11-01');
    const dev=consumeBudget(state,1000,true);expect(dev.bank).toBe(32);
    expect(releaseDailyBudget(dev,900,'2026-10-02','2026-11-01')).toMatchObject({bank:60,todayRelease:28});
    expect(consumeBudget(state,20,true).bank).toBe(19);
    expect(()=>consumeBudget(empty(),0,true)).toThrow('budget_exhausted');
    expect(()=>consumeBudget(empty(),1000,false)).toThrow('budget_exhausted');
  });
  it('uses Pacific midnight and does not double-release at autumn DST repetition',()=>{
    expect(providerDay(new Date('2026-11-01T06:59:59Z'),'America/Los_Angeles')).toBe('2026-10-31');
    expect(providerDay(new Date('2026-11-01T07:00:00Z'),'America/Los_Angeles')).toBe('2026-11-01');
    const zone='America/Los_Angeles',first=providerDay(new Date('2026-11-01T08:30:00Z'),zone),
      repeat=providerDay(new Date('2026-11-01T09:30:00Z'),zone);
    expect(first).toBe(repeat);
    const bank=releaseDailyBudget(empty(),5000,first,'2026-12-01');
    expect(releaseDailyBudget(bank,5000,repeat,'2026-12-01')).toEqual(bank);
    expect(providerDay(new Date('2026-03-08T09:59:59Z'),zone)).toBe(providerDay(new Date('2026-03-08T10:00:00Z'),zone));
  });
  it('requires explicit new-period state and verification instead of carrying an old bank',()=>{
    expect(()=>releaseDailyBudget(empty(),1000,'2026-11-01','2026-11-01')).toThrow('invalid_budget_period');
  });
});
