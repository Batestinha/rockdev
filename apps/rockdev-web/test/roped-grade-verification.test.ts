import {describe,it,expect} from 'vitest';
import type {ClimbingExplorerItem} from '@topomare/rockexplorer/climbing/explorer';
import {ropedGradeVerification} from '../src/roped-grade-verification.js';
describe('roped grade source marks for editor/photo views',()=>{
  const mark={field:'grade',reason:'DOUBTFUL',sourceIds:['real-source'],since:'2026-12-05T00:00:00Z',note:'Historical source differs'};
  it('preserves the exact reason on a browse/offline view without a full owner view',()=>{
    expect(ropedGradeVerification({details:{gradeValue:'6c',verification:{unverified:[mark]}}})).toEqual(mark);
    const corrected={record:{grade:{system:'French',value:'6b'}}} as unknown as ClimbingExplorerItem['view'];
    expect(ropedGradeVerification({view:corrected,details:{gradeValue:'6b',verification:{unverified:[mark]}}})).toBeUndefined();
  });
  it('does not invent a mark from a grade, an unrelated name mark or malformed data',()=>{
    expect(ropedGradeVerification({details:{gradeValue:'6c'}})).toBeUndefined();
    expect(ropedGradeVerification({details:{gradeValue:'6c',verification:{unverified:[{...mark,field:'name'}]}}})).toBeUndefined();
    expect(ropedGradeVerification({details:{gradeValue:'6c',verification:{unverified:[{...mark,reason:'BAD'}]}}})).toBeUndefined();
  });
});
