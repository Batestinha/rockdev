import {ScannerDetectorSelectionV1Schema} from './scanner-detectors.js';
import { z } from "zod";
import { IsoDateTimeSchema, Sha256Schema, UuidSchema } from "./common.js";
import { GeomorphicContextKindSchema } from "./rockdev-geology.js";
import {RockdevGeoJsonPolygonSchema,RockdevGeoJsonMultiPolygonSchema} from './rockdev-map.js';
import {ScanPolicyMaskSchema} from './rockdev-scanning-plan.js';

/** Artifacts are resolved underneath the worker's managed data root, never as caller paths. */
export const DiscoveryArtifactKeySchema = z.string().min(1).max(400)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/u)
  .refine(value => value.split("/").every(part => part !== "" && part !== "." && part !== ".."), "artifact key contains an unsafe segment");
export const DiscoveryArtifactSchema = z.object({
  key: DiscoveryArtifactKeySchema, sha256: Sha256Schema,
  byteSize: z.number().int().positive().max(2 * 1024 ** 3),
  mediaType: z.string().min(1).max(100),
}).strict();
export type DiscoveryArtifact = z.infer<typeof DiscoveryArtifactSchema>;
export const DiscoveryLearnedKindSchema = z.enum(["BOULDER"]);
// Immutable model headers retain their original class labels. They are not
// current candidate kinds; the worker projects both historical heads to boulders.
const RetainedModelKindSchema=z.enum(['BOULDER','LOW_CLIFF']);
export const DiscoveryModalitySchema = z.enum(["LIDAR", "VISUAL"]);
export const DiscoveryPixelBoxSchema = z.tuple([
  z.number().finite().nonnegative(), z.number().finite().nonnegative(),
  z.number().finite().positive(), z.number().finite().positive(),
]).refine(([left, top, right, bottom]) => right > left && bottom > top, "box must have positive extent");
export const DiscoveryMetricBoundsSchema = z.tuple([
  z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite(),
]).refine(([w, s, e, n]) => e > w && n > s, "bounds must have positive extent");
const NativeCrsSchema = z.enum(["EPSG:3763", "EPSG:5014", "EPSG:5015", "EPSG:5016"]);
export const DiscoverySourceAssetSchema = z.object({
  fileName: z.string().min(1).max(180).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u),
  sha256: Sha256Schema, byteSize: z.number().int().positive().max(2 * 1024 ** 3),
  metricBounds: DiscoveryMetricBoundsSchema,
  downloadUrl: z.string().url().optional(), acquisitionObjectKey: DiscoveryArtifactKeySchema.optional(),
}).strict().superRefine((asset, ctx) => {
  if (asset.acquisitionObjectKey && asset.acquisitionObjectKey !== `sha256/${asset.sha256.slice(0, 2)}/${asset.sha256}`)
    ctx.addIssue({ code: "custom", path: ["acquisitionObjectKey"], message: "acquired object key must bind its checksum" });
});
export const DiscoveryRasterSourceSchema = z.object({
  // Omitted on historical raster manifests. For LAZ, resolutionMetres records
  // nominal point spacing for legacy coverage readers, never a raster grid.
  format:z.literal('LAS_LAZ').optional(),
  pointCloud:z.object({pointCount:z.number().int().positive().safe(),pointFormat:z.literal(8),lasVersion:z.literal('1.4'),compressed:z.literal(true)}).strict().optional(),
  sourceId: z.string().min(1).max(200), sourceVersion: z.string().min(1).max(200),
  nativeCrs: NativeCrsSchema, resolutionMetres: z.number().positive().max(30),
  verticalDatum: z.string().min(1).max(200).optional(),
  acquiredAt: IsoDateTimeSchema.nullable().optional(),
  license: z.string().min(1).max(500), attribution: z.string().min(1).max(1000),
  analysisAllowed: z.literal(true),
  assets: z.array(DiscoverySourceAssetSchema).min(1).max(200),
  access: z.object({fileName:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u),sha256:Sha256Schema,byteSize:z.number().int().positive().max(64*1024**2)}).strict().optional(),
}).strict();
export const DiscoveryRasterPreparationSchema = z.object({
  source: DiscoveryRasterSourceSchema,
  cell: z.object({bounds:DiscoveryMetricBoundsSchema,haloMetres:z.number().nonnegative().max(2048)}).strict(),
  sourceManifestSha256: Sha256Schema,
  settlementSnapshotId:z.string().min(1).max(200).optional(),
  settlementMask:z.union([RockdevGeoJsonPolygonSchema,RockdevGeoJsonMultiPolygonSchema]).optional(),
  scanPolicyMask:ScanPolicyMaskSchema.optional(),
}).strict();
export const DiscoveryModelArtifactSchema = DiscoveryArtifactSchema.extend({
  architecture: z.enum(["TERRAIN_FCN_V1", "MOBILENET_FRCNN_V1"]),
  modelVersion: z.string().min(1).max(200), snapshotSha256: Sha256Schema,
  candidateKinds: z.array(RetainedModelKindSchema).min(1).max(2),
}).strict();
export type DiscoveryModelArtifact = z.infer<typeof DiscoveryModelArtifactSchema>;
export const DiscoveryScanPayloadSchema = z.object({
  detectors:ScannerDetectorSelectionV1Schema.optional(),
  preferredEvidenceKeys:z.array(z.string().min(1).max(255)).max(1000).optional(),
  terrain: DiscoveryRasterPreparationSchema.optional(), imagery: DiscoveryRasterPreparationSchema.optional(),
  configuration: z.record(z.union([z.number().finite(),z.boolean(),z.string().max(200)])).default({}),
  models: z.object({lidar:DiscoveryModelArtifactSchema.optional(),visual:DiscoveryModelArtifactSchema.optional()}).strict().optional(),
}).strict().superRefine((value,ctx)=>{
  if(!value.terrain&&!value.imagery)ctx.addIssue({code:'custom',message:'scan needs an independently usable source'});
  const preparation=value.terrain;
  if(value.detectors&&(value.configuration.engine!=='POINT_CLOUD_V1'||value.configuration.pointPolicy!==value.detectors.policy))ctx.addIssue({code:'custom',message:'Modular detectors require the native point engine and the matching issued policy'});
  if(value.configuration.engine==='POINT_CLOUD_V1'||preparation?.source.format==='LAS_LAZ'){
    if(preparation?.source.format!=='LAS_LAZ'||!preparation.source.pointCloud||preparation.scanPolicyMask?.version!=='mandatory-exclusion-v2'||
      value.configuration.engine!=='POINT_CLOUD_V1'||value.models?.lidar||value.models?.visual||value.imagery)
      ctx.addIssue({code:'custom',message:'Point-cloud scans require raw LAZ, a verified mandatory mask and the point-cloud engine; raster models and fallback are forbidden'});
  }
});
export type DiscoveryScanPayload = z.infer<typeof DiscoveryScanPayloadSchema>;

