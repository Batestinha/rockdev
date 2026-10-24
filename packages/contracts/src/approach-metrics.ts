import {approachLength,approachMetres,type ApproachCoordinate,type ApproachSection,type ApproachNetworkEdge} from './approach-network.js';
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

export type ApproachElevationPoint={coordinate:ApproachCoordinate;distanceMetres:number};
/** Bounded, distance-based samples follow every bend of the retained polyline. */
export function approachElevationPoints(coordinates:readonly ApproachCoordinate[],spacingMetres=10,maximum=2048):ApproachElevationPoint[]{
  if(coordinates.length<2||coordinates.length>65_536||!Number.isFinite(spacingMetres)||spacingMetres<=0||
    !Number.isInteger(maximum)||maximum<2||maximum>2048)throw Error('Invalid approach sampling bounds');
  if(coordinates.some(p=>!Number.isFinite(p[0])||!Number.isFinite(p[1])||Math.abs(p[0])>180||Math.abs(p[1])>85))throw Error('Invalid approach coordinate');
  const lengths=[0];for(let i=1;i<coordinates.length;i++)lengths.push(lengths[i-1]!+approachMetres(coordinates[i-1]!,coordinates[i]!));
  const total=lengths.at(-1)!;if(total<=0||total>100_000)throw Error('Approach length is outside its sampling bounds');
  const count=Math.min(maximum,Math.max(2,Math.ceil(total/spacingMetres)+1));let segment=1;
  return Array.from({length:count},(_,i)=>{const distanceMetres=total*i/(count-1);
    while(segment<lengths.length-1&&lengths[segment]!<distanceMetres)segment++;
    const start=coordinates[segment-1]!,end=coordinates[segment]!,length=lengths[segment]!-lengths[segment-1]!;
    const fraction=length===0?0:(distanceMetres-lengths[segment-1]!)/length;
    return {distanceMetres,coordinate:[start[0]+fraction*(end[0]-start[0]),start[1]+fraction*(end[1]-start[1])]};});
}
export type ApproachElevationSummary={status:'COMPLETE'|'PARTIAL'|'UNAVAILABLE';ascentMetres:number|null;descentMetres:number|null;
  meanGradePercent?:number;steepestGradePercent?:number;gradeWindowMetres?:number;sampledFraction:number;sampleSpacingMetres:number;noiseThresholdMetres:number;method:'MEDIAN3_DEADBAND_V1'};
export function approachElevationSummary(points:readonly ApproachElevationPoint[],heights:readonly (number|null)[],noiseThresholdMetres=3):ApproachElevationSummary {
  if(points.length<2||points.length>2048||points.length!==heights.length||!Number.isFinite(noiseThresholdMetres)||noiseThresholdMetres<0)
    throw Error('Elevation samples must match the bounded path');
  if(points[0]!.distanceMetres!==0||points.some((p,i)=>!Number.isFinite(p.distanceMetres)||i>0&&p.distanceMetres<=points[i-1]!.distanceMetres))
    throw Error('Elevation samples must have increasing path distances');
  const values=heights.map(value=>value!==null&&Number.isFinite(value)&&Math.abs(value)<=12_000?value:null);
  const valid=values.filter(value=>value!==null).length;
  const total=points.at(-1)!.distanceMetres;
  const covered=points.reduce((sum,p,i)=>sum+(i>0&&values[i]!==null&&values[i-1]!==null?p.distanceMetres-points[i-1]!.distanceMetres:0),0);
  const common={sampledFraction:covered/total,sampleSpacingMetres:Math.max(...points.slice(1).map((p,i)=>p.distanceMetres-points[i]!.distanceMetres)),
    noiseThresholdMetres,method:'MEDIAN3_DEADBAND_V1' as const};
  if(valid!==values.length)return {...common,status:valid?'PARTIAL':'UNAVAILABLE',ascentMetres:null,descentMetres:null};
  const smooth=(values as number[]).map((value,i)=>i===0||i===values.length-1?value:
    [values[i-1]!,value,values[i+1]!].sort((a,b)=>a-b)[1]!);
  let last=smooth[0]!,ascentMetres=0,descentMetres=0;
  for(let i=1;i<smooth.length;i++){const delta=smooth[i]!-last;
    if(Math.abs(delta)<noiseThresholdMetres&&i<smooth.length-1)continue;
    ascentMetres+=Math.max(0,delta);descentMetres+=Math.max(0,-delta);last=smooth[i]!;}
  const gradeWindowMetres=Math.max(30,3*common.sampleSpacingMetres);let steepestGradePercent=0,end=1;
  for(let start=0;start<points.length-1;start++){
    end=Math.max(end,start+1);while(end<points.length-1&&points[end]!.distanceMetres-points[start]!.distanceMetres<gradeWindowMetres)end++;
    const span=points[end]!.distanceMetres-points[start]!.distanceMetres;
    if(span>=Math.min(gradeWindowMetres,total))steepestGradePercent=Math.max(steepestGradePercent,Math.abs(smooth[end]!-smooth[start]!)/span*100);
  }
  return {...common,status:'COMPLETE',ascentMetres,descentMetres,meanGradePercent:(ascentMetres+descentMetres)/total*100,steepestGradePercent,gradeWindowMetres};
}

/** Product estimates, not an official SAC conversion. Preserve the hardest known section. */
export function approachExposureStars(grades:ApproachGradeSummary):1|2|3|undefined{
 const rank=grades.highestKnownGrade?Number(grades.highestKnownGrade.slice(1)):grades.highestKnownScale==='strolling'?0:undefined;
 return rank===undefined?undefined:rank<=1?3:rank<=3?2:1;
}
export function approachSteepnessStars(elevation:ApproachElevationSummary|undefined):1|2|3|undefined{
 const grade=elevation?.steepestGradePercent;
 return elevation?.status!=='COMPLETE'||grade===undefined?undefined:grade<=8?3:grade<=15?2:1;
}
