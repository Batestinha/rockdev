import {canonicalJson} from './canonical-json.js';
import {approachLength,approachMetres,joinApproachCoordinates,sameApproachPosition,
  type ApproachCoordinate,type ApproachEdgeStep,type ApproachNetworkEdge,type ApproachNetworkShard} from './approach-network.js';

export class ApproachSnapError extends Error{
  constructor(readonly code:'MISSING_COVERAGE'|'NO_EDGE_WITHIN_RADIUS'|'DISCONNECTED'|'SEARCH_LIMIT',message:string,
    readonly anchorIndex?:number,readonly distanceMetres?:number){super(message);}
}
type Projection={edge:ApproachNetworkEdge;fraction:number;coordinate:ApproachCoordinate;distance:number};
// Edges of a pinned release are immutable; repeated snaps over the same parsed shards share their lengths.
const cumulativeLengths=new WeakMap<ApproachNetworkEdge,number[]>();
function cumulative(edge:ApproachNetworkEdge):number[]{let d=cumulativeLengths.get(edge);if(d)return d;d=[0];
  for(let i=1;i<edge.coordinates.length;i++)d.push(d.at(-1)!+approachMetres(edge.coordinates[i-1]!,edge.coordinates[i]!));cumulativeLengths.set(edge,d);return d;}
