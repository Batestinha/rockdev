import {describe,expect,it} from 'vitest';
import {containerFootprintStyle,orderedContainerFootprints,mapHitHighlightColor} from '../src/container-footprint-style.js';
describe('container boundaries independent of lifecycle and provider',()=>{
  it.each([['REGION','#A78BFA'],['AREA','#22D3EE'],['SECTOR','#FACC15']])('keeps %s level colour on context, active and hover/focus', (kind,color)=>{
    expect(containerFootprintStyle(kind!,false)).toMatchObject({color,opacity:.035,width:1.5,casing:'#172B36',casingWidth:1});
    expect(containerFootprintStyle(kind!,true)).toMatchObject({color,opacity:.12,width:3});
    expect(mapHitHighlightColor({kind:'PLACE',objectType:kind!})).toBe(color);
  });
  it('draws broad context first, active above peers, without mutating hit order',()=>{
    const items=[{place:{kind:'SECTOR'},active:true},{place:{kind:'REGION'},active:true},{place:{kind:'AREA'},active:false},
      {place:{kind:'REGION'},active:false},{place:{kind:'SECTOR'},active:false}];
    expect(orderedContainerFootprints(items)).toEqual([items[3],items[1],items[2],items[4],items[0]]);
    expect(items[0]?.place.kind).toBe('SECTOR');
  });
  it('does not recolour scan cells, candidates or the legacy search-area boundary',()=>{
    expect(mapHitHighlightColor({kind:'SCAN_CELL',objectType:'AREA'})).toBe('#FACC15');
    expect(mapHitHighlightColor({kind:'CANDIDATE',objectType:'REGION'})).toBe('#FACC15');
    expect(containerFootprintStyle('SEARCH_AREA',false).color).toBe('#FACC15');
  });
});
