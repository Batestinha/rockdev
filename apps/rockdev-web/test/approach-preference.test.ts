import {describe,expect,it} from 'vitest';
import {automaticApproachChoice,type ApproachEvaluation} from '../src/approach-preference.js';
const route=(key:string,evaluation:Partial<ApproachEvaluation>)=>({key,evaluation:{distanceMetres:1000,steep:false,exposure:'LOW' as const,...evaluation}});
describe('automatic preferred approach',()=>{
  it('needs a real choice',()=>expect(automaticApproachChoice([route('a',{})])).toBeUndefined());
  it('prefers the shorter route',()=>expect(automaticApproachChoice([route('long',{distanceMetres:1500}),route('short',{})])).toBe('short'));
  it('counts climb, so a short steep slog can lose to a longer flat walk',()=>
    expect(automaticApproachChoice([route('short',{distanceMetres:800,climbMetres:150}),route('flat',{distanceMetres:1500,climbMetres:20})])).toBe('flat'));
  it('ignores climb unless every route has it, so missing data never looks flat',()=>
    expect(automaticApproachChoice([route('unmeasured',{distanceMetres:1000}),route('measured',{distanceMetres:900,climbMetres:300})])).toBe('measured'));
  it('treats a descent as climb too, because it is climbed on the way back',()=>
    expect(automaticApproachChoice([route('down',{distanceMetres:300,climbMetres:80}),route('level',{distanceMetres:800,climbMetres:5})])).toBe('level'));
  it('penalises exposure and steep ground',()=>{
    expect(automaticApproachChoice([route('exposed',{distanceMetres:800,exposure:'HIGH'}),route('safe',{distanceMetres:1200})])).toBe('safe');
    expect(automaticApproachChoice([route('steep',{steep:true}),route('even',{distanceMetres:1100})])).toBe('even');
  });
  it('breaks ties the same way every time',()=>expect(automaticApproachChoice([route('b',{}),route('a',{})])).toBe('a'));
});
