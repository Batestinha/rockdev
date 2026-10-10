/** A provider's calendar date, not the browser's date or a 24-hour timer. */
export function providerDay(instant:Date,timeZone:string):string {
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'})
    .formatToParts(instant);
  const value=(type:string)=>parts.find(part=>part.type===type)!.value;
  return `${value('year')}-${value('month')}-${value('day')}`;
}
const ordinal=(day:string)=>Date.parse(day+'T00:00:00Z')/86400000;
const date=(day:number)=>new Date(day*86400000).toISOString().slice(0,10);
export type DailyBank={bank:number;lastReleaseDay:string|null;todayRelease:number;carriedBalance:number};

/** Catch up one local calendar boundary at a time. Missed days accumulate;
 * neither DST nor an idle service loses or manufactures credits. endDay is
 * exclusive. The caller never carries this state into another provider period. */
export function releaseDailyBudget(state:DailyBank,remaining:number,today:string,endDay:string):DailyBank {
  let bank=Math.min(state.bank,remaining),todayRelease=state.todayRelease;
  let carriedBalance=Math.min(state.carriedBalance,bank),lastReleaseDay=state.lastReleaseDay;
  const end=ordinal(endDay),now=ordinal(today);
  if(!Number.isInteger(end)||!Number.isInteger(now)||now>=end)throw new Error('invalid_budget_period');
  const first=lastReleaseDay===null?now:ordinal(lastReleaseDay)+1;
  if(first>now)return {bank,lastReleaseDay,todayRelease,carriedBalance};
  if(end-first>35||now-first>35)throw new Error('invalid_budget_period');
  for(let day=first;day<=now;day++){
    carriedBalance=bank;
    todayRelease=Math.floor((remaining-bank)/(end-day));
    bank+=todayRelease;lastReleaseDay=date(day);
  }
  return {bank,lastReleaseDay,todayRelease,carriedBalance};
}

export function consumeBudget(state:DailyBank,remaining:number,development:boolean):DailyBank {
  if(remaining<1||(!development&&state.bank<1))throw new Error('budget_exhausted');
  const bank=development?Math.min(state.bank,remaining-1):state.bank-1;
  return {...state,bank,carriedBalance:Math.min(state.carriedBalance,bank)};
}
