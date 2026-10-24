import {approachComponentIdentity,approachEdgeFragment,approachLength,approachMetres,nearestApproachEdge,networkSectionTraversal,
  snapApproach,joinApproachCoordinates,ApproachSnapError,type ApproachCoordinate,type ApproachNetworkShard,type ApproachNetworkEdge,
  type ApproachNetworkBindingSchema,type ApproachSection,type PathNetworkSection,type PathNetworkEdit} from '@topomare/rockdev-contracts';
import type {z} from 'zod';
type Edit=PathNetworkEdit['upserts'][number];
const equal=(a:ApproachCoordinate,b:ApproachCoordinate)=>approachMetres(a,b)<.00001;
/** Both sources participate in the same shortest-path search. Only existing
 * endpoints within 5 m may join a different network; visual crossings do not. */
export function matchApproachNetwork(shards:ApproachNetworkShard[],network:z.infer<typeof ApproachNetworkBindingSchema>,anchors:ApproachCoordinate[],radius:number,paths:PathNetworkSection[],pending:Edit[]=[]){
 const records=new Map(paths.filter(p=>p.metadata.classification!=='OFF_PATH'&&!['no','private'].includes(p.metadata.attributes.access??'')).map(p=>[p.metadata.segmentId,structuredClone(p)]));
 const edits=new Map(pending.map(e=>[e.metadata.segmentId,structuredClone(e)]));
 for(const edit of pending){const old=records.get(edit.metadata.segmentId);if(old)records.set(edit.metadata.segmentId,{...old,...edit});}
 const osm=[...new Map(shards.flatMap(s=>s.edges).map(e=>[e.edgeId,e])).values()];
 const all:ApproachNetworkEdge[]=[];const kind=new Map<string,{kind:'OSM'}|{kind:'ROCKDEV';id:string;index:number}|{kind:'JOIN'}>();
 const split=new Map<string,number[]>(),joins:{id:string;from:string;point:ApproachCoordinate;edge:ApproachNetworkEdge;fraction:number;coordinate:ApproachCoordinate}[]=[];
 // Bound endpoint lookup geographically before projecting; the national graph
 // stays in the worker and no server route computation is requested.
 const cells=new Map<string,ApproachNetworkEdge[]>(),cell=(x:number,y:number)=>`${x}:${y}`;
 for(const edge of osm){
  const west=Math.floor(Math.min(...edge.coordinates.map(p=>p[0]))*1000),east=Math.floor(Math.max(...edge.coordinates.map(p=>p[0]))*1000),south=Math.floor(Math.min(...edge.coordinates.map(p=>p[1]))*1000),north=Math.floor(Math.max(...edge.coordinates.map(p=>p[1]))*1000);
  if((east-west+1)*(north-south+1)>10000)throw new ApproachSnapError('SEARCH_LIMIT','A path edge exceeds the local routing bound.');
  for(let x=west;x<=east;x++)for(let y=south;y<=north;y++){const key=cell(x,y),v=cells.get(key)??[];v.push(edge);cells.set(key,v);}}
 for(const p of records.values()){
  const ids=p.topology.nodeIds;
  for(let i=1;i<p.coordinates.length;i++){const edge:ApproachNetworkEdge={edgeId:`rd:${p.metadata.segmentId}:${i}`,wayId:'1',fromNode:'rd:'+ids[i-1],toNode:'rd:'+ids[i],nodeIds:['rd:'+ids[i-1],'rd:'+ids[i]],coordinates:[p.coordinates[i-1]!,p.coordinates[i]!],direction:'BOTH',tags:{highway:'path'}};
   if(!approachLength(edge.coordinates))continue;all.push(edge);kind.set(edge.edgeId,{kind:'ROCKDEV',id:p.metadata.segmentId,index:i-1});}
  for(const i of [0,p.coordinates.length-1]){const point=p.coordinates[i]!,x=Math.floor(point[0]*1000),y=Math.floor(point[1]*1000),near=new Map<string,ApproachNetworkEdge>();
   for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++)for(const e of cells.get(cell(x+dx,y+dy))??[])near.set(e.edgeId,e);
   try{const projection=nearestApproachEdge(point,[...near.values()],5),v=split.get(projection.edge.edgeId)??[];v.push(projection.fraction);split.set(projection.edge.edgeId,v);
    joins.push({id:`join:${p.metadata.segmentId}:${i}`,from:'rd:'+ids[i],point,...projection});
   }catch(e){if(!(e instanceof ApproachSnapError))throw e;}
  }
 }
 const node=(edge:ApproachNetworkEdge,f:number)=>f<=1e-12?edge.fromNode:f>=1-1e-12?edge.toNode:`junction:${edge.edgeId}:${f.toPrecision(15)}`;
 for(const edge of osm){const breaks=[...new Set([0,1,...(split.get(edge.edgeId)??[])])].sort((a,b)=>a-b);
  for(let i=1;i<breaks.length;i++){const a=breaks[i-1]!,b=breaks[i]!,e={...edge,edgeId:`osm:${edge.edgeId}:${i}`,fromNode:node(edge,a),toNode:node(edge,b),nodeIds:[node(edge,a),node(edge,b)],coordinates:approachEdgeFragment(edge,a,b)};all.push(e);kind.set(e.edgeId,{kind:'OSM'});}}
 for(const j of joins){const target=node(j.edge,j.fraction);
  // Equal positions share a node; retain a short explicit connection otherwise.
  if(equal(j.point,j.coordinate)){for(const e of all){if(e.fromNode===j.from)e.fromNode=target;if(e.toNode===j.from)e.toNode=target;}}
  else {all.push({edgeId:j.id,wayId:'1',fromNode:j.from,toNode:target,nodeIds:[j.from,target],coordinates:[j.point,j.coordinate],direction:'BOTH',tags:{highway:'path'}});kind.set(j.id,{kind:'JOIN'});}}
 const byId=new Map(all.map(e=>[e.edgeId,e])),bounds:[number,number,number,number]=[-180,-85,180,85];
 const result=snapApproach([{schemaVersion:1,contract:'topomare.rockdev.approach-network-shard.v1',releaseId:network.releaseId,shardId:'combined',bounds,edges:all}],anchors,radius);
 type Run={kind:'OSM'|'ROCKDEV'|'JOIN';id?:string;coordinates:ApproachCoordinate[]};const runs:Run[]=[];
 for(const leg of result.legs){let previous:Run|undefined;for(const step of leg){const source=kind.get(step.edgeId)!,coordinates=approachEdgeFragment(byId.get(step.edgeId)!,step.fromFraction,step.toFraction),last=previous,id=source.kind==='ROCKDEV'?source.id:undefined;
  if(last&&last.kind===source.kind&&last.id===id)last.coordinates=joinApproachCoordinates([last.coordinates,coordinates]);else {previous={kind:source.kind,...(id?{id}:{}),coordinates};runs.push(previous);}}}
 // Plan junction insertion without mutating a trail while drawing. Saving later
 // applies optimistic revisions through the existing shared-path edit API.
 const junction=(id:string,point:ApproachCoordinate)=>{const p=records.get(id)!;let index=p.coordinates.findIndex(c=>equal(c,point));if(index>=0)return p.topology.nodeIds[index]!;
  const edges=p.coordinates.slice(1).map((c,i)=>({edgeId:String(i),wayId:'1',fromNode:'1',toNode:'2',nodeIds:['1','2'],coordinates:[p.coordinates[i]!,c],direction:'BOTH' as const,tags:{highway:'path'}}));
  const closest=nearestApproachEdge(point,edges,.01);index=Number(closest.edge.edgeId)+1;
  const nodeId=approachComponentIdentity(id,`junction:${JSON.stringify(point)}`);p.coordinates.splice(index,0,point);p.topology.nodeIds.splice(index,0,nodeId);p.topology.osm?.nodeIds.splice(index,0,null);
  const prior=edits.get(id),expectedRevision=prior?.expectedRevision??p.metadata.revision;
  p.metadata={...p.metadata,revision:expectedRevision+1};edits.set(id,{expectedRevision,metadata:p.metadata,coordinates:p.coordinates,topology:p.topology});return nodeId;};
 const endpoints=new Map<Run,[string,string]>();for(const run of runs)if(run.kind==='ROCKDEV')endpoints.set(run,[junction(run.id!,run.coordinates[0]!),junction(run.id!,run.coordinates.at(-1)!)]);
 const sections:ApproachSection[]=[];
 const connector=(coordinates:ApproachCoordinate[])=>{if(approachLength(coordinates)<.00001)return;sections.push({mode:'FREE',coordinates,path:{schemaVersion:1,segmentId:crypto.randomUUID(),revision:1,classification:'OFF_PATH',sources:[{sourceId:'path-snap-attachment',edition:'original',kind:'UNKNOWN',permission:'UNKNOWN',recordedAt:new Date().toISOString()}],evidence:{method:'UNKNOWN',notes:'Short connection between matched path endpoints.',photoIds:[]},attributes:{},derivedFrom:[]}});};
 if(runs.length&&!equal(anchors[0]!,runs[0]!.coordinates[0]!))connector([anchors[0]!,runs[0]!.coordinates[0]!]);
 for(const run of runs){if(run.kind==='JOIN'){connector(run.coordinates);continue;}
  if(run.kind==='ROCKDEV'){const p=records.get(run.id!)!,[a,b]=endpoints.get(run)!;sections.push(networkSectionTraversal(p,p.topology.nodeIds.indexOf(a),p.topology.nodeIds.indexOf(b)));}
  else {const a=[run.coordinates[0]!,run.coordinates.at(-1)!],matched=snapApproach(shards,a,1);sections.push({mode:'FOLLOW',network,radiusMetres:1,anchors:a,coordinates:matched.coordinates,steps:matched.steps,connectors:matched.connectors});}}
 if(runs.length&&!equal(anchors.at(-1)!,runs.at(-1)!.coordinates.at(-1)!))connector([runs.at(-1)!.coordinates.at(-1)!,anchors.at(-1)!]);
 if(!sections.length)throw new ApproachSnapError('DISCONNECTED','Choose two different positions along the path.',1);
 if(sections.length>128)throw new ApproachSnapError('SEARCH_LIMIT','Split this path into shorter sections.');
 const coordinates=joinApproachCoordinates(sections.map(s=>s.coordinates));
 return {section:{mode:'FREE' as const,coordinates},sections,pathEdits:[...edits.values()],distanceMetres:approachLength(coordinates)};
}