function interpolate(a:ApproachCoordinate,b:ApproachCoordinate,t:number):ApproachCoordinate{return [a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t];}
function position(edge:ApproachNetworkEdge,fraction:number):ApproachCoordinate{
  const d=cumulative(edge),target=d.at(-1)!*fraction;
  for(let i=1;i<d.length;i++)if(target<=d[i]!)return interpolate(edge.coordinates[i-1]!,edge.coordinates[i]!,d[i]===d[i-1]?0:(target-d[i-1]!)/(d[i]!-d[i-1]!));
  return edge.coordinates.at(-1)!;
}
export function approachEdgeFragment(edge:ApproachNetworkEdge,from:number,to:number):ApproachCoordinate[]{
  const d=cumulative(edge),length=d.at(-1)!,low=Math.min(from,to),high=Math.max(from,to);
  const points=[position(edge,low),...edge.coordinates.filter((_,i)=>d[i]!>low*length&&d[i]!<high*length),position(edge,high)];
  return from<=to?points:points.reverse();
}
export function nearestApproachEdge(point:ApproachCoordinate,edges:readonly ApproachNetworkEdge[],radius:number):Projection{
  let best:Projection|undefined;
  const scaleX=Math.cos(point[1]*Math.PI/180)*Math.PI/180*6_371_008.8,scaleY=Math.PI/180*6_371_008.8;
  for(const edge of edges){const d=cumulative(edge),total=d.at(-1)!;if(!total)continue;
    for(let i=1;i<edge.coordinates.length;i++){
      const a=edge.coordinates[i-1]!,b=edge.coordinates[i]!;
      const ax=(a[0]-point[0])*scaleX,ay=(a[1]-point[1])*scaleY,dx=(b[0]-a[0])*scaleX,dy=(b[1]-a[1])*scaleY;
      const t=Math.max(0,Math.min(1,(dx*dx+dy*dy)===0?0:-(ax*dx+ay*dy)/(dx*dx+dy*dy)));
      const coordinate=interpolate(a,b,t),distance=approachMetres(point,coordinate),fraction=(d[i-1]!+(d[i]!-d[i-1]!)*t)/total;
      if(!best||distance<best.distance-1e-6||Math.abs(distance-best.distance)<=1e-6&&edge.edgeId<best.edge.edgeId)best={edge,fraction,coordinate,distance};
    }
  }
  if(!best||best.distance>radius)throw new ApproachSnapError('NO_EDGE_WITHIN_RADIUS',`No pedestrian path or road within ${radius} metres. Add a Free section or adjust the radius.`,undefined,best?.distance);
  return best;
}
type Arc={to:string;cost:number;step:ApproachEdgeStep};
class Queue{
  private heap:{node:string;cost:number}[]=[];
  push(item:{node:string;cost:number}){const h=this.heap;h.push(item);let i=h.length-1;
    while(i>0){const p=(i-1)>>1;if(h[p]!.cost<=item.cost)break;h[i]=h[p]!;i=p;}h[i]=item;}
  pop(){const h=this.heap,first=h[0],last=h.pop();if(!first||!h.length)return first;
    let i=0;while(i*2+1<h.length){let c=i*2+1;if(c+1<h.length&&h[c+1]!.cost<h[c]!.cost)c++;
      if(h[c]!.cost>=last!.cost)break;h[i]=h[c]!;i=c;}h[i]=last!;return first;}
}
function shortest(edges:readonly ApproachNetworkEdge[],start:Projection,end:Projection,limit:number):ApproachEdgeStep[]{
  const graph=new Map<string,Arc[]>();
  const add=(from:string,to:string,cost:number,step:ApproachEdgeStep)=>{const row=graph.get(from)??[];row.push({to,cost,step});graph.set(from,row);};
  const node=(edge:ApproachNetworkEdge,fraction:number)=>fraction<=1e-12?edge.fromNode:fraction>=1-1e-12?edge.toNode:`edge:${edge.edgeId}:${fraction.toPrecision(15)}`;
  const startNode=node(start.edge,start.fraction),endNode=node(end.edge,end.fraction);
  for(const edge of edges){const breaks=[0,1];
    if(edge.edgeId===start.edge.edgeId)breaks.push(start.fraction);
    if(edge.edgeId===end.edge.edgeId)breaks.push(end.fraction);
    const ordered=[...new Set(breaks)].sort((a,b)=>a-b),length=cumulative(edge).at(-1)!;
    for(let i=1;i<ordered.length;i++){const a=ordered[i-1]!,b=ordered[i]!;
      if(edge.direction!=='BACKWARD')add(node(edge,a),node(edge,b),length*(b-a),{edgeId:edge.edgeId,fromFraction:a,toFraction:b});
      if(edge.direction!=='FORWARD')add(node(edge,b),node(edge,a),length*(b-a),{edgeId:edge.edgeId,fromFraction:b,toFraction:a});
    }
  }
  const queue=new Queue(),distance=new Map([[startNode,0]]),previous=new Map<string,{from:string;step:ApproachEdgeStep}>();
  queue.push({node:startNode,cost:0});let visited=0;
  for(let current=queue.pop();current;current=queue.pop()){
    if(current.cost!==distance.get(current.node))continue;
    if(++visited>limit)throw new ApproachSnapError('SEARCH_LIMIT','The connected search is too large. Add another anchor or use a Free section.');
    if(current.node===endNode){const result:ApproachEdgeStep[]=[];for(let id=endNode;id!==startNode;){const p=previous.get(id)!;result.push(p.step);id=p.from;}return result.reverse();}
    for(const arc of graph.get(current.node)??[]){const cost=current.cost+arc.cost;
      if(cost<(distance.get(arc.to)??Infinity)-1e-7){distance.set(arc.to,cost);previous.set(arc.to,{from:current.node,step:arc.step});queue.push({node:arc.to,cost});}
    }
  }
  throw new ApproachSnapError('DISCONNECTED','These anchors have no connected pedestrian path. Choose another branch or add a Free section.');
}
export type ApproachNetworkPrepared={byId:Map<string,ApproachNetworkEdge>;edges:ApproachNetworkEdge[]};
type SnapLimits={maximumVisitedNodes?:number;maximumEdges?:number;maximumCoordinates?:number};
/** Merge and check shards once; several snaps over the same shards can reuse the result. */
export function prepareApproachNetwork(shards:readonly ApproachNetworkShard[],options:SnapLimits={}):ApproachNetworkPrepared{
  const byId=new Map<string,ApproachNetworkEdge>(),nodes=new Map<string,ApproachCoordinate>();
  if(new Set(shards.map(s=>s.releaseId)).size>1)throw Error('Network shards must come from one pinned release');
  let coordinateCount=0;
  for(const shard of shards)for(const edge of shard.edges){const old=byId.get(edge.edgeId);
    coordinateCount+=edge.coordinates.length;
    if(coordinateCount>Math.min(options.maximumCoordinates??1_000_000,1_000_000))
      throw new ApproachSnapError('SEARCH_LIMIT','This network selection is too large. Save or edit a smaller area.');
    if(old&&canonicalJson(old)!==canonicalJson(edge))throw Error('Conflicting network edge across shard seams');
    byId.set(edge.edgeId,edge);
    for(const [id,point] of [[edge.fromNode,edge.coordinates[0]!],[edge.toNode,edge.coordinates.at(-1)!]] as const){
      const previous=nodes.get(id);if(previous&&!sameApproachPosition(previous,point))throw Error('Original OSM node has conflicting coordinates');nodes.set(id,point);
    }
  }
  if(byId.size>Math.min(options.maximumEdges??150_000,150_000))throw new ApproachSnapError('SEARCH_LIMIT','This network selection is too large. Save or edit a smaller area.');
  return {byId,edges:[...byId.values()].sort((a,b)=>a.edgeId<b.edgeId?-1:a.edgeId>b.edgeId?1:0)};
}
export function snapApproach(shards:readonly ApproachNetworkShard[],anchors:readonly ApproachCoordinate[],radiusMetres:number,
  options:SnapLimits&{prepared?:ApproachNetworkPrepared}={}){
  if(radiusMetres<1||radiusMetres>100||!Number.isFinite(radiusMetres)||anchors.length<2||anchors.length>128)throw Error('Invalid snapping radius or anchor count');
  const {byId,edges}=options.prepared??prepareApproachNetwork(shards,options),steps:ApproachEdgeStep[]=[];
  const legs:ApproachEdgeStep[][]=[];
  const connectors:{mode:'FREE';coordinates:ApproachCoordinate[]}[]=[],parts:ApproachCoordinate[][]=[];
  const projected=anchors.map((point,index)=>{
    if(!shards.some(s=>point[0]>=s.bounds[0]&&point[0]<=s.bounds[2]&&point[1]>=s.bounds[1]&&point[1]<=s.bounds[3]))
      throw new ApproachSnapError('MISSING_COVERAGE','Network coverage is missing for this anchor. Save the required area or add a Free section.',index);
    try{return nearestApproachEdge(point,edges,radiusMetres);}catch(error){
      if(error instanceof ApproachSnapError)throw new ApproachSnapError(error.code,error.message,index,error.distanceMetres);
      throw error;
    }
  });
  for(let i=1;i<anchors.length;i++){
    const a=projected[i-1]!,b=projected[i]!,start=anchors[i-1]!,end=anchors[i]!;
    let connected:ApproachEdgeStep[];
    try{connected=shortest(edges,a,b,Math.min(options.maximumVisitedNodes??100_000,100_000));}catch(error){
      if(error instanceof ApproachSnapError)throw new ApproachSnapError(error.code,error.message,i,error.distanceMetres);
      throw error;
    }
    steps.push(...connected);legs.push(connected);
    const before:[ApproachCoordinate,ApproachCoordinate]=[start,a.coordinate],after:[ApproachCoordinate,ApproachCoordinate]=[b.coordinate,end];
    const needsBefore=i===1&&(start[0]!==a.coordinate[0]||start[1]!==a.coordinate[1]);
    const needsAfter=i===anchors.length-1&&(end[0]!==b.coordinate[0]||end[1]!==b.coordinate[1]);
    if(needsBefore)connectors.push({mode:'FREE',coordinates:before});
    if(needsAfter)connectors.push({mode:'FREE',coordinates:after});
    const pieces=[...(needsBefore?[before]:[]),...connected.map(step=>approachEdgeFragment(byId.get(step.edgeId)!,step.fromFraction,step.toFraction)),
      ...(needsAfter?[after]:[])];
    if(!pieces.length)pieces.push([a.coordinate,b.coordinate]);
    // Intermediate anchors choose branches; only endpoints need free connectors.
    parts.push(joinApproachCoordinates(pieces));
  }
  return {steps,legs,coordinates:joinApproachCoordinates(parts),connectors,distanceMetres:approachLength(joinApproachCoordinates(parts))};
}
