import {readFileSync} from 'node:fs';
import {describe,it,expect} from 'vitest';
import {ApproachNetworkShardSchema,ApproachSnapError,snapApproach,approachMetres,type ApproachCoordinate} from '@topomare/rockdev-contracts';
import {approachPointNumbers} from '../src/approach-point-numbers.js';
const fixture=JSON.parse(readFileSync(new URL('./fixtures/telpark-california.json',import.meta.url),'utf8'));
const shard=ApproachNetworkShardSchema.parse(fixture.shard),waypoints=fixture.waypoints as ApproachCoordinate[];
describe('Telpark to Praia da Califórnia, retained OSM network',()=>{
  for(const rough of [false,true])it(`follows the mapped walking route with ${rough?'approximate':'precise'} waypoints`,()=>{
    const anchors=waypoints.map((p,i):ApproachCoordinate=>i===0||!rough?p:[p[0]+.000035,p[1]+.000025]);
    const result=snapApproach([shard],anchors,25);
    expect(result.steps.length).toBeGreaterThan(25);expect(result.distanceMetres).toBeGreaterThan(500);expect(result.distanceMetres).toBeLessThan(600);
    expect(result.coordinates[0]).toEqual(anchors[0]);expect(result.coordinates.at(-1)).toEqual(anchors.at(-1));
    const numbering=approachPointNumbers({sections:[{mode:'FOLLOW',network:fixture.network,radiusMetres:25,anchors,...result}],anchors:[anchors.at(-1)!]});
    expect(numbering.count).toBe(anchors.length);expect(numbering.active).toEqual([anchors.length]);
  });
  it('does not pretend the unmapped final connection is a mapped path',()=>{
    const anchors:ApproachCoordinate[]=[fixture.parking,fixture.boundary];expect(()=>snapApproach([shard],anchors,25)).toThrow(/within 25 metres/);
    const result=snapApproach([shard],anchors,100),end=result.connectors.at(-1)!;
    expect(approachMetres(end.coordinates[0]!,end.coordinates[1]!)).toBeGreaterThan(59);expect(end.coordinates.at(-1)).toEqual(fixture.boundary);
  });
  it('identifies the actual failing waypoint and measured distance, rather than blaming the last click',()=>{
    try{snapApproach([shard],[...waypoints,fixture.boundary,waypoints.at(-1)!],25);throw Error('Expected a missing mapped connection');}
    catch(error){expect(error).toBeInstanceOf(ApproachSnapError);const failure=error as ApproachSnapError;
      expect(failure.anchorIndex).toBe(waypoints.length);expect(failure.distanceMetres).toBeGreaterThan(59);expect(failure.distanceMetres).toBeLessThan(61);}
  });
});

const promenade=JSON.parse(readFileSync(new URL('./fixtures/telpark-west-promenade.json',import.meta.url),'utf8'));
describe('Telpark western promenade after the October footway update',()=>{
 for(const rough of [false,true])it(`accepts the reported point 5 with ${rough?'rough':'precise'} clicks and a direct building exit`,()=>{
  const anchors=(promenade.waypoints as ApproachCoordinate[]).slice(1).map(p=>rough?[p[0]+.000035,p[1]+.000025] as ApproachCoordinate:p);
  const result=snapApproach([ApproachNetworkShardSchema.parse(promenade.shard)],anchors,25);
  expect(result.steps.length).toBeGreaterThan(20);expect(result.distanceMetres).toBeGreaterThan(240);expect(result.distanceMetres).toBeLessThan(290);
  expect(result.coordinates.at(-1)).toEqual(anchors.at(-1));
  expect(result.steps.some(step=>step.edgeId.includes('163223310'))).toBe(true);
  // The unmapped building interior remains an explicit free connector, never a detour around the building.
  const numbering=approachPointNumbers({sections:[{mode:'FREE',coordinates:[promenade.parking,anchors[0]],path:{classification:'OFF_PATH',sources:[]}} as never],anchors});
  expect(numbering.count).toBe(5);expect(numbering.active).toEqual([2,3,4,5]);
 });
});
