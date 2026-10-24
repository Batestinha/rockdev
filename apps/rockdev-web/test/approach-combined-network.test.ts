import {describe,it,expect} from 'vitest';
import {matchApproachNetwork} from '../src/approach-combined-network.js';
import {authoringNetworkFixture} from './approach-network-fixture.js';
import {defaultPathTopology,resolvePathTraversal,approachMetres,type PathNetworkSection} from '@topomare/rockdev-contracts';
const id='50000000-0000-4000-8000-000000000001',time='2026-10-24T00:00:00Z';
function fixture(){const f=authoringNetworkFixture(),edge=f.shard.edges[0]!,a=edge.coordinates.at(-1)!,coordinates:[number,number][]=[a,[a[0]+.001,a[1]],[a[0]+.002,a[1]]];
 const path:PathNetworkSection={metadata:{schemaVersion:1,segmentId:id,revision:1,classification:'UNVERIFIED',sources:[{sourceId:'own-survey',edition:'original',kind:'SURVEY',permission:'ALLOWED',recordedAt:time}],evidence:{method:'ON_SITE',notes:'',photoIds:[]},attributes:{highway:'path',access:'yes'},derivedFrom:[]},coordinates,topology:defaultPathTopology(id,coordinates),sha256:'b'.repeat(64),actorUserId:id,createdAt:time};return {f,path};}
describe('combined OSM and RockDev approach matching',()=>{
 it('follows a mixed route and retains an interior shared-trail endpoint with a planned junction',()=>{const {f,path}=fixture(),start=f.shard.edges[0]!.coordinates[0]!,end:[number,number]=[path.coordinates[1]![0]+.0005,path.coordinates[1]![1]];
  const result=matchApproachNetwork([f.shard],f.selection.binding,[start,end],25,[path]);
  expect(result.sections.some(s=>s.mode==='FOLLOW')).toBe(true);
  const reused=result.sections.find(s=>s.mode==='FREE'&&s.path?.segmentId===id)!;expect(reused.mode==='FREE'&&reused.traversal).toBeTruthy();
  expect(result.pathEdits).toHaveLength(1);expect(result.pathEdits[0]!.expectedRevision).toBe(1);expect(result.pathEdits[0]!.metadata.revision).toBe(2);
  const next={...path,...result.pathEdits[0]!};if(reused.mode==='FREE')expect(resolvePathTraversal(reused,[next])[0]!.coordinates).toEqual(reused.coordinates);
  expect(approachMetres(result.section.coordinates.at(-1)!,end)).toBeLessThan(.01);expect(path.metadata.revision).toBe(1);expect(path.coordinates).toHaveLength(3);
 });
 it('works in reverse and does not duplicate an existing shared trail',()=>{const {f,path}=fixture();const result=matchApproachNetwork([f.shard],f.selection.binding,[path.coordinates.at(-1)!,f.shard.edges[0]!.coordinates[0]!],25,[path]);expect(result.pathEdits).toHaveLength(0);expect(result.sections.filter(s=>s.mode==='FREE'&&s.path?.classification!=='OFF_PATH').every(s=>s.mode==='FREE'&&s.path?.segmentId===id&&s.traversal)).toBe(true);});
 it('does not route through a diagrammatic parking connector',()=>{const {f,path}=fixture();path.metadata.classification='OFF_PATH';expect(()=>matchApproachNetwork([f.shard],f.selection.binding,[f.shard.edges[0]!.coordinates[0]!,path.coordinates.at(-1)!],25,[path])).toThrow();});
 it('does not invent a trail across a real missing gap',()=>{const {f,path}=fixture();expect(()=>matchApproachNetwork([f.shard],f.selection.binding,[f.shard.edges[0]!.coordinates[0]!,[-9,38]],25,[path])).toThrow(/within/);});
});
