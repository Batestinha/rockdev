import {describe,it,expect} from 'vitest';
import {defaultPathTopology,networkSectionTraversal,resolvePathTraversal,splitPathSection,insertPathJunction,validatePathReplacement,pathDifficulty,pathSectionName,PathNetworkPageSchema,type PathNetworkSection} from '../src/path-network.js';
import {osmPathChanges} from '../src/osm-path-bundles.js';
import {verifyPathPromotion} from '../src/path-promotion.js';
import type {ApproachCoordinate} from '../src/approach-network.js';
import type {OsmElement} from '../src/osm-contributions.js';
const id='11111111-1111-4111-8111-111111111111',second='22222222-2222-4222-8222-222222222222',at='2026-10-17T00:00:00.000Z',origin='https://www.openstreetmap.org';
const coordinates:ApproachCoordinate[]=[[-9,38],[-8.999,38.001],[-8.998,38.002],[-8.997,38.003]];
function section(points=coordinates):PathNetworkSection{return {metadata:{schemaVersion:1,segmentId:id,revision:1,classification:'PHYSICAL_PATH',
 sources:[{sourceId:'own-gps',edition:'original',kind:'GPS',permission:'ALLOWED',recordedAt:at}],evidence:{method:'GPS',surveyedAt:'2026-10-17',notes:'',photoIds:[]},attributes:{highway:'path',sacScale:'hiking'},derivedFrom:[]},
 coordinates:points,topology:defaultPathTopology(id,points),actorUserId:id,createdAt:at,sha256:'a'.repeat(64)};}
function split(record:PathNetworkSection,vertex=2){const edit=splitPathSection(record,vertex,second);return edit.upserts.map(s=>({...s,sha256:'b'.repeat(64),actorUserId:id,createdAt:at}));}
function existing(){const s=section();s.topology.osm={origin,wayId:10,version:4,nodeIds:[1,2,3,4]};s.metadata.attributes={tags:{highway:'path',bridge:'yes',sac_scale:'hiking'}};
 const baseline:OsmElement[]=[...s.coordinates.map((p,i)=>({type:'node' as const,id:i+1,version:1,lon:p[0],lat:p[1]})),{type:'way',id:10,version:4,nodes:[1,2,3,4],tags:{highway:'path',bridge:'yes',sac_scale:'hiking'}}];return {s,baseline};}
