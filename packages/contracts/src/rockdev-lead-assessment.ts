// How a lead's evidence is read. Every dimension is worked out on its own, names the reasons for its value, and
// stays null when nothing states it: no climbing quality or access is made up from geography alone.
import {LEAD_ASSESSMENT_CONTRACT,LeadAssessmentSchema,type LeadAssessment,type LeadMeasure,type LeadScope,type LeadTarget} from './rockdev-leads.js';

export const LEAD_ASSESSMENT_ALGORITHM='lead-assessment-1';

export type LeadAssessmentEvidence={
  kind:'DETECTION'|'IMPORT'|'REPORT';source:string;detector:string|null;currency:string;score:number|null;
  target:LeadTarget;role?:'SUPPORTING'|'CONFLICTING';summary:Record<string,unknown>;primary?:boolean;
  /** Already weighed in `detectorScore` by the pipeline that produced it. */
  qualified?:boolean;
  /** Its score was read through the regional model in use for its detector: `proposed` is whether it clears the model's bar. */
  calibration?:{modelSha256:string;proposed:boolean};
};
export type LeadAssessmentFinding={determination:string;method:string;observedAt:string};
export type LeadAssessmentInput={
  target:LeadTarget;scope:LeadScope;areaType:string|null;
  /** What the qualified detector or source concludes after its own learning, when it says anything. */
  detectorScore:number|null;
  excluded:boolean;exclusionReasons:readonly string[];
  uncertaintyMetres:number|null;nearestPlaceMetres:number|null;knownPlaces:boolean;
  evidence:readonly LeadAssessmentEvidence[];
  /** Newest first, withdrawn findings left out. */
  findings:readonly LeadAssessmentFinding[];
  /** Mapped geology units the lead lies in, from datasets read for context: a name and, where the dataset says so, a suitability. */
  geologyContext?:readonly {name:string|null;suitability:string|null}[];
};

const clamp=(value:number)=>Math.max(0,Math.min(1,value));
const round=(value:number)=>Math.round(value*1e4)/1e4;
const number=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)?value:null;
const record=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const strings=(value:unknown)=>Array.isArray(value)?value.filter((item):item is string=>typeof item==='string'):[];
const unknownMeasure:LeadMeasure={value:null,status:'UNKNOWN',source:null};

/** A person looking at the thing outweighs any detector. Remote looks count for less than a visit. */
function existence(input:LeadAssessmentInput,current:readonly LeadAssessmentEvidence[]):LeadAssessment['existence']{
  const decisive=input.findings.find(finding=>['PRESENT','ABSENT'].includes(finding.determination)&&['FIELD','IMAGERY','TERRAIN','PLACE_STAGE','CATALOG_SOURCE'].includes(finding.method));
  if(decisive){
    const visit=['FIELD','PLACE_STAGE','CATALOG_SOURCE'].includes(decisive.method),present=decisive.determination==='PRESENT';
    return {confidence:present?(visit?0.97:0.85):(visit?0.03:0.15),basis:visit?'FIELD_FINDING':'REMOTE_FINDING',
      explanation:[`${decisive.method}_FINDING_${decisive.determination}`]};
  }
  // Sources that could each be wrong on their own are wrong together less often. The qualified pipeline has
  // already weighed its own evidence; a report counts for what its reporter said and no more.
  const best=new Map<string,number>(),detected=current.some(item=>item.kind==='DETECTION');
  if(input.detectorScore!==null)best.set('\u0000qualified',clamp(input.detectorScore));
  let seen=false,calibrated=false,cleared=false;
  for(const item of current){
    if(item.kind==='REPORT'){seen||=item.summary.certainty==='SEEN';best.set('\u0000report',Math.max(best.get('\u0000report')??0,item.summary.certainty==='SEEN'?0.8:0.4));continue;}
    if(item.score===null||(input.detectorScore!==null&&item.qualified))continue;
    if(item.calibration){calibrated=true;cleared||=item.calibration.proposed;}else if(item.kind==='DETECTION')cleared=true;
    best.set(item.source,Math.max(best.get(item.source)??0,item.score));
  }
  if(!best.size)return {confidence:null,basis:'NONE',explanation:['NO_EVIDENCE_IN_USE']};
  // A regional model that passed its evaluation reads its detector's scores; a detection under its bar is said to be.
  const learned=calibrated?['MODEL_CALIBRATED_SCORE',...(cleared?[]:['BELOW_MODEL_BAR'])]:[];
  const confidence=round(clamp(1-[...best.values()].reduce((miss,score)=>miss*(1-score),1))),reported=best.has('\u0000report');
  if(best.size>1)return {confidence,basis:detected?'DETECTOR':reported&&best.size===1?'REPORT':'SOURCE',explanation:['INDEPENDENT_SOURCES_COMBINED',...learned]};
  if(reported)return {confidence,basis:'REPORT',explanation:[seen?'REPORTED_AS_SEEN':'REPORTED_AS_SUSPECTED']};
  return {confidence,basis:detected?'DETECTOR':'SOURCE',explanation:calibrated?learned:[input.detectorScore!==null&&detected?'QUALIFIED_DETECTOR_SCORE':'SOURCE_SCORE']};
}

