import {describe,expect,it} from 'vitest';
import {compareOrthophotoQuality,type OrthophotoQuality} from '../src/national-geography.js';

const source=(sourceId:string,resolutionMetres:number|null,acquiredAt:string|null,local=false):OrthophotoQuality=>({sourceId,resolutionMetres,acquiredAt,local});
describe('global orthophoto quality ordering',()=>{
  it('prefers old sharp imagery over new coarse imagery, regardless of residency',()=>{
    const values=[source('local-new',.25,'2025-01-01',true),source('external-sharp',.1,'2015-01-01'),source('local-old',.25,'2018-01-01',true)];
    expect(values.sort(compareOrthophotoQuality).map(s=>s.sourceId)).toEqual(['external-sharp','local-new','local-old']);
  });
  it('prefers freshness at equal resolution, then equivalent local delivery',()=>{
    const values=[source('old-local',.25,'2018-01-01',true),source('a-external',.25,'2025-01-01'),source('z-local',.25,'2025-01-01',true)];
    expect(values.sort(compareOrthophotoQuality).map(s=>s.sourceId)).toEqual(['z-local','a-external','old-local']);
  });
  it('ranks unknown quality last with stable ties, never a NaN comparator',()=>{
    const values=[source('z',null,null),source('a',null,null),source('known',.5,null),source('dated',.5,'2015-01-01')];
    expect(values.sort(compareOrthophotoQuality).map(s=>s.sourceId)).toEqual(['dated','known','a','z']);
    expect(compareOrthophotoQuality(values[3]!,values[3]!)).toBe(0);
  });
});
