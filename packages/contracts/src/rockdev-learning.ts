// Regional learning: what a detector's own findings teach it, region by region.
// A model here calibrates one detector's detections in one region: it says how likely a detection is to be the thing
// it claims, and where the bar lies below which people mostly found nothing. It is trained, held out and judged on
// separate ground, and takes over only when it passes the same gates the national detector has always had to pass.
import {z} from 'zod';

export const REGIONAL_LEARNING_CONTRACT='topomare.rockdev.regional-learning.v1' as const;
export const LEARNING_MODEL_KIND='LOGISTIC_CALIBRATION_V1' as const;
/** Ground is grouped in 2 km squares of the region's own metric grid. Neighbouring squares never share a partition. */
export const LEARNING_GROUP_METRES=2_000;
/** A 100 m border on either side of a square's edge keeps 200 m between partitions. */
export const LEARNING_BORDER_METRES=100;
/** What a class needs in its training ground before anything is trained. */
export const LEARNING_TRAINING_NEEDS={positives:50,negatives:50,areas:3} as const;
/** What a model must show on ground it never saw before it takes over. */
export const LEARNING_GATES={heldOutPositives:100,heldOutAreas:5,heldOutNegatives:50,negativeSpecificity:.8,recall:.85,precision:.6} as const;

export const LearningClassSchema=z.enum(['BOULDER','CLIFF']);
export type LearningClass=z.infer<typeof LearningClassSchema>;
export const LearningPartitionSchema=z.enum(['TRAIN','VALIDATION','TEST','BUFFER']);
export type LearningPartition=z.infer<typeof LearningPartitionSchema>;
/**
 * CONFIRMED: a person found the detected thing. FALSE_POSITIVE: a person found nothing there. WRONG_CLASS: the thing
 * is there and is something else. UNSUITABLE: there is rock and no climbing. MISSED: a known thing on analysed
 * ground that the detector did not propose.
 */
export const LearningCategorySchema=z.enum(['CONFIRMED','FALSE_POSITIVE','WRONG_CLASS','UNSUITABLE','MISSED']);
export type LearningCategory=z.infer<typeof LearningCategorySchema>;
const Feature=z.number().finite().nullable();
export const LearningExampleSchema=z.object({
  /** One physical thing: a lead (with everything merged into it) or a climbing place. */
  id:z.string().min(1).max(200),class:LearningClassSchema,category:LearningCategorySchema,presence:z.boolean(),
  group:z.string().min(1).max(120),partition:LearningPartitionSchema,
  /** False for a thing the detector did not propose: no model can bring it back, and it counts against recall. */
  detected:z.boolean(),score:Feature,heightMetres:Feature,slopeDegrees:Feature,areaSquareMetres:Feature,
  source:z.string().max(120).nullable(),
}).strict();
export type LearningExample=z.infer<typeof LearningExampleSchema>;

const ClassModel=z.object({features:z.array(z.enum(['score','heightMetres','slopeDegrees','areaSquareMetres'])).max(4),
  means:z.array(z.number().finite()).max(4),scales:z.array(z.number().positive()).max(4),weights:z.array(z.number().finite()).max(4),
  bias:z.number().finite(),threshold:z.number().min(0).max(1),
  trainedOn:z.object({positives:z.number().int().nonnegative(),negatives:z.number().int().nonnegative(),areas:z.number().int().nonnegative()}).strict()}).strict();
export const LearningModelSchema=z.object({
  schemaVersion:z.literal(1),contract:z.literal(REGIONAL_LEARNING_CONTRACT),kind:z.literal(LEARNING_MODEL_KIND),
  /** Where and on what it is qualified: one region, one detector version, the datasets its examples came from. */
  regionId:z.string().min(1).max(64),detector:z.string().min(3).max(120),datasetSources:z.array(z.string().max(120)).max(64),
  snapshotSha256:z.string().regex(/^[a-f0-9]{64}$/u),classes:z.record(LearningClassSchema,ClassModel),
}).strict();
export type LearningModel=z.infer<typeof LearningModelSchema>;

/** The square of ground a position belongs to, and which part of learning that square serves. */
export function learningPartition(crs:string,x:number,y:number):{group:string;partition:LearningPartition}{
  const size=LEARNING_GROUP_METRES,gx=Math.floor(x/size),gy=Math.floor(y/size);
  const border=Math.min(x-gx*size,(gx+1)*size-x,y-gy*size,(gy+1)*size-y)<LEARNING_BORDER_METRES;
  // A fixed five-colouring: every 10 km of ground has training, validation and test squares, and no square touches
  // another of its own kind, diagonals included.
  const colour=((gx+2*gy)%5+5)%5;
  return {group:`${crs}:2km:${gx}:${gy}`,partition:border?'BUFFER':colour===0?'TEST':colour===1?'VALIDATION':'TRAIN'};
}

