import {describe,it,expect} from "vitest";
import type {RockdevTrailRoutingGraphDocumentV1} from "@topomare/rockdev-contracts";
import {mergeRoutingGraphs} from "./trail-routing-shards.js";
import {routeTrailGraph} from "./trail-navigation.js";
const graph=(west:number,id:number):RockdevTrailRoutingGraphDocumentV1=>({contract:"topomare.rockdev.trail-routing-graph.v1",graphVersion:"same-release",sourceSnapshot:"2026-09-12T20:21:58Z",
  nodes:[{id,longitude:west,latitude:38},{id:id+1,longitude:west+0.001,latitude:38}],
  edges:[{from:id,to:id+1,distanceMetres:88,trailClass:"PATH",accessClass:"ALLOWED",osmWayId:String(id+1)}]});
describe("national trail routing seams",()=>{
  it("connects different local node IDs across shards and deduplicates overlap",()=>{
    const first=graph(-9,0),second=graph(-8.999,80),merged=mergeRoutingGraphs([first,second,first]);
    expect(merged.nodes).toHaveLength(3);expect(merged.edges).toHaveLength(2);
    const route=routeTrailGraph(merged,{start:[-9,38],destination:[-8.998,38],maximumStartSnapMetres:1,maximumDestinationSnapMetres:1});
    expect(route.trailDistanceMetres).toBe(176);
  });
  it("rejects a mixture of source releases",()=>{
    expect(()=>mergeRoutingGraphs([graph(-9,0),{...graph(-8.999,80),graphVersion:"changed"}])).toThrow("versions differ");
  });
});
