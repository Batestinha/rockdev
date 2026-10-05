import type { DiscoveryLearningScene } from "@topomare/rockdev-contracts";
import { DiscoveryEvaluationPayloadSchema, DiscoveryEvaluationReceiptSchema } from "@topomare/rockdev-contracts";
import { discoveryDigest, discoveryFail } from "./discovery-support.js";
type Box=[number,number,number,number];
function matchesAnnotation(a:DiscoveryLearningScene['annotations'][number],box:Box,iou:number) {
  if(a.geometry!=='POINT')return discoveryBoxIou(a.box,box)>=iou;
  const x=(a.box[0]+a.box[2])/2,y=(a.box[1]+a.box[3])/2;
  return box[0]<=x&&box[1]<=y&&box[2]>=x&&box[3]>=y;
}
function intersection(a:Box,b:Box) {return Math.max(0,Math.min(a[2],b[2])-Math.max(a[0],b[0]))*Math.max(0,Math.min(a[3],b[3])-Math.max(a[1],b[1]));}
export function discoveryBoxIou(a:Box,b:Box) {const i=intersection(a,b);return i/Math.max(.0001,(a[2]-a[0])*(a[3]-a[1])+(b[2]-b[0])*(b[3]-b[1])-i);}
const measured=(tp:number,fp:number,fn:number)=>({truePositives:tp,falsePositives:fp,falseNegatives:fn,
  precision:tp+fp?tp/(tp+fp):0,recall:tp+fn?tp/(tp+fn):0,f2:5*tp+4*fn+fp?5*tp/(5*tp+4*fn+fp):0});

type FalseObject={parent?:FalseObject;scenes:Set<string>;objectIds:Set<string>;rasters:Set<string>};
type FalseFootprint={box:Box;object:FalseObject};
/** A known rejected object is one physical mistake across observations. Other
 * mistakes can be associated only in a retained raster's own pixel frame.
 * Additional detections inside the same scene still count as extra mistakes. */
