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

describe('undrawn variants of a drawn main problem',()=>{
  it('lists a variant without its own drawing after the topo that draws its main problem, and not one already drawn',async()=>{
    const query=vi.fn(async()=>({rows:[
      {id:'stand',variant_of:'main',name:'Karma da Serra (stand start)',grade:'7A+'},
      {id:'drawn-variant',variant_of:'main',name:'Karma (exit 2)',grade:'7B'}]}));
    const media={photos:[{drawing:{problems:[{id:'main'},{id:'drawn-variant'}]}}]};
    const result=await withProblemVariants({query} as never,media) as {photos:{drawing:{problems:{id:string;variantOfId?:string}[];undrawnVariants?:unknown[]}}[]};
    expect(result.photos[0]!.drawing.undrawnVariants).toEqual([{id:'stand',name:'Karma da Serra (stand start)',grade:'7A+',variantOfId:'main'}]);
    expect(result.photos[0]!.drawing.problems[1]).toEqual({id:'drawn-variant',variantOfId:'main'});
  });
});
