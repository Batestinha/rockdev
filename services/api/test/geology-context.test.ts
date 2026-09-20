import {describe,expect,it,vi} from 'vitest';
import {GeologyContextService,selectFinestGeology,type GeologyHit} from '../src/rockdev/geology-context-service.js';

const base={unitId:'CGP1M:1',name:'Granite',lithology:'granite',age:'Carboniferous',sourceId:'lneg-cgp1m',
  sourceSha256:'a'.repeat(64),scaleDenominator:1_000_000,boundary:false} satisfies GeologyHit;

describe('mapped geological context',()=>{
  it('selects the finest verified unit and marks coarser context as degraded',()=>{
    expect(selectFinestGeology([{...base},{...base,unitId:'CGP200k:2',scaleDenominator:200_000,sourceId:'lneg-cgp200k'}]))
      .toMatchObject({status:'MAPPED',degradedFallback:true,units:[{unitId:'CGP200k:2',scaleDenominator:200_000}]});
    expect(selectFinestGeology([{...base,unitId:'CGP50k:3',scaleDenominator:50_000}]).degradedFallback).toBe(false);
  });
  it('reports overlapping units at the finest scale and missing coverage honestly',()=>{
    expect(selectFinestGeology([{...base,scaleDenominator:50_000},{...base,unitId:'CGP50k:2',scaleDenominator:50_000}]))
      .toMatchObject({status:'AMBIGUOUS',units:[{unitId:'CGP1M:1'},{unitId:'CGP50k:2'}]});
    expect(selectFinestGeology([])).toMatchObject({status:'MISSING',units:[],degradedFallback:false});
  });
  it('returns mapped unit names and ages for each requested coordinate',async()=>{
    const db={query:vi.fn().mockResolvedValue({rows:[]}).mockResolvedValueOnce({rows:[{index:0,unit_id:'CGP1M:1',source_id:'lneg-cgp1m',
      source_sha256:'a'.repeat(64),scale_denominator:1_000_000,boundary:false,
      properties:{normalized:{unitName:'Granite',representativeLithology:'granite'},
        original:{'geUnit.representativeAge_label':'Carboniferous'}}}]})};
    const response=await new GeologyContextService(db as never).atPoints({coordinates:[[-9.1,38.4],[-9.2,38.5]]});
    expect(response.samples).toMatchObject([
      {status:'MAPPED',degradedFallback:true,units:[{name:'Granite',lithology:'granite',age:'Carboniferous'}]},
      {status:'MISSING',units:[]},
    ]);
  });
});
