import {expect,it,vi} from 'vitest';
import {settlementMaskForCell} from '../src/rockdev/settlement-mask.js';

it('binds only mapped footprints from the pinned snapshot intersecting a metric scan cell',async()=>{
  const query=vi.fn(async(sql:string,args:unknown[])=>{
    expect(sql).toContain("f.kind='SETTLEMENT'");
    expect(sql).toContain('f.snapshot_id=$7::text');
    expect(args).toEqual([0,0,512,512,3763,256,'osm-fixture']);
    return {rows:[{mask:null}]};
  });
  expect(await settlementMaskForCell({query} as never,[0,0,512,512],'EPSG:3763',256,'osm-fixture')).toBeUndefined();
});
