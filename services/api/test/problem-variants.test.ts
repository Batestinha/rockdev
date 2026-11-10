import {describe,expect,it,vi} from 'vitest';
import {withProblemVariants} from '../src/rockdev/problem-variants.js';

describe('topo problems carry the main problem their owner record names',()=>{
  it('reads variantOfId from the climbing cache replica for every drawing problem, in one query',async()=>{
    const query=vi.fn(async()=>({rows:[{id:'stand',variant_of:'main'}]}));
    const media={boulders:[{photos:[{drawing:{problems:[{id:'main'},{id:'stand'}]}},{drawing:null}]}]};
    const result=await withProblemVariants({query} as never,media);
    expect(result.boulders[0]!.photos[0]!.drawing!.problems).toEqual([{id:'main'},{id:'stand',variantOfId:'main'}]);
    expect(query).toHaveBeenCalledTimes(1);
    expect((query.mock.calls[0] as unknown as [string,unknown[]])[1]).toEqual([['main','stand']]);
  });
  it('asks nothing when no topo has problems',async()=>{
    const query=vi.fn();
    expect(await withProblemVariants({query} as never,{boulders:[]})).toEqual({boulders:[]});
    expect(query).not.toHaveBeenCalled();
  });
});
