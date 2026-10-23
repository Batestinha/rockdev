import {approachLength,approachMetres,networkSectionTraversal,type ApproachCoordinate,type ApproachSection,type PathNetworkSection} from '@topomare/rockdev-contracts';

/** How each part of a drawing relates to existing paths. */
export type DrawingSource='OSM'|'ROCKDEV'|'NEW'|'CONNECTOR';
/** Taps within this distance of an existing RockDev trail point land exactly on it. */
export const ROCKDEV_SNAP_METRES=15;
/** OSM paths within this distance of both ends of a leg can carry it. */
export const FOLLOW_TOLERANCE_METRES=20;

/** A followed route replaces a straight leg only when it does not wander: at most 40% longer, or 150 m. */
export function acceptFollowedLeg(straightMetres:number,routeMetres:number){
  return Number.isFinite(routeMetres)&&routeMetres>0&&routeMetres<=Math.max(1.4*straightMetres,straightMetres+150);
}
export function drawingSource(section:ApproachSection,existing:ReadonlySet<string>=new Set()):DrawingSource{
  if(section.mode==='FOLLOW')return 'OSM';
  if(section.path?.classification==='OFF_PATH')return 'CONNECTOR';
  return section.traversal||section.backing==='OSM'||section.path&&existing.has(section.path.segmentId)?'ROCKDEV':'NEW';
}
/** Metres along existing paths (OSM or RockDev) and metres of new drawing, including the unfinished part. */
export function drawingSummary(sections:readonly ApproachSection[],active:readonly ApproachCoordinate[],existing:ReadonlySet<string>=new Set()){
  let followed=0,fresh=approachLength([...active]),connectors=0;
  for(const section of sections){const metres=approachLength(section.coordinates),source=drawingSource(section,existing);
    if(['OSM','ROCKDEV'].includes(source))followed+=metres;else if(source==='CONNECTOR')connectors+=metres;else fresh+=metres;}
  return {followed,fresh,connectors};
}
/** The RockDev trail point nearest a tap, if close enough to mean it. */
export function rockdevVertex(sections:readonly PathNetworkSection[],point:ApproachCoordinate,maximumMetres=ROCKDEV_SNAP_METRES){
  let best:{coordinate:ApproachCoordinate;nodeId:string;distance:number}|undefined;
  for(const section of sections)section.coordinates.forEach((coordinate,i)=>{const distance=approachMetres(coordinate,point);
    if(distance<=maximumMetres&&(!best||distance<best.distance))best={coordinate:[coordinate[0],coordinate[1]],nodeId:section.topology.nodeIds[i]!,distance};});
  return best;
}
/** The shortest way along RockDev sections between two of their points, as partial traversals of those sections. */
export function rockdevRoute(sections:readonly PathNetworkSection[],fromNodeId:string,toNodeId:string,maximumVisited=20_000):ApproachSection[]|undefined{
  if(fromNodeId===toNodeId)return undefined;
  type Arc={to:string;cost:number;section:number;from:number;at:number};
  const arcs=new Map<string,Arc[]>(),add=(a:string,arc:Arc)=>{const list=arcs.get(a)??[];list.push(arc);arcs.set(a,list);};
  sections.forEach((section,s)=>{const ids=section.topology.nodeIds;for(let i=1;i<ids.length;i++){const cost=approachMetres(section.coordinates[i-1]!,section.coordinates[i]!);
    add(ids[i-1]!,{to:ids[i]!,cost,section:s,from:i-1,at:i});add(ids[i]!,{to:ids[i-1]!,cost,section:s,from:i,at:i-1});}});
  const distance=new Map([[fromNodeId,0]]),previous=new Map<string,{node:string;arc:Arc}>(),done=new Set<string>();let visited=0;
  for(;;){let current:string|undefined,cost=Infinity;for(const [node,d] of distance)if(!done.has(node)&&d<cost){current=node;cost=d;}
    if(current===undefined||++visited>maximumVisited)return undefined;if(current===toNodeId)break;done.add(current);
    for(const arc of arcs.get(current)??[]){const next=cost+arc.cost;if(next<(distance.get(arc.to)??Infinity)){distance.set(arc.to,next);previous.set(arc.to,{node:current,arc});}}}
  const steps:Arc[]=[];for(let node=toNodeId;node!==fromNodeId;){const p=previous.get(node)!;steps.unshift(p.arc);node=p.node;}
  // Consecutive steps along one section in one direction form one traversal.
  const runs:{section:number;from:number;to:number}[]=[];
  for(const step of steps){const run=runs.at(-1),forward=step.at>step.from;
    if(run&&run.section===step.section&&run.to===step.from&&(run.to>run.from)===forward)run.to=step.at;else runs.push({section:step.section,from:step.from,to:step.at});}
  return runs.map(run=>networkSectionTraversal(sections[run.section]!,run.from,run.to));
}
