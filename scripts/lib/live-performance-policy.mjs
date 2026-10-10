import assert from 'node:assert/strict';
import {assertNavigationBudget} from '../tests/browser-map-pan.mjs';
export const ACCEPTED_PERFORMANCE_POLICY='user-accepted-current-performance-2026-10-10';
export function livePerformancePolicy(environment=process.env){
  const value=environment.ROCKDEV_LIVE_PERFORMANCE_POLICY??'numeric-limits';
  assert(['numeric-limits',ACCEPTED_PERFORMANCE_POLICY].includes(value),'Unknown performance acceptance decision');return value;
}
/** Preserve every measured value and the original numeric verdict. The user's
 * decision changes only whether that verdict blocks functional acceptance. */
export function navigationPerformanceFinding(metrics,policy='numeric-limits'){
  assert(['numeric-limits',ACCEPTED_PERFORMANCE_POLICY].includes(policy));
  for(const key of ['medianFrameMs','p95FrameMs','longestFrameMs','p95InputToFrameMs','p95DispatchToFrameMs'])
    assert(Number.isFinite(metrics[key])&&metrics[key]>=0,'Missing numeric navigation evidence: '+key);
  let numericLimitsPassed=true;
  try{assertNavigationBudget(metrics);}catch(error){numericLimitsPassed=false;if(policy==='numeric-limits')throw error;}
  return {policy,numericLimitsPassed,disposition:policy===ACCEPTED_PERFORMANCE_POLICY?'USER_ACCEPTED_CURRENT_PERFORMANCE':'NUMERIC_LIMITS_REQUIRED'};
}
export function validatePerformanceFinding(metrics,policy='numeric-limits'){
  const finding=navigationPerformanceFinding(metrics,policy);
  if(policy===ACCEPTED_PERFORMANCE_POLICY)assert.deepEqual(metrics.performanceFinding,finding,'Accepted performance must retain an honest numeric verdict');
}
