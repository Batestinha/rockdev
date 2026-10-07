import {z} from 'zod';
import {UuidSchema,IsoDateTimeSchema} from './common.js';
import {RockdevGeoJsonAreaSchema} from './rockdev-map.js';

export const PriorityCellSchema=z.object({x:z.number().int().min(-4000).max(4000),y:z.number().int().min(-4000).max(4000)}).strict();
export const PriorityCellStateSchema=z.enum(['WAITING_DATA','QUEUED','RUNNING','WAITING_PUBLICATION','PUBLISHING','READY','SKIPPED','NO_DATA','NEEDS_ATTENTION']);
export const PriorityCellStatusSchema=z.object({state:PriorityCellStateSchema,reason:z.string().nullable(),retryAt:IsoDateTimeSchema.nullable(),
  published:z.number().int().nonnegative(),publicationTotal:z.number().int().nonnegative()}).strict();
export const PriorityCellsRequestSchema=z.object({requestId:UuidSchema,cells:z.array(PriorityCellSchema).min(1)}).strict();
export const PrioritySelectionGeometrySchema=z.union([
  z.object({point:z.tuple([z.number().min(-180).max(180),z.number().min(-85).max(85)])}).strict(),
  z.object({geometry:RockdevGeoJsonAreaSchema}).strict(),
]);
export const PrioritySelectedCellSchema=PriorityCellSchema.extend({id:z.string(),geometry:RockdevGeoJsonAreaSchema});
export const PrioritySelectionResultSchema=z.object({count:z.number().int().nonnegative(),limit:z.number().int().positive().nullable(),oversized:z.boolean(),
  cells:z.array(PrioritySelectedCellSchema)}).strict();
export const PrioritySelectionPreviewSchema=z.object({pending:z.number().int().nonnegative(),additional:z.number().int().nonnegative(),limit:z.number().int().positive().nullable(),
  canSubmit:z.boolean(),cells:z.array(PriorityCellSchema.extend({status:PriorityCellStatusSchema,needs:z.enum(['DOWNLOAD','SCAN','PUBLICATION','READY','EXCLUDED','ATTENTION'])}))}).strict();
export const PriorityExplanationSchema=z.object({source:z.enum(['MANUAL','RULES','AUTOMATIC']),score:z.number(),
  reasons:z.array(z.string().max(300)).max(32),requestedAt:IsoDateTimeSchema.nullable(),frozen:z.boolean()}).strict();
export type PriorityCell=z.infer<typeof PriorityCellSchema>;
export type PrioritySelectedCell=z.infer<typeof PrioritySelectedCellSchema>;
export type PrioritySelectionGeometry=z.infer<typeof PrioritySelectionGeometrySchema>;
export type PrioritySelectionPreview=z.infer<typeof PrioritySelectionPreviewSchema>;
export type PriorityExplanation=z.infer<typeof PriorityExplanationSchema>;

const fraction=z.number().positive().max(100);
export const PriorityRuleConditionSchema=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('AREA'),name:z.string().min(1).max(160),geometry:RockdevGeoJsonAreaSchema}).strict(),
  z.object({kind:z.literal('ADMIN_AREA'),snapshotId:UuidSchema,featureId:z.string().min(1).max(255),name:z.string().min(1).max(160)}).strict(),
  z.object({kind:z.literal('GEOLOGY'),field:z.enum(['LITHOLOGY','UNIT']),value:z.string().min(1).max(160),minimumPercent:fraction}).strict(),
  z.object({kind:z.literal('DISTANCE'),reference:z.enum(['BOULDERS','POINT']),point:z.tuple([z.number().min(-180).max(180),z.number().min(-85).max(85)]).optional(),metres:z.number().min(0).max(100000)}).strict(),
  z.object({kind:z.literal('DATA_READY'),value:z.boolean()}).strict(),
  z.object({kind:z.literal('COVERAGE'),value:z.enum(['MISSING','OUTDATED','READY'])}).strict(),
  z.object({kind:z.literal('TERRAIN'),metric:z.enum(['SLOPE','ROUGHNESS']),minimum:z.number().min(0).max(10000),maximum:z.number().min(0).max(10000)}).strict(),
]);
export const PriorityRuleSchema=z.object({id:UuidSchema,name:z.string().trim().min(1).max(120),enabled:z.boolean(),
  adjustment:z.number().int().min(-100).max(100),match:z.enum(['ALL','ANY']),conditions:z.array(PriorityRuleConditionSchema).min(1).max(8)}).strict()
  .superRefine((r,c)=>{for(const condition of r.conditions){
    if(condition.kind==='DISTANCE'&&condition.reference==='POINT'&&!condition.point)c.addIssue({code:'custom',message:'Choose the reference point'});
    if(condition.kind==='TERRAIN'&&condition.maximum<condition.minimum)c.addIssue({code:'custom',message:'Maximum must be at least minimum'});
    if(condition.kind==='AREA'&&JSON.stringify(condition.geometry).length>32000)c.addIssue({code:'custom',message:'Choose a simpler boundary'});
  }});
export const PriorityRulesSaveSchema=z.object({requestId:UuidSchema,expectedRevision:z.number().int().nonnegative(),rules:z.array(PriorityRuleSchema).max(24)}).strict()
  .refine(v=>new Set(v.rules.map(r=>r.id)).size===v.rules.length,'Rule IDs must be unique');
export type PriorityRule=z.infer<typeof PriorityRuleSchema>;
export type PriorityRuleCondition=z.infer<typeof PriorityRuleConditionSchema>;
export const GeographicPriorityMetadataSchema=z.object({
  title:z.string().max(200),acquiredAt:IsoDateTimeSchema,mainlandBoundaryId:UuidSchema,bandMetres:z.literal(8000),
  sources:z.array(z.object({name:z.string().max(80),url:z.string().url(),sha256:z.string().regex(/^[a-f0-9]{64}$/),features:z.number().int().nonnegative(),status:z.enum(['COMPLETE','UNAVAILABLE'])}).strict()).max(12),
  phases:z.array(z.object({phase:z.number().int().min(0).max(2),name:z.string().max(120),cells:z.number().int().nonnegative()}).strict()).length(3),
}).strict();
export const PriorityRulesStatusSchema=z.object({currentRevision:z.number().int(),effectiveRevision:z.number().int(),revision:z.number().int(),rules:z.array(PriorityRuleSchema).max(24),
  geography:GeographicPriorityMetadataSchema.extend({id:UuidSchema}).optional(),
  evaluation:z.object({total:z.number().int(),evaluated:z.number().int(),affected:z.number().int(),unknown:z.number().int(),complete:z.boolean(),
    job:z.object({id:UuidSchema,state:z.string(),failureCode:z.string().nullable(),retryAt:IsoDateTimeSchema.nullable()}).nullable()}),
  examples:z.array(PriorityCellSchema.extend({score:z.number(),reasons:z.array(z.string()),unknownRules:z.array(z.string()),geometry:RockdevGeoJsonAreaSchema,center:z.tuple([z.number(),z.number()])})).max(100),
  matches:z.array(z.object({id:UuidSchema,matched:z.number().int(),unknown:z.number().int()})),
}).strict();
export type PriorityRulesStatus=z.infer<typeof PriorityRulesStatusSchema>;
