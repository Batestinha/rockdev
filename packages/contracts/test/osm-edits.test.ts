import {describe,expect,it} from 'vitest';
import {OsmEditRequestSchema,buildOsmEditDiff,osmObjectTitle,type OsmEditRequest} from '../src/osm-edits.js';
import type {OsmElement} from '../src/osm-contributions.js';

const at='2026-10-19T00:00:00.000Z',source=[{sourceId:'own-survey',edition:'original',kind:'SURVEY' as const,permission:'ALLOWED' as const,recordedAt:at}];
const request=(value:Partial<OsmEditRequest>&Pick<OsmEditRequest,'element'>):OsmEditRequest=>OsmEditRequestSchema.parse({mutationId:'11111111-1111-4111-8111-111111111111',
  kind:'MODIFY',tagChanges:{},sources:source,notes:'',...value});
const node=(id:number,lon:number,lat:number,tags?:Record<string,string>):OsmElement=>({type:'node',id,version:3,lon,lat,...(tags?{tags}:{})});
const way:OsmElement={type:'way',id:50,version:7,nodes:[1,2,3],tags:{highway:'path',sac_scale:'hiking'}};
const baseline:OsmElement[]=[node(1,-9,38),node(2,-9,38.001),node(3,-9,38.002),way];

describe('edits of existing OpenStreetMap objects',()=>{
  it('changes and removes tags while keeping everything else',()=>{
    const xml=buildOsmEditDiff(request({element:{type:'way',id:50,baselineVersion:7},tagChanges:{sac_scale:'mountain_hiking',surface:'rock',highway:null}}),baseline);
    expect(xml).toBe('<osmChange version="0.6" generator="RockDev"><modify><way id="50" version="7" changeset="0"><nd ref="1"/><nd ref="2"/><nd ref="3"/><tag k="sac_scale" v="mountain_hiking"/><tag k="surface" v="rock"/></way></modify></osmChange>');
  });
  it('moves a node, inserts a new one and drops an unused one from a way',()=>{
    const xml=buildOsmEditDiff(request({element:{type:'way',id:50,baselineVersion:7},geometry:{nodes:[{ref:1,coordinate:[-9.0001,38]},{coordinate:[-9.0002,38.0005]},{ref:3}]}}),baseline);
    expect(xml).toContain('<create><node id="-1" changeset="0" lat="38.0005" lon="-9.0002"></node></create>');
    expect(xml).toContain('<node id="1" version="3" changeset="0" lat="38" lon="-9.0001"></node>');
    expect(xml).toContain('<nd ref="1"/><nd ref="-1"/><nd ref="3"/>');
    expect(xml).toContain('<delete><node id="2" version="3"');
  });
  it('keeps a removed node that another way or a tag still needs',()=>{
    const shared=[...baseline,{type:'way',id:51,version:1,nodes:[2,9],tags:{highway:'track'}} as OsmElement];
    expect(buildOsmEditDiff(request({element:{type:'way',id:50,baselineVersion:7},geometry:{nodes:[{ref:1},{ref:3}]}}),shared)).not.toContain('<delete>');
  });
  it('moves a node and edits its tags',()=>{
    const xml=buildOsmEditDiff(request({element:{type:'node',id:4,baselineVersion:3},tagChanges:{name:'Parque do Pinhal'},geometry:{position:[-8.5,39]}}),[node(4,-8.4,39,{amenity:'parking'})]);
    expect(xml).toBe('<osmChange version="0.6" generator="RockDev"><modify><node id="4" version="3" changeset="0" lat="39" lon="-8.5"><tag k="amenity" v="parking"/><tag k="name" v="Parque do Pinhal"/></node></modify></osmChange>');
  });
  it('deletes a way with its orphaned untagged nodes, and refuses unsafe deletions',()=>{
    const xml=buildOsmEditDiff(request({kind:'DELETE',element:{type:'way',id:50,baselineVersion:7}}),[...baseline.slice(0,2),node(3,-9,38.002,{barrier:'gate'}),way]);
    expect(xml).toMatch(/^<osmChange version="0.6" generator="RockDev"><delete><way id="50"/);expect(xml).toContain('<node id="1"');expect(xml).not.toContain('<node id="3"');
    expect(()=>buildOsmEditDiff(request({kind:'DELETE',element:{type:'node',id:2,baselineVersion:3}}),baseline)).toThrow(/part of a way/);
    const route:OsmElement={type:'relation',id:9,version:1,members:[{type:'way',ref:50,role:''}],tags:{type:'route',route:'hiking'}};
    expect(()=>buildOsmEditDiff(request({kind:'DELETE',element:{type:'way',id:50,baselineVersion:7}}),[...baseline,route])).toThrow(/relation/);
  });
  it('refuses a stale baseline and empty or contradictory edits',()=>{
    expect(()=>buildOsmEditDiff(request({element:{type:'way',id:50,baselineVersion:6},tagChanges:{surface:'rock'}}),baseline)).toThrow(/changed on OpenStreetMap/);
    expect(()=>buildOsmEditDiff(request({element:{type:'way',id:50,baselineVersion:7},tagChanges:{highway:'path'}}),baseline)).toThrow(/already match/);
    expect(OsmEditRequestSchema.safeParse({mutationId:'11111111-1111-4111-8111-111111111111',kind:'DELETE',element:{type:'node',id:4,baselineVersion:3},tagChanges:{a:'b'},sources:source,notes:''}).success).toBe(false);
    expect(OsmEditRequestSchema.safeParse({mutationId:'11111111-1111-4111-8111-111111111111',kind:'MODIFY',element:{type:'way',id:4,baselineVersion:3},tagChanges:{},geometry:{position:[0,0]},sources:source,notes:''}).success).toBe(false);
  });
  it('names objects by name or main tag',()=>{
    expect(osmObjectTitle(way)).toBe('highway=path · way 50');expect(osmObjectTitle(node(4,0,0,{name:'Fonte'}))).toBe('Fonte · node 4');
  });
});
