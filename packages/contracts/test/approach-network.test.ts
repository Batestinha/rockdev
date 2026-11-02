import {describe,expect,it} from 'vitest';
import {ApproachNetworkEdgeSchema,ApproachNetworkShardSchema,ApproachSnapError,approachEdgesFromWay,
  approachLength,pedestrianDirection,prepareApproachNetwork,snapApproach,type ApproachCoordinate,type ApproachNetworkEdge} from '../src/index.js';

const point=(x:number,y=0):ApproachCoordinate=>[-9+x/1000,38+y/1000];
const edge=(id:string,from:string,to:string,a:ApproachCoordinate,b:ApproachCoordinate,tags:Record<string,string>={highway:'path'})=>
  ApproachNetworkEdgeSchema.parse({edgeId:id,wayId:'1',fromNode:from,toNode:to,nodeIds:[from,to],coordinates:[a,b],
    tags,direction:pedestrianDirection(tags)});
const shard=(edges:ApproachNetworkEdge[],shardId='one')=>ApproachNetworkShardSchema.parse({schemaVersion:1,
  contract:'topomare.rockdev.approach-network-shard.v1',releaseId:'fixture-1',shardId,bounds:[-10,37,-8,39],edges});
const failure=(run:()=>unknown,code:string)=>{try{run();throw Error('Expected snapping failure');}catch(e){expect(e).toBeInstanceOf(ApproachSnapError);expect((e as ApproachSnapError).code).toBe(code);}};

describe('pinned pedestrian approach network',()=>{
  it('keeps paved roads and foot directions while excluding prohibited and nonphysical ways',()=>{
    expect(pedestrianDirection({highway:'residential',surface:'asphalt',oneway:'yes'})).toBe('BOTH');
    expect(pedestrianDirection({highway:'path','oneway:foot':'yes'})).toBe('FORWARD');
    expect(pedestrianDirection({highway:'path','oneway:foot':'-1'})).toBe('BACKWARD');
    expect(pedestrianDirection({highway:'steps','foot:forward':'no'})).toBe('BACKWARD');
    for(const tags of [{highway:'path',access:'private'},{highway:'path',foot:'no'},{highway:'motorway'},
      {highway:'construction'},{highway:'pedestrian',area:'yes'}])expect(pedestrianDirection(tags)).toBeUndefined();
  });
  it('preserves all original nodes and geometry, including an interior junction',()=>{
    const trunk=approachEdgesFromWay({wayId:'10',nodeIds:['1','2','3'],coordinates:[point(0),point(1),point(2)],tags:{highway:'residential',surface:'asphalt'}});
    const branch=edge('branch','2','4',point(1),point(1,1));
    const result=snapApproach([shard([...trunk,branch])],[point(0),point(1,1)],25);
    expect(result.coordinates).toEqual([point(0),point(1),point(1,1)]);
    expect(result.steps.map(s=>s.edgeId)).toEqual(['osm-way-10-0-1','branch']);
    expect(result.distanceMetres).toBeCloseTo(approachLength(result.coordinates),8);
  });
  it('never connects geometric crossings or a bridge with different original node IDs',()=>{
    const a=edge('ground','1','2',point(-1),point(1));
    const b=edge('bridge','3','4',point(0,-1),point(0,1),{highway:'footway',bridge:'yes'});
    failure(()=>snapApproach([shard([a,b])],[point(-1),point(0,1)],25),'DISCONNECTED');
  });
  it('respects pedestrian direction, partial-edge starts and nearest-edge radius in metres',()=>{
    const a=edge('directed','1','2',point(0),point(1),{highway:'path','oneway:foot':'yes'});
    const result=snapApproach([shard([a])],[point(.25,.01),point(.75,.01)],2);
    expect(result.coordinates[0]).toEqual(point(.25,.01));
    expect(result.coordinates.at(-1)).toEqual(point(.75,.01));
    expect(result.connectors).toHaveLength(2);
    expect(result.steps[0]!.fromFraction).toBeCloseTo(.25,5);
    expect(result.steps[0]!.toFraction).toBeCloseTo(.75,5);
    failure(()=>snapApproach([shard([a])],[point(.75),point(.25)],25),'DISCONNECTED');
    failure(()=>snapApproach([shard([a])],[point(.25,.1),point(.75)],2),'NO_EDGE_WITHIN_RADIUS');
  });
  it('uses additional anchors to select a branch without off-network intermediate detours',()=>{
    const edges=[edge('a','1','2',point(0),point(1)),edge('b','2','3',point(1),point(2)),
      edge('c','1','4',point(0),point(1,1)),edge('d','4','3',point(1,1),point(2))];
    const result=snapApproach([shard(edges)],[point(0),point(1,1.01),point(2)],25);
    expect(result.steps.map(s=>s.edgeId)).toEqual(['c','d']);
    expect(result.coordinates).toEqual([point(0),point(1,1),point(2)]);
    expect(result.connectors).toHaveLength(0);
  });
  it('joins shards through matching original nodes and rejects conflicting seam evidence',()=>{
    const a=edge('a','1','2',point(0),point(1)),b=edge('b','2','3',point(1),point(2));
    expect(snapApproach([shard([a]),shard([a,b],'two')],[point(0),point(2)],25).coordinates).toEqual([point(0),point(1),point(2)]);
    expect(()=>snapApproach([shard([a]),shard([{...a,tags:{highway:'footway'}}],'two')],[point(0),point(1)],25)).toThrow('Conflicting network edge');
    expect(()=>snapApproach([shard([a]),{...shard([b],'two'),releaseId:'other'}],[point(0),point(2)],25)).toThrow('one pinned release');
  });
  it('returns actionable missing coverage and bounded-search failures',()=>{
    const a=edge('a','1','2',point(0),point(1));
    failure(()=>snapApproach([shard([a])],[[-11,38],point(0)],25),'MISSING_COVERAGE');
    failure(()=>snapApproach([shard([a])],[point(0),point(1)],25,{maximumVisitedNodes:1}),'SEARCH_LIMIT');
    failure(()=>snapApproach([shard([a])],[point(0),point(1)],25,{maximumCoordinates:1}),'SEARCH_LIMIT');
  });
});
describe('reusing a prepared network',()=>{
  it('gives exactly the same result as preparing it for each snap',()=>{
    const shards=[shard([edge('b','2','3',point(1),point(2,1)),edge('a','1','2',point(0),point(1)),edge('c','3','4',point(2,1),point(3,1))])];
    const prepared=prepareApproachNetwork(shards);
    for(const anchors of [[point(0),point(3,1)],[point(0.5),point(1),point(2.5,1)],[point(3,1),point(0)]]){
      expect(snapApproach(shards,anchors,25,{prepared})).toEqual(snapApproach(shards,anchors,25));
    }
    expect(prepared.edges.map(e=>e.edgeId)).toEqual(['a','b','c']);
  });
});
