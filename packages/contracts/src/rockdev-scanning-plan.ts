import {z} from 'zod';
import {IsoDateTimeSchema,Sha256Schema,UuidSchema} from './common.js';
import {RockdevGeoJsonAreaSchema} from './rockdev-map.js';
import {PriorityCellSchema,PriorityRuleConditionSchema,PriorityRuleSchema} from './rockdev-discovery-priority.js';

const Point=z.tuple([z.number().min(-180).max(180),z.number().min(-85).max(85)]);
export const ScanningConditionSchema=z.union([PriorityRuleConditionSchema,
  z.object({kind:z.literal('BOUNDARY'),snapshotId:UuidSchema,name:z.string().trim().min(1).max(160)}).strict()]);
export const ScanningSelectorSchema=z.union([
  z.object({kind:z.literal('REMAINING')}).strict(),
  z.object({kind:z.literal('CONDITIONS'),match:z.enum(['ALL','ANY']),conditions:z.array(ScanningConditionSchema).min(1).max(16)}).strict(),
]);
export const ScanningStageSchema=z.object({
  id:UuidSchema,parentId:UuidSchema.nullable(),name:z.string().trim().min(1).max(120),
  kind:z.enum(['GROUP','STAGE']),enabled:z.boolean(),pauseAfterCompletion:z.boolean().default(true),
  selector:ScanningSelectorSchema.optional(),rules:z.array(PriorityRuleSchema).max(24).default([]),
  outward:z.boolean().default(false),
}).strict();
export const ScanningPlanSchema=z.object({
  schemaVersion:z.literal(1),name:z.string().trim().min(1).max(120),
  manual:z.object({pauseAfterCompletion:z.boolean().default(true),afterStageId:UuidSchema.nullable().optional()}).strict(),
  origin:Point,bandMetres:z.number().int().min(512).max(100000).default(8000),
  stages:z.array(ScanningStageSchema).min(1).max(48),
  requiredModalities:z.array(z.enum(['LIDAR','VISUAL'])).min(1).max(2),
}).strict().superRefine((plan,ctx)=>{
  const ids=new Map(plan.stages.map(s=>[s.id,s]));
  if(ids.size!==plan.stages.length)ctx.addIssue({code:'custom',message:'Stage IDs must be unique'});
  if(new Set(plan.requiredModalities).size!==plan.requiredModalities.length)ctx.addIssue({code:'custom',message:'Modalities must be unique'});
  if(plan.manual.afterStageId&&!plan.stages.some(s=>s.id===plan.manual.afterStageId&&s.parentId===null))
    ctx.addIssue({code:'custom',path:['manual','afterStageId'],message:'Place manual selections after a top level stage or group'});
  for(const [index,stage] of plan.stages.entries()){
    if((stage.kind==='STAGE')!==Boolean(stage.selector))
      ctx.addIssue({code:'custom',path:['stages',index,'selector'],message:'Leaf stages need a selector; groups only contain stages'});
    if(stage.kind==='GROUP'&&stage.rules.length)ctx.addIssue({code:'custom',message:'Priority rules belong to leaf stages'});
    const seen=new Set([stage.id]);let parent=stage.parentId;
    while(parent){
      const item=ids.get(parent);
      if(!item||item.kind!=='GROUP'||seen.has(parent)||seen.size>=8){
        ctx.addIssue({code:'custom',path:['stages',index,'parentId'],message:'Choose a group without a cycle, with at most eight levels'});break;
      }
      seen.add(parent);parent=item.parentId;
    }
    for(const condition of stage.selector?.kind==='CONDITIONS'?stage.selector.conditions:[]){
      if(condition.kind==='DISTANCE'&&condition.reference==='POINT'&&!condition.point)
        ctx.addIssue({code:'custom',message:'Choose the distance reference point'});
      if(condition.kind==='TERRAIN'&&condition.maximum<condition.minimum)
        ctx.addIssue({code:'custom',message:'Terrain maximum must be at least minimum'});
    }
  }
});
export type ScanningPlan=z.infer<typeof ScanningPlanSchema>;
export type ScanningStage=z.infer<typeof ScanningStageSchema>;
export type ScanningCondition=z.infer<typeof ScanningConditionSchema>;
export const ScanningPlanPreviewRequestSchema=z.object({
  requestId:UuidSchema,expectedRevision:z.number().int().nonnegative(),plan:ScanningPlanSchema,
}).strict();
export const ScanningPlanApplyRequestSchema=z.object({
  requestId:UuidSchema,expectedRevision:z.number().int().nonnegative(),previewRevision:z.number().int().positive(),
  previewSha256:Sha256Schema,
}).strict();
export const ScanningResumeRequestSchema=z.object({requestId:UuidSchema,expectedGeneration:z.number().int().nonnegative()}).strict();
export const ScanningSkipRequestSchema=z.object({
  requestId:UuidSchema,executionId:UuidSchema.optional(),manualRequestId:UuidSchema.optional(),cells:z.array(PriorityCellSchema).min(1),
  reason:z.string().trim().min(10).max(1000),
}).strict().refine(v=>Boolean(v.executionId)!==Boolean(v.manualRequestId),'Choose an automatic execution or a manual batch');
export const ScanningManualRequestSchema=z.object({
  requestId:UuidSchema,cells:z.array(PriorityCellSchema).min(1),
  pauseAfterCompletion:z.boolean().optional(),
  afterStageId:UuidSchema.nullable().optional(),
}).strict();
export const ScanningManualOrderRequestSchema=z.object({
  action:z.literal('REORDER').default('REORDER'),
  requestId:UuidSchema,expectedRevision:z.number().int().positive(),expectedGeneration:z.number().int().nonnegative(),
  order:z.array(z.object({manualRequestId:UuidSchema,afterStageId:UuidSchema.nullable()}).strict()).min(1),
}).strict().refine(v=>new Set(v.order.map(item=>item.manualRequestId)).size===v.order.length,'Choose each manual batch once');
const ManualAmendment={requestId:UuidSchema,manualRequestId:UuidSchema,
  expectedRevision:z.number().int().positive(),expectedGeneration:z.number().int().nonnegative()};