class FalsePositiveCounter {
  count=0;
  private readonly known=new Map<string,FalseObject>();
  private readonly rasterGrids=new Map<string,Map<string,FalseFootprint[]>>();
  constructor(private readonly minimumIou:number) {}
  private root(object:FalseObject):FalseObject {
    if(object.parent)object.parent=this.root(object.parent);
    return object.parent??object;
  }
  private cells(box:Box) {
    const keys:string[]=[];
    for(let x=Math.floor(box[0]/128);x<Math.ceil(box[2]/128);x++)
      for(let y=Math.floor(box[1]/128);y<Math.ceil(box[3]/128);y++)keys.push(`${x}:${y}`);
    return keys;
  }
  record(scene:DiscoveryLearningScene,localBox:Box,knownObjectId?:string) {
    const box:Box=[localBox[0]+scene.window.column,localBox[1]+scene.window.row,
      localBox[2]+scene.window.column,localBox[3]+scene.window.row];
    const raster=scene.raster.sha256,grid=this.rasterGrids.get(raster)??new Map<string,FalseFootprint[]>();
    this.rasterGrids.set(raster,grid);
    const cells=this.cells(box),nearby=new Set(cells.flatMap(key=>grid.get(key)??[]));
    let spatial:FalseObject|undefined,bestIou=this.minimumIou;
    for(const candidate of nearby) {
      const object=this.root(candidate.object);
      if(knownObjectId&&object.objectIds.size&&!object.objectIds.has(knownObjectId))continue;
      const iou=discoveryBoxIou(candidate.box,box);
      if(iou>=bestIou){bestIou=iou;spatial=object;}
    }
    const known=knownObjectId?this.known.get(knownObjectId):undefined;
    let object=known?this.root(known):spatial;
    if(object&&spatial&&object!==spatial) {
      // Later explicit identity can join anonymous observations. When both
      // clusters occurred in one scene, retain that scene's duplicate penalty.
      const shared=[...spatial.scenes].filter(id=>object!.scenes.has(id)).length;
      this.count+=shared-1;spatial.parent=object;
      for(const id of spatial.scenes)object.scenes.add(id);
      for(const id of spatial.objectIds)object.objectIds.add(id);
      for(const id of spatial.rasters)object.rasters.add(id);
    }
    if(!object){object={scenes:new Set(),objectIds:new Set(),rasters:new Set()};this.count++;}
    if(object.scenes.has(scene.sceneId))this.count++;
    object.scenes.add(scene.sceneId);
    if(knownObjectId){object.objectIds.add(knownObjectId);this.known.set(knownObjectId,object);}
    if(!object.rasters.has(raster)) {
      // Keep one representative per raster to avoid chaining slightly shifted
      // overlaps into a blanket suppression of neighboring objects.
      const footprint={box,object};for(const key of cells){const entries=grid.get(key);if(entries)entries.push(footprint);else grid.set(key,[footprint]);}
      object.rasters.add(raster);
    }
  }
}
export function evaluateDiscoveryReceipt(payloadInput:unknown,receiptInput:unknown) {
  const payload=DiscoveryEvaluationPayloadSchema.parse(payloadInput),receipt=DiscoveryEvaluationReceiptSchema.parse(receiptInput);
  if(receipt.status!=="COMPLETED"||receipt.snapshotSha256!==payload.snapshotSha256||receipt.snapshotId!==payload.snapshot.snapshotId||
    discoveryDigest(payload.snapshot)!==payload.snapshotSha256||receipt.modelSha256!==payload.model.sha256||
    receipt.baselineModelSha256!==payload.baselineModel?.sha256||receipt.baselineEngine!==payload.baselineEngine||receipt.partition!==payload.partition||
    receipt.scoreThreshold!==payload.scoreThreshold||receipt.baselineScoreThreshold!==payload.baselineScoreThreshold||receipt.iouThreshold!==payload.iouThreshold)
    discoveryFail("evaluation_binding","evaluation differs from its frozen sources, thresholds or model");
  const scenes=payload.snapshot.scenes.filter(s=>s.partition===payload.partition),byId=new Map(receipt.scenes.map(s=>[s.sceneId,s]));
  if(byId.size!==receipt.scenes.length||byId.size!==scenes.length)discoveryFail("evaluation_coverage","every held-out scene must be evaluated exactly once");
  const kinds=payload.snapshot.candidateKinds;
  const score=(baseline:boolean)=>{
    const perKind=Object.fromEntries(kinds.map(k=>[k,{tp:new Set<string>(),positive:new Set<string>(),negative:new Set<string>(),falsePositiveLocations:new Set<string>(),fp:new FalsePositiveCounter(payload.iouThreshold),areas:new Set<string>()}]));
    for(const scene of scenes) {
      const result=byId.get(scene.sceneId);
      if(!result||result.sourceSha256!==scene.sourceSha256||result.annotationSha256!==scene.annotationSha256)
        discoveryFail("evaluation_scene_binding","scene predictions do not bind held-out source bytes and annotations");
      if(baseline&&!result.baselinePredictions)discoveryFail("baseline_missing","the incumbent detector needs full-scene baseline evaluation");
      const predictions=(baseline?result.baselinePredictions??[]:result.predictions).filter(p=>p.score>=(baseline?payload.baselineScoreThreshold:payload.scoreThreshold)).sort((a,b)=>b.score-a.score);
      const matched=new Set<string>();
      for(const a of scene.annotations)if(a.presence&&perKind[a.kind]) {perKind[a.kind]!.positive.add(a.objectId);perKind[a.kind]!.areas.add(scene.spatialGroup);}
      for(const a of scene.annotations)if(!a.presence&&perKind[a.kind])perKind[a.kind]!.negative.add(a.objectId);
      for(const p of predictions) {
        if(p.box[2]>scene.window.width||p.box[3]>scene.window.height)discoveryFail("evaluation_box","prediction is outside its scene");
        const group=perKind[p.kind];if(!group)continue;
        const match=scene.annotations.filter(a=>a.presence&&a.kind===p.kind&&!matched.has(a.objectId)&&matchesAnnotation(a,p.box,payload.iouThreshold))
          .sort((a,b)=>discoveryBoxIou(b.box,p.box)-discoveryBoxIou(a.box,p.box))[0];
        if(match) {matched.add(match.objectId);group.tp.add(match.objectId);}
        {
          for(const a of scene.annotations)if(!a.presence&&a.kind===p.kind&&matchesAnnotation(a,p.box,payload.iouThreshold))group.falsePositiveLocations.add(a.objectId);
          const rejected=scene.annotations.filter(a=>!a.presence&&a.kind===p.kind&&matchesAnnotation(a,p.box,payload.iouThreshold))
            .sort((a,b)=>discoveryBoxIou(b.box,p.box)-discoveryBoxIou(a.box,p.box))[0];
          if(rejected||!match&&(scene.fullyReviewed||scene.reviewedRegions.some(r=>contains(r,p.box))))group.fp.record(scene,p.box,rejected?.objectId);
        }
        // Unknown background is neither a negative label nor evidence of precision.
      }
    }
    const byKind=Object.fromEntries(Object.entries(perKind).map(([kind,v])=>[kind,{...measured(v.tp.size,v.fp.count,v.positive.size-v.tp.size),positiveObjects:v.positive.size,negativeObjects:v.negative.size,
      negativeSpecificity:v.negative.size?1-v.falsePositiveLocations.size/v.negative.size:1,areas:v.areas.size}]));
    // Context recall uses frozen object labels. Background precision remains reported by kind,
    // because unlabeled background cannot be assigned an object-specific geological context.
    const contexts=new Map<string,{positive:Set<string>;tp:Set<string>}>();
    for(const [kind,group] of Object.entries(perKind))for(const objectId of group.positive) {
      const recorded=payload.snapshot.contextsByObject?.[objectId];
      for(const context of recorded?.length?recorded:["UNKNOWN"]) {
        const key=`${kind}:${context}`,entry=contexts.get(key)??{positive:new Set<string>(),tp:new Set<string>()};
        entry.positive.add(objectId);if(group.tp.has(objectId))entry.tp.add(objectId);contexts.set(key,entry);
      }
    }
    const byContext=Object.fromEntries([...contexts].map(([context,group])=>[context,{positiveObjects:group.positive.size,
      truePositives:group.tp.size,falseNegatives:group.positive.size-group.tp.size,recall:group.positive.size?group.tp.size/group.positive.size:0}]));
    const all=Object.values(perKind);return {overall:measured(all.reduce((n,g)=>n+g.tp.size,0),all.reduce((n,g)=>n+g.fp.count,0),all.reduce((n,g)=>n+g.positive.size-g.tp.size,0)),byKind,byContext};
  };
  const current=score(false),baseline=score(true),reasons:string[]=[];
  if(payload.partition!=="TEST")reasons.push("TEST_PARTITION_REQUIRED");
  for(const kind of kinds) {
    const m=current.byKind[kind]!;
    if(m.positiveObjects<100||m.areas<5)reasons.push(`${kind}_INSUFFICIENT_HELD_OUT_COVERAGE`);
    if(scenes.some(s=>!s.fullyReviewed)&&m.negativeObjects<50)reasons.push(`${kind}_INSUFFICIENT_HELD_OUT_NEGATIVES`);
    if(scenes.some(s=>!s.fullyReviewed)&&m.negativeSpecificity<.8)reasons.push(`${kind}_NEGATIVE_SPECIFICITY_BELOW_80_PERCENT`);
    if(m.recall<.85)reasons.push(`${kind}_RECALL_BELOW_85_PERCENT`);
    if(m.precision<.6)reasons.push(`${kind}_PRECISION_BELOW_60_PERCENT`);
    if(m.recall<(baseline.byKind[kind]?.recall??0))reasons.push(`${kind}_RECALL_REGRESSION`);
    if(m.f2<(baseline.byKind[kind]?.f2??0))reasons.push(`${kind}_F2_REGRESSION`);
  }
  if(current.overall.f2<=baseline.overall.f2)reasons.push("F2_NOT_IMPROVED");
  if(current.overall.recall<baseline.overall.recall)reasons.push("OVERALL_RECALL_REGRESSION");
  return {metrics:{current,baseline,sceneCount:scenes.length},gatePassed:reasons.length===0,reasonCodes:reasons};
}
function contains(region:Box,box:Box) {return region[0]<=box[0]&&region[1]<=box[1]&&region[2]>=box[2]&&region[3]>=box[3];}
export function learningSceneCounts(scenes:DiscoveryLearningScene[]) {
  const positives=new Set<string>(),negatives=new Set<string>(),areas=new Set<string>();
  for(const scene of scenes.filter(s=>s.partition==="TRAIN")) {
    for(const a of scene.annotations)(a.presence?positives:negatives).add(a.objectId);
    if(scene.fullyReviewed&&!scene.annotations.some(a=>a.presence))negatives.add(`scene:${scene.sceneId}`);
    if(scene.annotations.length||scene.fullyReviewed)areas.add(scene.spatialGroup);
  }
  return {positives:positives.size,negatives:negatives.size,trainingAreas:areas.size};
}