export const DiscoveryLearningAnnotationSchema = z.object({
  observationId: UuidSchema, objectId: UuidSchema, revision: z.number().int().nonnegative(),
  kind: DiscoveryLearnedKindSchema, presence: z.boolean(), box: DiscoveryPixelBoxSchema,
  // A located place proves presence, not an object extent. Optional fields keep
  // historical annotation hashes unchanged.
  geometry:z.enum(['BOX','POINT']).optional(),
  origin:z.enum(['SOURCE_REVIEW','PLACE_FEEDBACK']).optional(),
}).strict();
export const DiscoveryLearningSceneSchema = z.object({
  sceneId: z.string().min(1).max(200), areaId: z.string().min(1).max(200),
  spatialGroup: z.string().min(1).max(200), partition: z.enum(["TRAIN", "VALIDATION", "TEST"]),
  modality: DiscoveryModalitySchema, sourceId: z.string().min(1).max(200), sourceSha256: Sha256Schema,
  annotationSha256: Sha256Schema, raster: DiscoveryArtifactSchema,
  window: z.object({column:z.number().int().nonnegative(),row:z.number().int().nonnegative(),width:z.number().int().min(16).max(1024),height:z.number().int().min(16).max(1024)}).strict(),
  fullyReviewed: z.boolean(), reviewedRegions: z.array(DiscoveryPixelBoxSchema).max(2000).default([]),
  annotations: z.array(DiscoveryLearningAnnotationSchema).max(2000),
}).strict().superRefine((scene,ctx)=>{
  for (const [index,box] of [...scene.annotations.map(item=>item.box),...scene.reviewedRegions].entries()) {
    if(box[2]>scene.window.width||box[3]>scene.window.height)ctx.addIssue({code:"custom",path:["annotations",index],message:"annotation exceeds its window"});
  }
  if(scene.fullyReviewed&&scene.annotations.some(a=>a.geometry==='POINT'||a.origin==='PLACE_FEEDBACK'))
    ctx.addIssue({code:'custom',path:['fullyReviewed'],message:'Review automatic feedback against the source before declaring the whole window reviewed'});
});
export type DiscoveryLearningScene = z.infer<typeof DiscoveryLearningSceneSchema>;