function dimensions(current:readonly LeadAssessmentEvidence[]):LeadAssessment['dimensions']{
  // Measurements come from detections only. An imported map feature states no size.
  const measured=[...current].filter(item=>item.kind==='DETECTION'&&Object.keys(record(item.summary.metrics)).length>0)
    .sort((a,b)=>Number(b.primary??false)-Number(a.primary??false))[0];
  if(!measured)return {heightMetres:unknownMeasure,areaSquareMetres:unknownMeasure,slopeDegrees:unknownMeasure};
  const metrics=record(measured.summary.metrics),status=record(measured.summary.measurementStatus),flags=strings(measured.summary.reviewFlags);
  const source=measured.detector?`${measured.source}:${measured.detector}`:measured.source;
  const measure=(value:number|null,estimated:boolean):LeadMeasure=>value===null?unknownMeasure:{value:round(value),status:estimated?'ESTIMATED':'MEASURED',source};
  const heightEstimated=status.height==='ESTIMATED'||status.base==='UNRESOLVED'||flags.some(flag=>flag.startsWith('HEIGHT_')||flag==='BASE_UNRESOLVED'||flag==='SLOPING_BASE_HEIGHT_UNCERTAIN');
  return {heightMetres:measure(number(metrics.heightMetres),heightEstimated),
    areaSquareMetres:measure(number(metrics.areaSquareMetres),status.extent!==undefined&&status.extent!=='RESOLVED'),
    slopeDegrees:measure(number(metrics.faceSlopeDegrees),true)};
}

function geology(current:readonly LeadAssessmentEvidence[],all:readonly LeadAssessmentEvidence[],context:LeadAssessmentInput['geologyContext']=[]):LeadAssessment['geology']{
  // A mapped unit says what the rock is called; whether it is good for climbing only where the dataset's own mapping states it.
  const mapped=context.map(unit=>({lithologies:unit.name?[unit.name]:[],coverage:'FULL',
    contexts:unit.suitability==='FAVOURABLE'?['POTENTIALLY_BOULDER_BEARING']:unit.suitability==='UNFAVOURABLE'?['UNSUITABLE']:[]}) as Record<string,unknown>);
  const stated=[...(current.length?current:all).map(item=>record(item.summary.geology)).filter(item=>Object.keys(item).length>0),...mapped];
  const lithologies=[...new Set(stated.flatMap(item=>strings(item.lithologies)))].sort().slice(0,16);
  const contexts=new Set(stated.flatMap(item=>strings(item.contexts)));
  const coverage=stated.map(item=>item.coverage).find((value):value is string=>typeof value==='string')??null;
  if(!stated.length)return {lithologies,coverage,suitability:'UNKNOWN',explanation:['NO_GEOLOGY_DATA']};
  if(contexts.has('POTENTIALLY_BOULDER_BEARING'))return {lithologies,coverage,suitability:'FAVOURABLE',explanation:['BOULDER_BEARING_CONTEXT_MAPPED']};
  if(contexts.has('CONDITIONAL'))return {lithologies,coverage,suitability:'CONDITIONAL',explanation:['CONDITIONAL_CONTEXT_MAPPED']};
  if(contexts.size&&[...contexts].every(context=>context==='UNSUITABLE'))return {lithologies,coverage,suitability:'UNFAVOURABLE',explanation:['ONLY_UNSUITABLE_CONTEXT_MAPPED']};
  // A rock type on a map does not say whether it climbs.
  return {lithologies,coverage,suitability:'UNKNOWN',explanation:[lithologies.length?'LITHOLOGY_MAPPED_SUITABILITY_NOT_STATED':'GEOLOGY_NOT_COVERED']};
}