export const ScanningManualAmendRequestSchema=z.discriminatedUnion('action',[
  z.object({...ManualAmendment,action:z.literal('EDIT'),cells:z.array(PriorityCellSchema).min(1),
    pauseAfterCompletion:z.boolean().optional()}).strict(),
  z.object({...ManualAmendment,action:z.literal('REMOVE')}).strict(),
]);
export const ScanningCountsSchema=z.object({
  total:z.number().int().nonnegative(),resolved:z.number().int().nonnegative(),
  scanned:z.number().int().nonnegative(),skipped:z.number().int().nonnegative(),unavailable:z.number().int().nonnegative(),
  blocked:z.number().int().nonnegative(),partial:z.number().int().nonnegative(),excludedSquareMetres:z.number().nonnegative(),
}).strict();
export const ScanningSourceDiagnosticSchema=z.object({
  id:UuidSchema,dataset:z.string(),status:z.enum(['PENDING','IMPORTING','COMPLETE','FAILED','UNAVAILABLE']),
  required:z.boolean(),reason:z.string().nullable(),expectedFeatures:z.number().int().nullable(),
  importedFeatures:z.number().int().nonnegative(),sourceUrl:z.string().url(),sha256:Sha256Schema.nullable(),
}).strict();
export const ScanningNotificationSchema=z.object({
  sequence:z.number().int().positive(),id:UuidSchema,executionId:UuidSchema.nullable(),stageId:UuidSchema.nullable(),
  manualRequestId:UuidSchema.nullable(),name:z.string(),completedAt:IsoDateTimeSchema,counts:ScanningCountsSchema,
  paused:z.boolean(),pauseGeneration:z.number().int().nonnegative(),read:z.boolean(),href:z.string().max(500),
}).strict();
export const ScanningNotificationsSchema=z.object({
  items:z.array(ScanningNotificationSchema).max(50),unread:z.number().int().nonnegative(),
  highWater:z.number().int().nonnegative(),nextBefore:z.number().int().positive().nullable(),
}).strict();
export const ScanPolicyMaskSchema=z.object({
  version:z.enum(['partial-exclusion-v1','mandatory-exclusion-v2']),waterSnapshotId:z.string().max(200).optional(),sha256:Sha256Schema,
  geologySnapshotIds:z.array(z.string().min(1).max(200)).max(32),settlementSnapshotId:z.string().max(200).nullable(),
  components:z.array(z.object({
    kind:z.enum(['URBAN','GEOLOGY','WATER']),geometry:RockdevGeoJsonAreaSchema.optional(),
    coreSquareMetres:z.number().nonnegative(),sourceIds:z.array(z.string().max(200)).max(32),
  }).strict()).min(2).max(3),
  geometry:RockdevGeoJsonAreaSchema.optional(),
  coreSquareMetres:z.number().nonnegative(),excludedCoreSquareMetres:z.number().nonnegative(),
  fullyExcluded:z.boolean(),diagnostics:z.array(z.string().max(200)).max(16),
}).strict().refine(m=>m.excludedCoreSquareMetres<=m.coreSquareMetres+.01,'Excluded area exceeds eligible land')
  .refine(m=>m.components.length===(m.version==='mandatory-exclusion-v2'?3:2)&&
    new Set(m.components.map(c=>c.kind)).size===m.components.length&&m.components.some(c=>c.kind==='URBAN')&&m.components.some(c=>c.kind==='GEOLOGY')&&
    (m.version!=='mandatory-exclusion-v2'||Boolean(m.waterSnapshotId)&&m.components.some(c=>c.kind==='WATER')),'Mask components do not match policy version');