/** Preserve all snapshot evidence, but train only where an active class has reviewed coverage. */
export function isDiscoveryTrainingScene(
  scene: DiscoveryLearningScene,
  candidateKinds: ReadonlyArray<z.infer<typeof DiscoveryLearnedKindSchema>>,
): boolean {
  if (scene.partition !== "TRAIN") return false;
  return scene.fullyReviewed || scene.reviewedRegions.length > 0 ||
    scene.annotations.some(annotation => candidateKinds.includes(annotation.kind));
}

export const DiscoveryTrainingSnapshotSchema = z.object({
  schemaVersion: z.literal(1), contract:z.literal("topomare.rockdev.discovery-training-snapshot.v1"),
  snapshotId: UuidSchema, cutoffAt: IsoDateTimeSchema,
  modality: DiscoveryModalitySchema, candidateKinds:z.array(DiscoveryLearnedKindSchema).min(1).max(2),
  scenes:z.array(DiscoveryLearningSceneSchema).min(1).max(2000),
  contextsByObject:z.record(UuidSchema,z.array(GeomorphicContextKindSchema).max(9)).optional(),
}).strict().superRefine((snapshot,ctx)=>{
  const groups=new Map<string,string>(),objects=new Map<string,string>(),sceneIds=new Set<string>();
  for (const [index,scene] of snapshot.scenes.entries()) {
    if(scene.modality!==snapshot.modality)ctx.addIssue({code:"custom",path:["scenes",index,"modality"],message:"scene modality differs from snapshot"});
    if(sceneIds.has(scene.sceneId))ctx.addIssue({code:"custom",path:["scenes",index,"sceneId"],message:"duplicate scene"});
    sceneIds.add(scene.sceneId);
    if(groups.has(scene.spatialGroup)&&groups.get(scene.spatialGroup)!==scene.partition)ctx.addIssue({code:"custom",path:["scenes",index,"partition"],message:"spatial group crosses partitions"});
    groups.set(scene.spatialGroup,scene.partition);
    for(const a of scene.annotations) {
      if(objects.has(a.objectId)&&objects.get(a.objectId)!==scene.partition)ctx.addIssue({code:"custom",path:["scenes",index,"annotations"],message:"physical object crosses partitions"});
      objects.set(a.objectId,scene.partition);
    }
  }
});
export type DiscoveryTrainingSnapshot = z.infer<typeof DiscoveryTrainingSnapshotSchema>;
/** Retained job bytes keep their original labels and hashes. New snapshots use
 * DiscoveryTrainingSnapshotSchema; consumers decode history explicitly. */
