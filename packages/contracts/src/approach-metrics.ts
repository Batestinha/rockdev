import {approachLength,type ApproachSection,type ApproachNetworkEdge} from './approach-network.js';
import {pathTags} from './path-network.js';
import {PATH_SAC_SCALES} from './path-topology.js';

export type SacGrade='T1'|'T2'|'T3'|'T4'|'T5'|'T6';
export type ApproachGradeSummary={highestKnownGrade:SacGrade|null;highestKnownScale:string|null;
  distanceMetres:number;ungradedMetres:number;ungradedSections:number;complete:boolean;
  distribution:{scale:string;grade:SacGrade|null;distanceMetres:number}[]};
export const approachEdgeKey=(release:string,manifest:string,edge:string)=>`${release}:${manifest}:${edge}`;

/** Summarize the actual traversed sections, without averaging away a short crux. */
export function approachGradeSummary(sections:readonly ApproachSection[],edges:ReadonlyMap<string,ApproachNetworkEdge>=new Map()):ApproachGradeSummary {
  const lengths=new Map<number,number>();let ungradedMetres=0,ungradedSections=0;
  const add=(metres:number,scale?:string)=>{if(metres<=0)return;
    const rank=PATH_SAC_SCALES.indexOf(scale as typeof PATH_SAC_SCALES[number]);
    if(rank<0){ungradedMetres+=metres;ungradedSections++;}else lengths.set(rank,(lengths.get(rank)??0)+metres);};
  for(const section of sections){
    const distance=approachLength(section.coordinates);
    if(section.mode==='FREE'){add(distance,section.path?pathTags(section.path).sac_scale:undefined);continue;}
    const parts=section.steps.map(step=>({step,edge:edges.get(approachEdgeKey(section.network.releaseId,section.network.manifestSha256,step.edgeId))}));
    const resolved=parts.reduce((sum,{step,edge})=>sum+(edge?approachLength(edge.coordinates)*Math.abs(step.toFraction-step.fromFraction):0),0)+
      section.connectors.reduce((sum,s)=>sum+approachLength(s.coordinates),0);
    // Missing, mismatched or incomplete pinned evidence cannot imply low difficulty.
    if(parts.some(p=>!p.edge)||Math.abs(resolved-distance)>1){add(distance);continue;}
    for(const {step,edge} of parts)add(approachLength(edge!.coordinates)*Math.abs(step.toFraction-step.fromFraction),edge!.tags.sac_scale);
    for(const connector of section.connectors)add(approachLength(connector.coordinates),connector.path?pathTags(connector.path).sac_scale:undefined);
  }
  const distribution=[...lengths].sort(([a],[b])=>a-b).map(([rank,distanceMetres])=>({scale:PATH_SAC_SCALES[rank]!,
    grade:rank>0?`T${rank}` as SacGrade:null,distanceMetres}));
  return {highestKnownGrade:distribution.at(-1)?.grade??null,highestKnownScale:distribution.at(-1)?.scale??null,
    distanceMetres:sections.reduce((sum,s)=>sum+approachLength(s.coordinates),0),ungradedMetres,ungradedSections,
    complete:sections.length>0&&ungradedSections===0,distribution};
}

// One implementation (approach derivations, 2026-11-19): the owner computes these server-side; Rockdev's browser uses the
// same functions for a path the owner has not measured yet.
export {approachElevationPoints,approachElevationSummary,approachSteepnessStars,type ApproachElevationPoint,type ApproachElevationSummary}
  from '@topomare/rockexplorer/climbing/approach-metrics';

/** Product estimates, not an official SAC conversion. Preserve the hardest known section. */
export function approachExposureStars(grades:ApproachGradeSummary):1|2|3|undefined{
 const rank=grades.highestKnownGrade?Number(grades.highestKnownGrade.slice(1)):grades.highestKnownScale==='strolling'?0:undefined;
 return rank===undefined?undefined:rank<=1?3:rank<=3?2:1;
}