describe('shared physical path topology',()=>{
 it('inserts a junction on the selected edge and keeps existing OSM node identities',()=>{
  const {s}=existing(),inserted=insertPathJunction(s,[-8.9995,38.0005],second);
  expect(inserted.changed).toBe(true);expect(inserted.vertex).toBe(1);expect(inserted.section.topology.osm!.nodeIds).toEqual([1,null,2,3,4]);
  expect(inserted.section.topology.nodeIds[1]).toBe(second);expect(s.coordinates).toHaveLength(4);
  const atEnd=insertPathJunction(s,coordinates[0]!,second);expect(atEnd.changed).toBe(false);expect(atEnd.section).toBe(s);
 });
 it('keeps exact node anchors through splits, reversal and grade changes',()=>{
  const s=section(),parts=split(s);parts[1]!.metadata.attributes.sacScale='alpine_hiking';validatePathReplacement(s,parts);
  const saved=networkSectionTraversal(s,3,1);if(saved.mode!=='FREE')throw Error();const resolved=resolvePathTraversal(saved,parts);
  expect(resolved.map(p=>p.coordinates)).toEqual([[coordinates[3],coordinates[2]],[coordinates[2],coordinates[1]]]);
  expect(pathDifficulty(resolved)).toEqual({difficulty:'T4',scale:'alpine_hiking',ungraded:0});
 });
 it('handles both directions around a closed path without dropping its final edge',()=>{
  const s=section([...coordinates,coordinates[0]!]),parts=split(s);
  for(const [from,to] of [[0,4],[4,0]]){const saved=networkSectionTraversal(s,from,to);if(saved.mode!=='FREE')throw Error();
   const result=resolvePathTraversal(saved,parts),joined=result.flatMap((p,i)=>i?p.coordinates.slice(1):p.coordinates);
   expect(joined).toEqual(from===0?s.coordinates:[...s.coordinates].reverse());}
 });
 it('keeps OSM node identities aligned for reversed partial traversal',()=>{
  const {s}=existing(),saved=networkSectionTraversal(s,3,1);if(saved.mode!=='FREE')throw Error();
  expect(saved.topology!.osm!.nodeIds).toEqual([4,3,2]);expect(saved.topology!.nodeIds).toHaveLength(3);
 });
 it('does not slide a legacy interpolated entry when a path changes',()=>{
  const s=section(),saved={mode:'FREE' as const,path:s.metadata,traversal:{fromFraction:.1,toFraction:1},coordinates:[[-8.9997,38.0003] as ApproachCoordinate,...coordinates.slice(1)]};
  expect(()=>resolvePathTraversal(saved,[s])).toThrow(/original entry/);
 });
 it('shows strolling separately and reports unknown section grades',()=>{
  const s=section();s.metadata.attributes.sacScale='strolling';const a=networkSectionTraversal(s);if(a.mode!=='FREE')throw Error();
  expect(pathDifficulty([a,{mode:'FREE',coordinates}])).toEqual({difficulty:'T1',scale:'strolling',ungraded:1});
 });
});
describe('OSM path change bundles',()=>{
 it('connects a new branch between existing OSM vertices with one shared new node',()=>{
  const {s,baseline}=existing(),inserted=insertPathJunction(s,[-8.9995,38.0005],'33333333-3333-4333-8333-333333333333').section;
  const branch=section([inserted.coordinates[1]!,[-9,38.001]]);branch.metadata.segmentId=second;branch.topology=defaultPathTopology(second,branch.coordinates);branch.topology.nodeIds[0]=inserted.topology.nodeIds[1]!;
  const plan=osmPathChanges([inserted,branch],baseline,origin),trunk=plan.bindings.find(b=>b.segmentId===id)!,side=plan.bindings.find(b=>b.segmentId===second)!;
  expect(plan.diffXml.match(/<node /g)).toHaveLength(2);expect(trunk.wayRef).toBe(10);
  expect(trunk.nodeRefs[1]).toBeLessThan(0);expect(side.nodeRefs[0]).toBe(trunk.nodeRefs[1]);
  expect(trunk.nodeRefs.filter(id=>id>0)).toEqual([1,2,3,4]);expect(plan.diffXml).toContain('k="bridge" v="yes"');
 });
 it('creates one shared junction node for two new paths',()=>{
  const a=section(coordinates.slice(0,2)),b=section(coordinates.slice(1));b.metadata.segmentId=second;b.topology=defaultPathTopology(second,b.coordinates);b.topology.nodeIds[0]=a.topology.nodeIds.at(-1)!;
  const plan=osmPathChanges([a,b],[],origin);expect(plan.diffXml.match(/<node /g)).toHaveLength(4);expect(plan.diffXml.match(/<way /g)).toHaveLength(2);
  expect(plan.bindings[0]!.nodeRefs.at(-1)).toBe(plan.bindings[1]!.nodeRefs[0]);
 });
 it('retains the original way and unrelated tags while splitting at a grade change',()=>{
  const {s,baseline}=existing(),parts=split(s);parts[1]!.metadata.attributes.sacScale='mountain_hiking';
  const plan=osmPathChanges(parts,baseline,origin);expect(plan.diffXml).toContain('<way id="10" version="4"');expect(plan.diffXml).toContain('k="bridge" v="yes"');
  expect(plan.diffXml.match(/<node /g)).toBeNull();expect(plan.bindings[0]!.nodeRefs).toEqual([1,2,3]);expect(plan.bindings[1]!.nodeRefs).toEqual([3,4]);
 });
 it('coalesces equal facts without accidentally extending a section binding',()=>{
  const {s,baseline}=existing(),parts=split(s);for(const p of parts)p.metadata.attributes.surface='rock';
  const plan=osmPathChanges(parts,baseline,origin);expect(plan.diffXml.match(/<way /g)).toHaveLength(1);expect(plan.bindings.map(b=>b.nodeRefs)).toEqual([[1,2,3],[3,4]]);
 });
 it('preserves ordered hiking relation membership and blocks unsupported relation rewrites',()=>{
  const {s,baseline}=existing(),parts=split(s);parts[1]!.metadata.attributes.sacScale='mountain_hiking';
  const relation:OsmElement={type:'relation',id:20,version:2,members:[{type:'way',ref:10,role:'backward'}],tags:{type:'route',route:'hiking',name:'Public route'}};
  const plan=osmPathChanges(parts,[...baseline,relation],origin);expect(plan.diffXml).toContain('<relation id="20" version="2"');
  expect(plan.diffXml.indexOf(`ref="${plan.bindings[1]!.wayRef}" role="backward"`)).toBeLessThan(plan.diffXml.indexOf('ref="10" role="backward"'));
  expect(()=>osmPathChanges(parts,[...baseline,{...relation,tags:{type:'restriction'}}],origin)).toThrow(/complex OSM relation/);
 });
 it('rejects stale versions, mismatched junctions and incomplete original ways',()=>{
  const {s,baseline}=existing();expect(()=>osmPathChanges([{...s,topology:{...s.topology,osm:{...s.topology.osm!,version:3}}}],baseline,origin)).toThrow(/OSM changed/);
  expect(()=>osmPathChanges([split(s)[0]!],baseline,origin)).toThrow(/omits the end/);
  const other=section();other.metadata.segmentId=second;other.coordinates=[[-9.001,38],...coordinates.slice(1)];expect(()=>osmPathChanges([s,other],baseline,origin)).toThrow(/shared node/);
 });
});
describe('promotion verification',()=>{
 it('requires identity, geometry, tag and current local revision matches',()=>{
  const {s}=existing(),snapshot={id:10,version:5,nodeIds:[1,2,3,4],coordinates,tags:{highway:'path',bridge:'yes',sac_scale:'hiking'}},input={published:s,publishedRevision:1,currentRevision:1,wayId:10,version:5,nodeIds:[1,2,3,4],snapshot};
  expect(verifyPathPromotion(input).state).toBe('VERIFIED');expect(verifyPathPromotion({...input,currentRevision:2}).state).toBe('LOCAL_CHANGES');
  expect(verifyPathPromotion({...input,snapshot:undefined}).state).toBe('MISSING');
  expect(verifyPathPromotion({...input,snapshot:{...snapshot,tags:{highway:'path'}}}).state).toBe('CHANGED');
  expect(verifyPathPromotion({...input,snapshot:{...snapshot,nodeIds:[1,2,8,4]}}).state).toBe('CHANGED');
 });
});