const RetainedLearningSceneSchema=DiscoveryLearningSceneSchema.innerType().extend({
  annotations:z.array(DiscoveryLearningAnnotationSchema.extend({kind:RetainedModelKindSchema})).max(2000),
}).superRefine((scene,ctx)=>{
  const checked=DiscoveryLearningSceneSchema.safeParse({...scene,annotations:scene.annotations.map(a=>({...a,kind:'BOULDER'}))});
  if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);
});
export const RetainedDiscoveryTrainingSnapshotSchema=DiscoveryTrainingSnapshotSchema.innerType().extend({
  candidateKinds:z.array(RetainedModelKindSchema).min(1).max(2),scenes:z.array(RetainedLearningSceneSchema).min(1).max(2000),
}).superRefine((snapshot,ctx)=>{
  const checked=DiscoveryTrainingSnapshotSchema.safeParse({...snapshot,candidateKinds:['BOULDER'],scenes:snapshot.scenes.map(scene=>
    ({...scene,annotations:scene.annotations.map(a=>({...a,kind:'BOULDER'}))}))});
  if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);
});
export function currentDiscoveryTrainingSnapshot(raw:unknown):DiscoveryTrainingSnapshot{
  const snapshot=RetainedDiscoveryTrainingSnapshotSchema.parse(raw);
  return DiscoveryTrainingSnapshotSchema.parse({...snapshot,candidateKinds:['BOULDER'],scenes:snapshot.scenes.map(scene=>
    ({...scene,annotations:scene.annotations.map(a=>({...a,kind:'BOULDER'}))}))});
}
const RetainedAnnotationsSchema=z.object({fullyReviewed:z.boolean(),reviewedRegions:z.array(DiscoveryPixelBoxSchema).default([]),
  annotations:z.array(DiscoveryLearningAnnotationSchema.extend({kind:RetainedModelKindSchema})).max(2000)}).strict();
export function currentDiscoveryAnnotations(raw:unknown){
  const value=RetainedAnnotationsSchema.parse(raw);
  return {...value,annotations:value.annotations.map(a=>({...a,kind:'BOULDER' as const}))};
}
export const DiscoveryTrainingPayloadSchema = z.object({
  snapshot:DiscoveryTrainingSnapshotSchema,snapshotSha256:Sha256Schema,
  baseModel:DiscoveryModelArtifactSchema.optional(),
  configuration:z.object({epochs:z.number().int().min(1).max(200).default(20),learningRate:z.number().positive().max(.1).default(.001),seed:z.number().int().nonnegative().max(0xffffffff),maxSeconds:z.number().int().min(10).max(900).default(840),maxStepsPerRun:z.number().int().min(1).max(10000).default(500)}).strict(),
}).strict();
export type DiscoveryTrainingPayload = z.infer<typeof DiscoveryTrainingPayloadSchema>;
export const DiscoveryEvaluationPayloadSchema = z.object({
  snapshot:DiscoveryTrainingSnapshotSchema,snapshotSha256:Sha256Schema,
  model:DiscoveryModelArtifactSchema, baselineModel:DiscoveryModelArtifactSchema.optional(),
  baselineEngine:z.enum(["GEOMETRY","OWL_VIT"]).optional(),
  partition:z.enum(["VALIDATION","TEST"]).default("TEST"),
  scoreThreshold:z.number().min(0).max(1).default(.35),iouThreshold:z.number().positive().max(1).default(.5),
  baselineScoreThreshold:z.number().min(0).max(1).default(.35),
  maxSeconds:z.number().int().min(10).max(900).default(840),
}).strict().superRefine((value,context)=>{
  if(Boolean(value.baselineModel)===Boolean(value.baselineEngine))context.addIssue({code:"custom",message:"evaluation needs exactly one retained model or bootstrap baseline"});
  if(value.baselineEngine&&(value.snapshot.modality==="LIDAR"?value.baselineEngine!=="GEOMETRY":value.baselineEngine!=="OWL_VIT"))context.addIssue({code:"custom",path:["baselineEngine"],message:"baseline differs from the evaluated modality"});
});
export type DiscoveryEvaluationPayload = z.infer<typeof DiscoveryEvaluationPayloadSchema>;
export const RetainedDiscoveryTrainingPayloadSchema=DiscoveryTrainingPayloadSchema.extend({snapshot:RetainedDiscoveryTrainingSnapshotSchema});
export const RetainedDiscoveryEvaluationPayloadSchema=DiscoveryEvaluationPayloadSchema.innerType().extend({snapshot:RetainedDiscoveryTrainingSnapshotSchema})
  .superRefine((value,ctx)=>{
    const checked=DiscoveryEvaluationPayloadSchema.safeParse({...value,snapshot:currentDiscoveryTrainingSnapshot(value.snapshot)});
    if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);
  });