const round=(value:number)=>Math.round(value*1e6)/1e6;
const FEATURES=['score','heightMetres','slopeDegrees','areaSquareMetres'] as const;
const raw=(example:LearningExample,name:typeof FEATURES[number])=>{
  const value=example[name];
  return value===null?null:name==='heightMetres'||name==='areaSquareMetres'?Math.log1p(Math.max(0,value)):value;
};
export const learningCounts=(examples:readonly LearningExample[])=>({positives:examples.filter(item=>item.presence).length,negatives:examples.filter(item=>!item.presence).length,
  areas:new Set(examples.map(item=>item.group)).size});
/** Whether a class has enough detected, judged things on training ground. What is missing is named. */
export function learningReadiness(examples:readonly LearningExample[],kind:LearningClass){
  const counts=learningCounts(examples.filter(item=>item.class===kind&&item.partition==='TRAIN'&&item.detected)),needs=LEARNING_TRAINING_NEEDS,missing:string[]=[];
  if(counts.positives<needs.positives)missing.push('POSITIVES');
  if(counts.negatives<needs.negatives)missing.push('NEGATIVES');
  if(counts.areas<needs.areas)missing.push('AREAS');
  return {...counts,ready:missing.length===0,missing};
}
const sigmoid=(value:number)=>1/(1+Math.exp(-Math.max(-40,Math.min(40,value))));
/** How likely the model holds a detection to be what it claims. A thing never detected has no score to calibrate. */
export function learningProbability(model:LearningModel,example:Pick<LearningExample,'class'|'detected'|'score'|'heightMetres'|'slopeDegrees'|'areaSquareMetres'>):number|null{
  const part=model.classes[example.class];
  if(!part||!example.detected)return null;
  let sum=part.bias;
  part.features.forEach((name,index)=>{const value=raw(example as LearningExample,name);sum+=part.weights[index]!*(((value??part.means[index]!)-part.means[index]!)/part.scales[index]!);});
  return round(sigmoid(sum));
}
const f2=(tp:number,fp:number,fn:number)=>5*tp+4*fn+fp?5*tp/(5*tp+4*fn+fp):0;
/** Whether a model (or, without one, the detector's own rules, which propose everything they detect) proposes a thing. */
export function learningProposes(model:LearningModel|null,example:LearningExample):boolean{
  if(!example.detected)return false;
  const part=model?.classes[example.class];
  if(!model||!part)return true;
  return learningProbability(model,example)!>=part.threshold;
}

/**
 * Train one detector's calibration for one region. Deterministic: the same examples give the same model, bit for bit.
 * Only classes with enough training ground get a part; the others stay with the detector's own rules.
 */
export function trainLearningModel(input:{regionId:string;detector:string;snapshotSha256:string;examples:readonly LearningExample[]}):LearningModel|null{
  const classes:LearningModel['classes']={};
  for(const kind of LearningClassSchema.options){
    if(!learningReadiness(input.examples,kind).ready)continue;
    const training=input.examples.filter(item=>item.class===kind&&item.partition==='TRAIN'&&item.detected);
    // A feature most detections do not carry teaches nothing dependable.
    const features=FEATURES.filter(name=>training.filter(item=>raw(item,name)!==null).length>=training.length*.9);
    const means=features.map(name=>{const values=training.map(item=>raw(item,name)).filter((value):value is number=>value!==null);return values.reduce((sum,value)=>sum+value,0)/Math.max(1,values.length);});
    const scales=features.map((name,index)=>{const values=training.map(item=>raw(item,name)).filter((value):value is number=>value!==null);
      const variance=values.reduce((sum,value)=>sum+(value-means[index]!)**2,0)/Math.max(1,values.length);return Math.sqrt(variance)>1e-9?Math.sqrt(variance):1;});
    const rows=training.map(item=>({x:features.map((name,index)=>((raw(item,name)??means[index]!)-means[index]!)/scales[index]!),y:item.presence?1:0}));
    const weights=features.map(()=>0);let bias=0;
    for(let step=0;step<600;step++){
      const gradient=features.map(()=>0);let biasGradient=0;
      for(const row of rows){const error=sigmoid(bias+row.x.reduce((sum,value,index)=>sum+value*weights[index]!,0))-row.y;
        row.x.forEach((value,index)=>{gradient[index]!+=error*value;});biasGradient+=error;}
      weights.forEach((weight,index)=>{weights[index]=weight-.3*(gradient[index]!/rows.length+.001*weight);});bias-=.3*biasGradient/rows.length;
    }
    const part={features:[...features],means:means.map(round),scales:scales.map(round),weights:weights.map(round),bias:round(bias),threshold:0,trainedOn:learningCounts(training)};
    // The bar is set on validation ground: the one that serves recall most (F2), and of equals the lowest.
    const draft={schemaVersion:1 as const,contract:REGIONAL_LEARNING_CONTRACT,kind:LEARNING_MODEL_KIND,regionId:input.regionId,detector:input.detector,datasetSources:[],snapshotSha256:input.snapshotSha256,classes:{[kind]:part}} as LearningModel;
    const validation=input.examples.filter(item=>item.class===kind&&item.partition==='VALIDATION');
    const scored=validation.filter(item=>item.detected).map(item=>({p:learningProbability(draft,item)!,presence:item.presence}));
    const positives=validation.filter(item=>item.presence).length;
    let best=0,bestF2=-1;
    for(const threshold of [0,...[...new Set(scored.map(item=>item.p))].sort((a,b)=>a-b)]){
      const tp=scored.filter(item=>item.presence&&item.p>=threshold).length,fp=scored.filter(item=>!item.presence&&item.p>=threshold).length,value=f2(tp,fp,positives-tp);
      if(value>bestF2+1e-12){bestF2=value;best=threshold;}
    }
    classes[kind]={...part,threshold:round(best)};
  }
  if(!Object.keys(classes).length)return null;
  const datasetSources=[...new Set(input.examples.filter(item=>item.detected&&item.partition==='TRAIN'&&item.source).map(item=>item.source!))].sort();
  return LearningModelSchema.parse({schemaVersion:1,contract:REGIONAL_LEARNING_CONTRACT,kind:LEARNING_MODEL_KIND,regionId:input.regionId,detector:input.detector,datasetSources,
    snapshotSha256:input.snapshotSha256,classes});
}