export type DiscoveryLearningEvidenceCounts=Record<"BOULDER"|"LOW_CLIFF",Record<"TRAIN"|"VALIDATION"|"TEST",{
  positiveObjects:number;negativeObjects:number;geographicAreas:number;
}>>;

/** Count the independently partitioned, usable model evidence. Object labels
 * are deduplicated inside each class/partition; fully reviewed source windows
 * also contribute one background negative for a class with no positive label.
 */
export function learningEvidenceCounts(scenes:DiscoveryLearningScene[]):DiscoveryLearningEvidenceCounts {
  const result={} as DiscoveryLearningEvidenceCounts;
  for(const kind of ["BOULDER","LOW_CLIFF"] as const) {
    result[kind]={} as DiscoveryLearningEvidenceCounts[typeof kind];
    for(const partition of ["TRAIN","VALIDATION","TEST"] as const) {
      const positives=new Set<string>(),negatives=new Set<string>(),areas=new Set<string>();
      for(const scene of scenes.filter(item=>item.partition===partition)) {
        const annotations=scene.annotations.filter(annotation=>annotation.kind===kind);
        for(const annotation of annotations)(annotation.presence?positives:negatives).add(annotation.objectId);
        if(scene.fullyReviewed&&!annotations.some(annotation=>annotation.presence))negatives.add(`scene:${scene.sceneId}`);
        if(annotations.length||scene.fullyReviewed)areas.add(scene.spatialGroup);
      }
      result[kind][partition]={positiveObjects:positives.size,negativeObjects:negatives.size,geographicAreas:areas.size};
    }
  }
  return result;
}
