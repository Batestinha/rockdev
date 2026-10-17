import {canonicalJson} from './canonical-json.js';
import {pathTags,type PathNetworkSection} from './path-network.js';
export type PathSnapshotWay={id:number;version:number;nodeIds:number[];coordinates:[number,number][];tags:Record<string,string>};
export type PathPromotionMatch={state:'VERIFIED'|'MISSING'|'CHANGED'|'LOCAL_CHANGES';reason:string;way?:PathSnapshotWay};
export function verifyPathPromotion(input:{published:PathNetworkSection;publishedRevision:number;currentRevision:number;wayId:number;version:number;nodeIds:number[];snapshot?:PathSnapshotWay}):PathPromotionMatch{
 if(input.currentRevision!==input.publishedRevision)return {state:'LOCAL_CHANGES',reason:'Newer RockDev edits are retained pending contribution.'};
 const way=input.snapshot;if(!way||way.id!==input.wayId||way.version<input.version)return {state:'MISSING',reason:'The active OSM extract does not yet contain the contributed version.'};
 const from=way.nodeIds.indexOf(input.nodeIds[0]!),to=input.nodeIds[0]===input.nodeIds.at(-1)?way.nodeIds.lastIndexOf(input.nodeIds.at(-1)!):way.nodeIds.indexOf(input.nodeIds.at(-1)!);
 if(from<0||to<=from)return {state:'CHANGED',reason:'OSM no longer contains the contributed entry and exit in the same order.'};
 const covered=way.nodeIds.slice(from,to+1),coordinates=way.coordinates.slice(from,to+1),sameNodes=canonicalJson(covered)===canonicalJson(input.nodeIds);
 const sameGeometry=coordinates.length===input.published.coordinates.length&&coordinates.every((p,i)=>Math.abs(p[0]-input.published.coordinates[i]![0])<=.00000005&&Math.abs(p[1]-input.published.coordinates[i]![1])<=.00000005);
 // Extracts carry the supported physical tags; unrelated tags are not erased or inferred.
 const sameFacts=Object.entries(pathTags(input.published.metadata)).every(([key,value])=>way.tags[key]===value);
 if(!sameNodes||!sameGeometry||!sameFacts)return {state:'CHANGED',reason:'OSM changed after publication. The last usable RockDev path is retained for reconciliation.',way};
 return {state:'VERIFIED',reason:'Contributed identities, geometry, and connections are present in this OSM snapshot.',way};
}