const Measured=z.object({truePositives:z.number().int(),falsePositives:z.number().int(),falseNegatives:z.number().int(),precision:z.number(),recall:z.number(),f2:z.number()}).strict();
const ClassMetrics=Measured.extend({positiveObjects:z.number().int(),negativeObjects:z.number().int(),negativeSpecificity:z.number(),falsePositiveRate:z.number().nullable(),
  areas:z.number().int(),missed:z.number().int(),byCategory:z.record(LearningCategorySchema,z.number().int())}).strict();
const Side=z.object({overall:Measured,byClass:z.record(LearningClassSchema,ClassMetrics),
  /** Each square of held-out ground on its own: where the detector does well and where it does not. */
  byGroup:z.array(z.object({group:z.string(),truePositives:z.number().int(),falsePositives:z.number().int(),falseNegatives:z.number().int()}).strict()).max(400)}).strict();
export const LearningEvaluationSchema=z.object({metrics:z.object({current:Side,baseline:Side,exampleCount:z.number().int(),classes:z.array(LearningClassSchema)}).strict(),
  gatePassed:z.boolean(),reasonCodes:z.array(z.string().max(80)).max(40)}).strict();
export type LearningEvaluation=z.infer<typeof LearningEvaluationSchema>;
const measured=(tp:number,fp:number,fn:number)=>({truePositives:tp,falsePositives:fp,falseNegatives:fn,precision:tp+fp?round(tp/(tp+fp)):0,recall:tp+fn?round(tp/(tp+fn)):0,f2:round(f2(tp,fp,fn))});

/**
 * Judge a model on test ground against what is in use now: the model before it, or the detector's own rules.
 * The gates are the ones the national detector has had to pass. Ground people have not walked end to end is never
 * read as empty: only things a person judged count, for and against.
 */