export type ScanPolicyMask=z.infer<typeof ScanPolicyMaskSchema>;
export const ScanPolicyCoverageSchema=z.object({
  maskSha256:Sha256Schema,sourceValidCorePixels:z.number().int().nonnegative(),
  policyExcludedCorePixels:z.number().int().nonnegative(),eligibleValidCorePixels:z.number().int().nonnegative(),
}).strict().refine(v=>v.eligibleValidCorePixels<=v.sourceValidCorePixels,'Eligible pixels cannot exceed source validity');
export const ScanningPlanStatusSchema=z.object({
  schemaVersion:z.literal(1),executionId:UuidSchema.nullable(),revision:z.number().int().nonnegative(),
  manualPauseAfterCompletion:z.boolean().default(true),
  paused:z.boolean(),pauseGeneration:z.number().int().nonnegative(),
  manualOrderGeneration:z.number().int().nonnegative().optional(),
  preview:z.object({
    revision:z.number().int().positive(),plan:ScanningPlanSchema,state:z.enum(['BUILDING','READY','FAILED']),
    total:z.number().int().nonnegative(),evaluated:z.number().int().nonnegative(),assigned:z.number().int().nonnegative(),
    overlaps:z.number().int().nonnegative(),unresolved:z.number().int().nonnegative(),partial:z.number().int().nonnegative(),
    fullyExcluded:z.number().int().nonnegative(),excludedSquareMetres:z.number().nonnegative(),
    sha256:Sha256Schema.nullable(),failure:z.string().nullable(),
  }).strict().nullable(),
  stages:z.array(ScanningCountsSchema.extend({
    unresolved:z.number().int().nonnegative().default(0),
    id:UuidSchema,name:z.string(),kind:z.enum(['GROUP','STAGE']),parentId:UuidSchema.nullable(),ordinal:z.number().int(),
    enabled:z.boolean(),pauseAfterCompletion:z.boolean(),state:z.enum(['WAITING','ACTIVE','COMPLETED']),completedAt:IsoDateTimeSchema.nullable(),
  }).strict()).max(48),
  diagnostics:z.array(ScanningSourceDiagnosticSchema).max(100),
  manualBatches:z.array(ScanningCountsSchema.extend({
    id:UuidSchema,createdAt:IsoDateTimeSchema,completedAt:IsoDateTimeSchema.nullable(),pauseAfterCompletion:z.boolean(),
    afterStageId:UuidSchema.nullable().optional(),queuePosition:z.number().int().nonnegative().optional(),
    withdrawnAt:IsoDateTimeSchema.nullable().optional(),replacementRequestId:UuidSchema.nullable().optional(),
    cells:z.array(PriorityCellSchema.extend({state:z.enum(['PENDING','SCANNED','SKIPPED','UNAVAILABLE','BLOCKED']),reason:z.string().nullable()})).optional(),
  }).strict()),
}).strict();
export type ScanningPlanStatus=z.infer<typeof ScanningPlanStatusSchema>;
export const ScanningCellPreviewSchema=z.object({
  revision:z.number().int().positive(),truncated:z.boolean(),
  cells:z.array(PriorityCellSchema.extend({
    stageId:UuidSchema.nullable(),matches:z.array(UuidSchema).max(48),unknown:z.array(z.string()).max(1200),
    band:z.number().int().nonnegative(),distanceMetres:z.number().nonnegative(),score:z.number().int(),
    geometry:RockdevGeoJsonAreaSchema,center:Point,mask:ScanPolicyMaskSchema,
  }).strict()).max(200),
}).strict();

/** Array order is sibling order. Only enabled leaves participate in ownership. */
export function scanningLeaves(plan:ScanningPlan):ScanningStage[]{
  const leaves:ScanningStage[]=[];
  const walk=(parent:string|null,outward:boolean)=>{
    for(const stage of plan.stages.filter(s=>s.parentId===parent&&s.enabled)){
      if(stage.kind==='GROUP')walk(stage.id,outward||stage.outward);
      else leaves.push({...stage,outward:outward||stage.outward});
    }
  };
  walk(null,false);return leaves;
}
