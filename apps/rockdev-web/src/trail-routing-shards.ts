import {boundsIntersect,polygonBounds,type RockdevTrailRoutingGraphV2,type RockdevTrailRoutingGraphDocumentV1} from "@topomare/rockdev-contracts";
import type {TrailRouteRequest} from "./trail-navigation.js";

export function selectRoutingShards(binding:RockdevTrailRoutingGraphV2,request:TrailRouteRequest,margin=0.12) {
  const points=[request.start,request.destination];
  if(points.some(p=>p.length!==2||!p.every(Number.isFinite)||Math.abs(p[0])>180||Math.abs(p[1])>85))throw new Error("Invalid route coordinates");
  const bounds:[number,number,number,number]=[Math.min(...points.map(p=>p[0]))-margin,Math.min(...points.map(p=>p[1]))-margin,
    Math.max(...points.map(p=>p[0]))+margin,Math.max(...points.map(p=>p[1]))+margin];
  const shards=binding.shards.filter(s=>polygonBounds(s.coverage).some(b=>boundsIntersect(b,bounds)));
  if(!shards.length)throw new Error("No trail routing data covers this route");
  if(shards.length>64||shards.reduce((n,s)=>n+s.archiveByteSize,0)>64*1024*1024)throw new Error("This route exceeds the bounded routing workspace; choose a nearer destination");
  return shards;
}

/** Shards retain whole OSM ways. Coordinate identity reconnects shared nodes. */
export function mergeRoutingGraphs(graphs:RockdevTrailRoutingGraphDocumentV1[]):RockdevTrailRoutingGraphDocumentV1 {
  const first=graphs[0];if(!first)throw new Error("No routing graphs selected");
  const merged:RockdevTrailRoutingGraphDocumentV1={...first,nodes:[],edges:[]},nodes=new Map<string,number>(),edges=new Set<string>();
  for(const graph of graphs) {
    if(graph.graphVersion!==first.graphVersion||graph.sourceSnapshot!==first.sourceSnapshot)throw new Error("Routing shard versions differ");
    const remap=new Map<number,number>();
    for(const node of graph.nodes) {
      const key=`${node.longitude.toFixed(7)},${node.latitude.toFixed(7)}`;
      let id=nodes.get(key);if(id===undefined){id=merged.nodes.length;nodes.set(key,id);merged.nodes.push({...node,id});}
      remap.set(node.id,id);
    }
    for(const edge of graph.edges) {
      const from=remap.get(edge.from),to=remap.get(edge.to);
      if(from===undefined||to===undefined)throw new Error("Routing shard contains a missing endpoint");
      if(from===to)continue;
      const key=`${from}:${to}:${edge.osmWayId}:${edge.distanceMetres}:${edge.trailClass}:${edge.accessClass}`;
      if(edges.has(key))continue;edges.add(key);merged.edges.push({...edge,from,to});
    }
    if(merged.nodes.length>2000000||merged.edges.length>4000000)throw new Error("Routing workspace exceeds its graph bound");
  }
  return merged;
}
