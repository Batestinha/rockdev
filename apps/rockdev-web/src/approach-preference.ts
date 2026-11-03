import {useEffect,useMemo,useState} from 'react';
import {approachExposureStars,approachGradeSummary,canonicalJson,type ApproachPathRecordV3,type ApproachRecordV3,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {loadApproachElevation} from './approach-elevation.js';
import {loadApproachGradeEdges} from './approach-network-client.js';

export type ApproachEvaluation={distanceMetres:number;climbMetres?:number|undefined;steep:boolean;exposure:'LOW'|'MODERATE'|'HIGH'};
const EXPOSURE_FACTOR={LOW:1,MODERATE:1.25,HIGH:2} as const;
/** Lowest cost wins. 100 m of height change counts as 1 km of walking, both ways because a descent is climbed on the way back;
 * exposure and steep ground are safety penalties.
 * Climb only counts when every alternative has it, so a missing measurement never looks like a flat route. */
export function automaticApproachChoice(alternatives:readonly {key:string;evaluation:ApproachEvaluation}[]):string|undefined{
  if(alternatives.length<2)return undefined;
  const climb=alternatives.every(item=>item.evaluation.climbMetres!==undefined);
  const cost=({distanceMetres,climbMetres,steep,exposure}:ApproachEvaluation)=>(distanceMetres+(climb?10*climbMetres!:0))*EXPOSURE_FACTOR[exposure]*(steep?1.15:1);
  return [...alternatives].sort((a,b)=>cost(a.evaluation)-cost(b.evaluation)||a.key.localeCompare(b.key))[0]!.key;
}
export const approachPreferenceKey=(sectorId:string,approachId:string,pathId:string)=>`${sectorId}:${approachId}:${pathId}`;
export type ApproachPreferenceInput={sectorId:string;approach:ApproachRecordV3;path:ApproachPathRecordV3;ranked:boolean};

const evaluations=new Map<string,Promise<ApproachEvaluation>>();
let pending:Promise<unknown>=Promise.resolve();
function evaluate({approach,path}:ApproachPreferenceInput,catalog:RockdevMapCatalog|undefined,online:boolean):Promise<ApproachEvaluation>{
  const sections=path.segmentIds.flatMap(id=>approach.segments.find(segment=>segment.segmentId===id)?.sections??[]);
  const identity=canonicalJson({coordinates:path.coordinates,sections,catalog:catalog?.catalogVersion,online,exposure:path.exposure,characteristics:path.characteristics});
  const known=evaluations.get(identity);if(known)return known;
  const work=pending.catch(()=>undefined).then(async()=>{
    const signal=AbortSignal.timeout(60_000);
    const [edges,elevation]=await Promise.allSettled([loadApproachGradeEdges(sections,online,signal),loadApproachElevation(path.coordinates,catalog,online,signal)]);
    const grades=approachGradeSummary(sections,edges.status==='fulfilled'?edges.value:undefined),stars=approachExposureStars(grades);
    const reviewed=path.exposure?.geometryRevision===path.geometryRevision?path.exposure.rating:undefined;
    const measured=elevation.status==='fulfilled'&&elevation.value.status==='COMPLETE'?elevation.value:undefined;
    const manualSteepness=path.characteristics.find(value=>value.key==='APPROACH_STEEPNESS'&&value.status==='ACTIVE'&&value.geometryRevision===path.geometryRevision)?.value.stars;
    return {distanceMetres:path.distanceMetres,climbMetres:measured&&measured.ascentMetres!==null?measured.ascentMetres+(measured.descentMetres??0):undefined,
      steep:manualSteepness!==undefined?manualSteepness===1:(measured?.steepestGradePercent??0)>15,
      // Ungraded ground cannot imply low exposure.
      exposure:reviewed??(stars===1?'HIGH':stars===3&&grades.ungradedMetres===0?'LOW':'MODERATE')} satisfies ApproachEvaluation;
  });
  pending=work;evaluations.set(identity,work);while(evaluations.size>64)evaluations.delete(evaluations.keys().next().value!);
  work.catch(()=>evaluations.delete(identity));
  return work;
}
/** Sectors with several approaches and no manual order get a calculated preferred one. Manual tiers always win. */
export function useAutomaticApproachPreference(inputs:readonly ApproachPreferenceInput[],catalog:RockdevMapCatalog|undefined,online:boolean):ReadonlySet<string>{
  const signature=useMemo(()=>canonicalJson(inputs.map(({sectorId,approach,path,ranked})=>[sectorId,approach.approachId,path.pathId,path.geometryRevision,path.characteristicsRevision,ranked])),[inputs]);
  const [chosen,setChosen]=useState<{signature:string;keys:ReadonlySet<string>}>();
  useEffect(()=>{let cancelled=false;
    const sectors=new Map<string,ApproachPreferenceInput[]>();
    for(const input of inputs)sectors.set(input.sectorId,[...(sectors.get(input.sectorId)??[]),input]);
    void Promise.all([...sectors.values()].filter(group=>group.length>1&&!group.some(item=>item.ranked)).map(async group=>automaticApproachChoice(await Promise.all(group.map(async item=>
      ({key:approachPreferenceKey(item.sectorId,item.approach.approachId,item.path.pathId),evaluation:await evaluate(item,catalog,online)}))))))
      .then(keys=>{if(!cancelled)setChosen({signature,keys:new Set(keys.filter((key):key is string=>!!key))});}).catch(()=>{});
    return()=>{cancelled=true;};
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the signature identifies the inputs.
  },[signature,catalog?.catalogVersion,online]);
  return chosen?.signature===signature?chosen.keys:EMPTY;
}
const EMPTY:ReadonlySet<string>=new Set();