function climbability(input:LeadAssessmentInput,size:LeadAssessment['dimensions'],rock:LeadAssessment['geology']):LeadAssessment['climbability']{
  if(input.scope==='AREA')return {value:null,explanation:['AREAS_HOLD_OBJECTS_NOT_YET_FOUND']};
  const height=size.heightMetres.value;
  if(height===null)return {value:null,explanation:['HEIGHT_UNKNOWN']};
  const explanation:string[]=[];
  let value:number;
  if(input.target==='BOULDER'){
    // Below two metres there is little to climb; above ten it is no longer a boulder problem.
    value=height<2?0.15:height<3?0.55:height<=6?1:height<=10?0.7:0.3;
    explanation.push(height<2?'HEIGHT_BELOW_BOULDER_RANGE':height>10?'HEIGHT_ABOVE_BOULDER_RANGE':'HEIGHT_IN_BOULDER_RANGE');
  }else{
    value=height<6?0.3:height<12?0.6:1;
    explanation.push(height<6?'CLIFF_LOW':'CLIFF_HEIGHT_USABLE');
  }
  const slope=size.slopeDegrees.value;
  if(slope!==null){value*=slope>=60?1:slope>=40?0.8:0.5;explanation.push(slope>=60?'STEEP_FACE':slope>=40?'MODERATE_FACE':'SHALLOW_FACE');}
  else explanation.push('FACE_SLOPE_UNKNOWN');
  if(rock.suitability==='UNFAVOURABLE'){value*=0.3;explanation.push('ROCK_CONTEXT_UNFAVOURABLE');}
  else if(rock.suitability==='UNKNOWN')explanation.push('ROCK_QUALITY_UNKNOWN');
  if(size.heightMetres.status==='ESTIMATED')explanation.push('HEIGHT_ESTIMATED');
  return {value:round(clamp(value)),explanation};
}

function novelty(input:LeadAssessmentInput):LeadAssessment['novelty']{
  const distance=input.nearestPlaceMetres;
  if(distance===null)return input.knownPlaces?{value:null,nearestKnownPlaceMetres:null,explanation:['DISTANCE_TO_KNOWN_CLIMBING_NOT_COMPUTED']}
    :{value:1,nearestKnownPlaceMetres:null,explanation:['NO_KNOWN_CLIMBING_RECORDED']};
  const explanation=[distance<25&&input.scope==='OBJECT'?'KNOWN_PLACE_VERY_CLOSE_NOT_ASSUMED_SAME':distance<500?'KNOWN_CLIMBING_NEARBY':distance<2000?'KNOWN_CLIMBING_WITHIN_TWO_KILOMETRES':'FAR_FROM_KNOWN_CLIMBING'];
  return {value:round(clamp(distance/2000)),nearestKnownPlaceMetres:Math.round(distance),explanation};
}

