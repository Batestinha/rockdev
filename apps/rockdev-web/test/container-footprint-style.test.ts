import {describe,expect,it} from 'vitest';
import {containerFootprintStyle,orderedContainerFootprints,mapHitHighlightColor} from '../src/container-footprint-style.js';
import {trailPresentation} from '../src/presentation-registry.js';
describe('container boundaries independent of lifecycle and provider',()=>{
  it('uses the configured palette for context, active outlines and hover without changing ordering or opacity',()=>{
    const colors={REGION:'#123456',AREA:'#654321',SECTOR:'#ABCDEF'};
    for(const kind of ['REGION','AREA','SECTOR'] as const)for(const active of [false,true]){
      expect(containerFootprintStyle(kind,active,colors)).toEqual({...containerFootprintStyle(kind,active),color:colors[kind]});
      expect(mapHitHighlightColor({kind:'PLACE',objectType:kind},colors)).toBe(colors[kind]);
    }
    expect(mapHitHighlightColor({kind:'SCAN_CELL',objectType:'SECTOR'},colors)).toBe('#FACC15');
  });
  it.each([['REGION','#A855F7'],['AREA','#22D3EE'],['SECTOR','#F4511E']])('keeps %s level colour on context, active and hover/focus', (kind,color)=>{
    expect(containerFootprintStyle(kind!,false)).toMatchObject({color,opacity:.035,width:1.5,casing:'#172B36',casingWidth:1});
    expect(containerFootprintStyle(kind!,true)).toMatchObject({color,opacity:.12,width:3});
    expect(mapHitHighlightColor({kind:'PLACE',objectType:kind!})).toBe(color);
  });
  it('does not reuse an OSM path or track colour for sector outlines',()=>{
    const sector=containerFootprintStyle('SECTOR',true);
    expect(Object.values(trailPresentation).map(style=>style.color.toUpperCase())).not.toContain(sector.color);
    expect(sector.casing).toBe('#172B36');
    expect(new Set(['REGION','AREA','SECTOR'].map(kind=>containerFootprintStyle(kind,true).color)).size).toBe(3);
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