export function evaluateLearningModel(input:{model:LearningModel;baseline:LearningModel|null;examples:readonly LearningExample[]}):LearningEvaluation{
  const classes=LearningClassSchema.options.filter(kind=>input.model.classes[kind]),held=input.examples.filter(item=>item.partition==='TEST'&&classes.includes(item.class));
  const score=(model:LearningModel|null)=>{
    const byClass:Record<string,z.infer<typeof ClassMetrics>>={},groups=new Map<string,{truePositives:number;falsePositives:number;falseNegatives:number}>();
    let tpAll=0,fpAll=0,fnAll=0;
    for(const kind of classes){
      const own=held.filter(item=>item.class===kind);let tp=0,fp=0;
      const byCategory=Object.fromEntries(LearningCategorySchema.options.map(category=>[category,own.filter(item=>item.category===category).length])) as Record<LearningCategory,number>;
      for(const item of own){
        const proposed=learningProposes(model,item),group=groups.get(item.group)??{truePositives:0,falsePositives:0,falseNegatives:0};
        if(item.presence){if(proposed){tp++;group.truePositives++;}else group.falseNegatives++;}else if(proposed){fp++;group.falsePositives++;}
        groups.set(item.group,group);
      }
      const positives=own.filter(item=>item.presence),negatives=own.filter(item=>!item.presence).length;
      byClass[kind]={...measured(tp,fp,positives.length-tp),positiveObjects:positives.length,negativeObjects:negatives,negativeSpecificity:negatives?round(1-fp/negatives):1,
        falsePositiveRate:negatives?round(fp/negatives):null,areas:new Set(positives.map(item=>item.group)).size,missed:positives.filter(item=>!item.detected).length,byCategory};
      tpAll+=tp;fpAll+=fp;fnAll+=positives.length-tp;
    }
    return {overall:measured(tpAll,fpAll,fnAll),byClass,byGroup:[...groups].sort(([a],[b])=>a<b?-1:a>b?1:0).slice(0,400).map(([group,value])=>({group,...value}))};
  };
  const current=score(input.model),baseline=score(input.baseline),reasons:string[]=[],gates=LEARNING_GATES;
  for(const kind of classes){
    const now=current.byClass[kind]!,before=baseline.byClass[kind]!;
    if(now.positiveObjects<gates.heldOutPositives||now.areas<gates.heldOutAreas)reasons.push(`${kind}_INSUFFICIENT_HELD_OUT_COVERAGE`);
    if(now.negativeObjects<gates.heldOutNegatives)reasons.push(`${kind}_INSUFFICIENT_HELD_OUT_NEGATIVES`);
    if(now.negativeSpecificity<gates.negativeSpecificity)reasons.push(`${kind}_NEGATIVE_SPECIFICITY_BELOW_80_PERCENT`);
    if(now.recall<gates.recall)reasons.push(`${kind}_RECALL_BELOW_85_PERCENT`);
    if(now.precision<gates.precision)reasons.push(`${kind}_PRECISION_BELOW_60_PERCENT`);
    if(now.recall<before.recall)reasons.push(`${kind}_RECALL_REGRESSION`);
    if(now.f2<before.f2)reasons.push(`${kind}_F2_REGRESSION`);
  }
  if(!classes.length)reasons.push('NO_CLASS_TRAINED');
  if(current.overall.f2<=baseline.overall.f2)reasons.push('F2_NOT_IMPROVED');
  if(current.overall.recall<baseline.overall.recall)reasons.push('OVERALL_RECALL_REGRESSION');
  return LearningEvaluationSchema.parse({metrics:{current,baseline,exampleCount:held.length,classes},gatePassed:reasons.length===0,reasonCodes:reasons});
}

// What Administration reads.
const Counts=z.object({positives:z.number().int(),negatives:z.number().int(),areas:z.number().int()}).strict();
export const LearningScopeSchema=z.object({
  regionId:z.string(),regionTitle:z.string(),detector:z.string(),detectorKey:z.string(),detectorVersion:z.string(),paused:z.boolean(),
  /** What is in use: a promoted model, or the detector's own rules. */
  active:z.object({modelSha256:z.string(),since:z.string(),reason:z.string(),thresholds:z.record(LearningClassSchema,z.number()),datasetSources:z.array(z.string())}).strict().nullable(),
  rulesSince:z.string().nullable(),
  classes:z.array(z.object({class:LearningClassSchema,partitions:z.record(z.enum(['TRAIN','VALIDATION','TEST']),Counts),
    categories:z.record(LearningCategorySchema,z.number().int()),ready:z.boolean(),missing:z.array(z.string())}).strict()),
  /** Known places beside a detection: never taken for the same thing, so they teach nothing until a person says. */
  undecided:z.number().int(),buffered:z.number().int(),
  evaluations:z.array(z.object({id:z.string(),modelSha256:z.string(),baselineModelSha256:z.string().nullable(),at:z.string(),gatePassed:z.boolean(),
    reasonCodes:z.array(z.string()),metrics:LearningEvaluationSchema.shape.metrics}).strict()).max(10),
  activations:z.array(z.object({id:z.string(),at:z.string(),modelSha256:z.string().nullable(),reason:z.string(),actor:z.string().nullable()}).strict()).max(30),
}).strict();
export type LearningScope=z.infer<typeof LearningScopeSchema>;
export const LearningStatusSchema=z.object({contract:z.literal(REGIONAL_LEARNING_CONTRACT),generatedAt:z.string(),enabled:z.boolean(),
  needs:z.object({training:z.object({positives:z.number(),negatives:z.number(),areas:z.number()}).strict(),
    heldOut:z.object({positives:z.number(),areas:z.number(),negatives:z.number(),negativeSpecificity:z.number(),recall:z.number(),precision:z.number()}).strict()}).strict(),
  scopes:z.array(LearningScopeSchema).max(400)}).strict();
export type LearningStatus=z.infer<typeof LearningStatusSchema>;
export const LearningRollbackSchema=z.object({mutationId:z.string().uuid(),regionId:z.string().min(1).max(64),detector:z.string().min(3).max(120)}).strict();
export const LearningControlSchema=z.object({regionId:z.string().min(1).max(64),detector:z.string().min(3).max(120),paused:z.boolean()}).strict();