/** One reading of a lead. The same input always gives the same assessment. */
export function assessLead(input:LeadAssessmentInput):LeadAssessment{
  const supporting=input.evidence.filter(item=>(item.role??'SUPPORTING')==='SUPPORTING');
  const current=supporting.filter(item=>item.currency==='CURRENT');
  const exists=existence(input,current),size=dimensions(current),rock=geology(current,supporting,input.geologyContext);
  const climb=climbability(input,size,rock),fresh=novelty(input);
  // Nothing in RockDev's evidence says how a place is reached. It is unknown until an approach is recorded.
  const access:LeadAssessment['accessibility']={value:null,explanation:['NO_APPROACH_INFORMATION']};
  const contested=input.evidence.some(item=>item.currency==='CURRENT'&&item.target!==input.target)||input.findings.some(finding=>finding.determination==='WRONG_TARGET');
  const unknown:LeadAssessment['unknown']=[];
  if(exists.confidence===null)unknown.push('existence');
  if(size.heightMetres.value===null)unknown.push('height');
  if(size.areaSquareMetres.value===null)unknown.push('area');
  if(size.slopeDegrees.value===null)unknown.push('slope');
  if(rock.suitability==='UNKNOWN')unknown.push('geology');
  if(climb.value===null)unknown.push('climbability');
  unknown.push('accessibility');
  if(fresh.value===null)unknown.push('novelty');
  if(input.uncertaintyMetres===null)unknown.push('position');
  const sources=[...new Set(current.map(item=>item.source))].sort();
  const human=input.findings.filter(finding=>['FIELD','IMAGERY','TERRAIN'].includes(finding.method)&&finding.determination!=='NOTE').length;
  // Uncertainty is the share of what matters that is not known, eased by independent sources and by people looking.
  const share=unknown.length/9,support=Math.min(0.25,0.1*Math.max(0,sources.length-1)+0.15*Math.min(1,human));
  const evidence:LeadAssessment['evidence']={total:supporting.length,current:current.length,sources,independentSources:sources.length,humanFindings:human,
    uncertainty:round(clamp(share-support)),
    explanation:[current.length?(sources.length>1?'SEVERAL_INDEPENDENT_SOURCES':'SINGLE_SOURCE'):'NO_EVIDENCE_IN_USE',...(human?['PEOPLE_HAVE_LOOKED']:[])]};
  const assumed:string[]=[],explanation:string[]=[];
  let potential:number|null=null,standard:number|null=null;
  if(exists.confidence!==null){
    // An unknown factor counts as neither good nor bad, and is named as assumed.
    const quality=climb.value??(assumed.push(input.scope==='AREA'?'AREA_QUALITY_NEUTRAL':'CLIMBABILITY_NEUTRAL'),0.5);
    const distance=fresh.value??(assumed.push('NOVELTY_NEUTRAL'),0.5);
    potential=round(clamp(exists.confidence*(0.4+0.6*quality)*(0.6+0.4*distance)));
    standard=round(clamp(potential*(1-0.5*evidence.uncertainty)));
    explanation.push('EXISTENCE_TIMES_QUALITY_TIMES_NOVELTY','WEIGHTED_BY_WHAT_IS_KNOWN');
    if(input.excluded){standard=0;explanation.push('EXCLUDED');}
  }else explanation.push('EXISTENCE_UNKNOWN_NOT_RANKED');
  return LeadAssessmentSchema.parse({contract:LEAD_ASSESSMENT_CONTRACT,algorithm:LEAD_ASSESSMENT_ALGORITHM,existence:exists,
    classification:{target:input.target,scope:input.scope,areaType:input.areaType,contested,
      explanation:[contested?'EVIDENCE_DISAGREES_ON_TARGET':'EVIDENCE_AGREES_ON_TARGET',...input.exclusionReasons.slice(0,8).map(reason=>reason.split(':')[0]!.slice(0,80))]},
    dimensions:size,geology:rock,climbability:climb,accessibility:access,novelty:fresh,evidence,
    ranking:{potential,default:standard,assumed,explanation},unknown});
}