export const DiscoveryObjectPredictionSchema=z.object({kind:DiscoveryLearnedKindSchema,box:DiscoveryPixelBoxSchema,score:z.number().min(0).max(1)}).strict();
export const DiscoveryScenePredictionsSchema=z.object({sceneId:z.string().min(1).max(200),sourceSha256:Sha256Schema,annotationSha256:Sha256Schema,predictions:z.array(DiscoveryObjectPredictionSchema).max(2000),baselinePredictions:z.array(DiscoveryObjectPredictionSchema).max(2000).optional()}).strict();
export const DiscoveryResourceUsageSchema=z.object({wallSeconds:z.number().nonnegative(),peakRssMiB:z.number().nonnegative(),cpuThreads:z.literal(1)}).strict();
export const DiscoveryTrainingReceiptSchema=z.object({
  schemaVersion:z.literal(1),contract:z.literal("topomare.rockdev.discovery-training-receipt.v1"),
  snapshotId:UuidSchema,snapshotSha256:Sha256Schema,modality:DiscoveryModalitySchema,
  status:z.enum(["CHECKPOINT","COMPLETED"]),checkpoint:DiscoveryArtifactSchema,model:DiscoveryModelArtifactSchema.optional(),
  completedEpochs:z.number().int().nonnegative(),optimizerSteps:z.number().int().nonnegative(),
  initialParameterSha256:Sha256Schema,parameterSha256:Sha256Schema,
  trainingSceneIds:z.array(z.string().min(1).max(200)).max(2000),
  trainingLoss:z.number().finite().nonnegative().nullable(),
  trainerSha256:Sha256Schema,imageDigest:z.string().regex(/^sha256:[a-f0-9]{64}$/u),resources:DiscoveryResourceUsageSchema,
}).strict().refine(v=>(v.status==="COMPLETED")===Boolean(v.model),"completed training must publish a model");
export const DiscoveryEvaluationReceiptSchema=z.object({
  schemaVersion:z.literal(1),contract:z.literal("topomare.rockdev.discovery-evaluation-receipt.v1"),
  snapshotId:UuidSchema,snapshotSha256:Sha256Schema,modelSha256:Sha256Schema,baselineModelSha256:Sha256Schema.optional(),
  baselineEngine:z.enum(["GEOMETRY","OWL_VIT"]).optional(),
  partition:z.enum(["VALIDATION","TEST"]),scoreThreshold:z.number().min(0).max(1),iouThreshold:z.number().positive().max(1),
  baselineScoreThreshold:z.number().min(0).max(1),
  status:z.enum(["CHECKPOINT","COMPLETED"]),checkpoint:DiscoveryArtifactSchema,
  scenes:z.array(DiscoveryScenePredictionsSchema).max(2000),
  evaluatorSha256:Sha256Schema,imageDigest:z.string().regex(/^sha256:[a-f0-9]{64}$/u),resources:DiscoveryResourceUsageSchema,
}).strict();