describe('section display names',()=>{
  const trail={kind:'TRAIL' as const,id:second,name:'Sintra trail 3'},approach={kind:'APPROACH' as const,id,name:'Sector A approach 1'};
  it('prefers the ground or OSM name, then a trail, then an approach',()=>{
    const named=section();named.metadata.attributes={...named.metadata.attributes,realName:'Caminho do Pico'};
    expect(pathSectionName(named.metadata,[trail])).toBe('Caminho do Pico');
    expect(pathSectionName(section().metadata,[approach,trail])).toBe('Sintra trail 3 +1');
    expect(pathSectionName(section().metadata,[approach])).toBe('Sector A approach 1');
    expect(pathSectionName(section().metadata,[{...trail,name:null}])).toBeUndefined();
    expect(pathSectionName(section().metadata)).toBeUndefined();
  });
  it('carries owners beside the sections without changing the stored section',()=>{
    const page=PathNetworkPageSchema.parse({sections:[section()],owners:{[id]:[trail]},nextCursor:null});
    expect(page.owners?.[id]).toEqual([trail]);
    expect(PathNetworkPageSchema.parse({sections:[section()],nextCursor:null}).owners).toBeUndefined();
    expect(()=>PathNetworkPageSchema.parse({sections:[{...section(),owners:[trail]}],nextCursor:null})).toThrow();
  });
});
describe('owners of a re-drawn section',()=>{
 const id='00000000-0000-4000-8000-0000000000a1',at='2026-11-02T00:00:00.000Z';
 const metadata=(revision:number)=>({schemaVersion:1 as const,segmentId:id,revision,classification:'UNVERIFIED' as const,sources:[],evidence:{method:'DESK' as const,notes:'',photoIds:[]},attributes:{},derivedFrom:[]});
 const before:[number,number][]=[[-8.9352,38.4895],[-8.9353,38.4894]],after:[number,number][]=[[-8.9352,38.4895],[-8.9355,38.4892],[-8.9356,38.4891]];
 const record=(coordinates:[number,number][],revision:number,seed:string)=>({metadata:metadata(revision),coordinates,sha256:'a'.repeat(64),actorUserId:id,createdAt:at,topology:defaultPathTopology(seed,coordinates)}) as unknown as Parameters<typeof resolvePathTraversal>[1][number];
 it('follows the new geometry when the whole section was in use',()=>{
  const saved={mode:'FREE' as const,coordinates:before,path:metadata(1),topology:defaultPathTopology('old-seed',before)} as Parameters<typeof resolvePathTraversal>[0];
  const [resolved,...rest]=resolvePathTraversal(saved,[record(after,2,'new-seed')]);
  expect(rest).toEqual([]);expect(resolved!.coordinates).toEqual(after);expect('traversal' in resolved!).toBe(false);
 });
 it('keeps refusing a partial traversal whose entry or exit no longer exists',()=>{
  const line:[number,number][]=[...before,[-8.9354,38.4893]];
  const saved=networkSectionTraversal(record(line,1,'old-seed'),0,1) as Parameters<typeof resolvePathTraversal>[0];
  expect(()=>resolvePathTraversal(saved,[record(after,2,'new-seed')])).toThrow(/entry or exit/);
 });
});
