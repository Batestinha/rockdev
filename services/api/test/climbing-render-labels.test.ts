import {describe,it,expect} from 'vitest';
import {withPrintedLabels} from '../src/rockdev/climbing-render-sync.js';
import {numberingContext} from '../src/rockdev/drawing-revision-worker.js';

const [a,b,c,lineA,lineB]=['a','b','c','d','e'].map(x=>`00000000-0000-4000-8000-00000000000${x}`) as [string,string,string,string,string];
const plan=(labels?:Record<string,string>)=>({placeId:a,undrawn:[c],photos:[{photoId:a,drawingId:b,problemIds:[lineA,lineB],ownerProblemIds:[a,b],metadataRevisions:[1,1],offset:0}],
  ...(labels?{labels}:{})}) as never;

describe('printed labels in the render plan',()=>{
  // 9fcd9a0a (2026-11-18): a guide's printed labels are evidence only and no longer drawn; the entry point stays for
  // compatibility and returns the owner's plan unchanged. (These two tests still asserted the 11-08 behaviour.)
  it('returns the render plan unchanged: printed labels are evidence only',()=>{
    expect(withPrintedLabels(plan({[a]:'1',[b]:'2’',[c]:'3'}))).toEqual(plan({[a]:'1',[b]:'2’',[c]:'3'}));
    expect(withPrintedLabels(plan())).toEqual(plan());
  });
  it('signs a drawing\'s numbering with labels only when the photo has them',()=>{
    expect(numberingContext({boulder_id:a,revision:'4',number_offset:2,labels:null})).toEqual({boulderId:a,revision:4,offset:2});
    expect(numberingContext({boulder_id:a,revision:4,number_offset:2,labels:{[lineA]:'1'}})).toEqual({boulderId:a,revision:4,offset:2,labels:{[lineA]:'1'}});
  });
});
