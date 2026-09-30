import {ApproachNetworkEdgeSchema,pedestrianDirection,type ApproachCoordinate,type ApproachNetworkEdge} from './approach-network.js';

export interface ApproachSourceWay {
  wayId:string;
  nodeIds:string[];
  coordinates:ApproachCoordinate[];
  tags:Record<string,string>;
}

// Splitting at original OSM nodes preserves real junctions across shard seams.
// Geometric crossings with different node IDs remain disconnected.
export function approachEdgesFromWay(way:ApproachSourceWay):ApproachNetworkEdge[]{
  const direction=pedestrianDirection(way.tags);
  if(!direction)return [];
  if(way.nodeIds.length!==way.coordinates.length||way.nodeIds.length<2||way.nodeIds.length>100_000)
    throw Error('OSM way must include its bounded original node sequence');
  const edges:ApproachNetworkEdge[]=[];
  for(let i=1;i<way.nodeIds.length;i++){
    const a=way.coordinates[i-1]!,b=way.coordinates[i]!;
    if(a[0]===b[0]&&a[1]===b[1])continue;
    edges.push(ApproachNetworkEdgeSchema.parse({edgeId:`osm-way-${way.wayId}-${i-1}-${i}`,wayId:way.wayId,
      fromNode:way.nodeIds[i-1],toNode:way.nodeIds[i],nodeIds:[way.nodeIds[i-1],way.nodeIds[i]],
      coordinates:[a,b],tags:way.tags,direction}));
  }
  return edges;
}
