// Leads: stable geographical hypotheses about climbing terrain, the evidence that supports them, what people
// found there, and how the evidence is read. Evidence and identity are separate: several detectors, imports and
// observations can support one lead, and a lead keeps its identity when its evidence changes.
import {z} from 'zod';
import {IsoDateTimeSchema,Sha256Schema,UuidSchema} from './common.js';

export const LEADS_CONTRACT='topomare.rockdev.leads.v1' as const;
export const LEAD_ASSESSMENT_CONTRACT='topomare.rockdev.lead-assessment.v1' as const;

export const LeadTargetSchema=z.enum(['BOULDER','CLIFF']);
export const LeadScopeSchema=z.enum(['OBJECT','AREA']);
/** ACTIVE: supported by evidence in use. SUPERSEDED: only evidence of replaced datasets, detector versions or
 * switched-off sources is left. REMOVED: taken away on request. MERGED: continues under another identity. */
export const LeadStateSchema=z.enum(['ACTIVE','SUPERSEDED','REMOVED','MERGED']);
export const LeadResolutionSchema=z.enum(['OPEN','CONFIRMED','ALREADY_KNOWN','COMPLETED','BUSTED']);
export const LeadEvidenceKindSchema=z.enum(['DETECTION','IMPORT','REPORT']);
export const LeadEvidenceCurrencySchema=z.enum(['CURRENT','SUPERSEDED','DISABLED','CALIBRATION','REMOVED']);
/** What a visit or an inspection established. Only a resolution closes a lead; none of these does. */
export const LeadFindingDeterminationSchema=z.enum(['PRESENT','ABSENT','INCONCLUSIVE','INACCESSIBLE','PARTIAL','WRONG_TARGET','UNSUITABLE','NOTE']);
export const LeadFindingMethodSchema=z.enum(['FIELD','IMAGERY','TERRAIN','REVIEW','PLACE_STAGE','CATALOG_SOURCE']);
/** The ways a person can have looked. The other methods are written by the system. */
export const LeadHumanMethodSchema=z.enum(['FIELD','IMAGERY','TERRAIN']);
export type LeadTarget=z.infer<typeof LeadTargetSchema>;
export type LeadScope=z.infer<typeof LeadScopeSchema>;
export type LeadState=z.infer<typeof LeadStateSchema>;
export type LeadResolution=z.infer<typeof LeadResolutionSchema>;
export type LeadFindingDetermination=z.infer<typeof LeadFindingDeterminationSchema>;

const Position=z.tuple([z.number().min(-180).max(180),z.number().min(-90).max(90)]);
const Ring=z.array(Position).min(4).max(2000).refine(ring=>{const a=ring[0]!,b=ring.at(-1)!;return a[0]===b[0]&&a[1]===b[1];},'A ring ends where it starts');
export const LeadPointSchema=z.object({type:z.literal('Point'),coordinates:Position}).strict();
/** What a person may draw or import as a lead. */
export const LeadGeometrySchema=z.discriminatedUnion('type',[
  LeadPointSchema,
  z.object({type:z.literal('Polygon'),coordinates:z.array(Ring).min(1).max(32)}).strict(),
  z.object({type:z.literal('MultiPolygon'),coordinates:z.array(z.array(Ring).min(1).max(32)).min(1).max(64)}).strict(),
]);
/** Ground a person draws as searched. */
export const LeadAreaGeometrySchema=z.discriminatedUnion('type',[
  z.object({type:z.literal('Polygon'),coordinates:z.array(Ring).min(1).max(32)}).strict(),
  z.object({type:z.literal('MultiPolygon'),coordinates:z.array(z.array(Ring).min(1).max(32)).min(1).max(64)}).strict(),
]);
/** What the service returns: detector footprints are larger than anything a person draws. */
export const LeadShapeSchema=z.object({type:z.enum(['Point','Polygon','MultiPolygon']),coordinates:z.array(z.unknown())}).strict();
export type LeadGeometry=z.infer<typeof LeadGeometrySchema>;

const Unit=z.number().min(0).max(1);
const Codes=z.array(z.string().min(1).max(80)).max(32);
/** A physical quantity. A value that nothing states is null and says so. */
export const LeadMeasureSchema=z.object({value:z.number().nullable(),status:z.enum(['MEASURED','ESTIMATED','UNKNOWN']),source:z.string().max(120).nullable()}).strict();
export const LeadAssessmentSchema=z.object({
  contract:z.literal(LEAD_ASSESSMENT_CONTRACT),
  algorithm:z.string().min(1).max(64),
  existence:z.object({confidence:Unit.nullable(),basis:z.enum(['FIELD_FINDING','REMOTE_FINDING','DETECTOR','SOURCE','REPORT','NONE']),explanation:Codes}).strict(),
  classification:z.object({target:LeadTargetSchema,scope:LeadScopeSchema,areaType:z.string().max(64).nullable(),contested:z.boolean(),explanation:Codes}).strict(),
  dimensions:z.object({heightMetres:LeadMeasureSchema,areaSquareMetres:LeadMeasureSchema,slopeDegrees:LeadMeasureSchema}).strict(),
  geology:z.object({lithologies:z.array(z.string().max(80)).max(16),coverage:z.string().max(40).nullable(),
    suitability:z.enum(['FAVOURABLE','CONDITIONAL','UNFAVOURABLE','UNKNOWN']),explanation:Codes}).strict(),
  climbability:z.object({value:Unit.nullable(),explanation:Codes}).strict(),
  accessibility:z.object({value:Unit.nullable(),explanation:Codes}).strict(),
  novelty:z.object({value:Unit.nullable(),nearestKnownPlaceMetres:z.number().nonnegative().nullable(),explanation:Codes}).strict(),
  evidence:z.object({total:z.number().int().nonnegative(),current:z.number().int().nonnegative(),sources:z.array(z.string().max(80)).max(32),
    independentSources:z.number().int().nonnegative(),humanFindings:z.number().int().nonnegative(),uncertainty:Unit,explanation:Codes}).strict(),
  /** `potential` is how promising the terrain is if it is there; `default` weighs it by how much is actually known. */
  ranking:z.object({potential:Unit.nullable(),default:Unit.nullable(),assumed:Codes,explanation:Codes}).strict(),
  /** Every dimension this assessment could not tell, by name. */
  unknown:z.array(z.enum(['existence','height','area','slope','geology','climbability','accessibility','novelty','position'])),
}).strict();
export type LeadAssessment=z.infer<typeof LeadAssessmentSchema>;
export type LeadMeasure=z.infer<typeof LeadMeasureSchema>;

export const LeadSummarySchema=z.object({
  id:UuidSchema,revision:z.number().int().positive(),
  target:LeadTargetSchema,scope:LeadScopeSchema,areaType:z.string().nullable(),
  state:LeadStateSchema,resolution:LeadResolutionSchema,placeId:z.string().nullable(),
  location:LeadPointSchema,geometry:LeadShapeSchema.optional(),uncertaintyMetres:z.number().nonnegative().nullable(),
  label:z.string().nullable(),sources:z.array(z.string()),
  evidenceCount:z.number().int().nonnegative(),currentEvidenceCount:z.number().int().nonnegative(),
  findingCount:z.number().int().nonnegative(),lastFinding:LeadFindingDeterminationSchema.nullable(),lastFindingAt:IsoDateTimeSchema.nullable(),
  discoveryCount:z.number().int().nonnegative(),
  /** Ground people recorded as searched. Share and area are null until someone records any: unknown, never zero.
   * Discoveries say nothing about it. */
  searched:z.object({share:Unit.nullable(),squareMetres:z.number().nonnegative().nullable(),patches:z.number().int().nonnegative()}).strict(),
  /** Counts up each time the lead is opened again. */
  explorationRevision:z.number().int().positive(),
  excluded:z.boolean(),exclusionReasons:z.array(z.string()),
  confidence:z.number().nullable(),heightMetres:z.number().nullable(),areaSquareMetres:z.number().nullable(),
  potential:z.number().nullable(),accessibility:z.number().nullable(),uncertainty:z.number().nullable(),rank:z.number().nullable(),
  nearestPlaceMetres:z.number().nullable(),distanceMetres:z.number().nonnegative().optional(),
  createdAt:IsoDateTimeSchema,updatedAt:IsoDateTimeSchema,
  /** The discovery object this lead was migrated from, for links and screens that still name it. */
  legacyObjectId:UuidSchema.nullable(),
}).strict();
export type LeadSummary=z.infer<typeof LeadSummarySchema>;

export const LeadSortSchema=z.enum(['DEFAULT','CONFIDENCE','DISTANCE','HEIGHT','AREA','POTENTIAL','ACCESSIBILITY','UNCERTAINTY','NEWEST']);
const Flag=z.enum(['true','false']).transform(value=>value==='true');
const Csv=<T extends z.ZodTypeAny>(item:T)=>z.string().max(600).transform(value=>value.split(',').filter(Boolean)).pipe(z.array(item).max(16));
/** Query string of a viewport read. Busted leads, excluded leads and leads that are no longer open are each asked
 * for by name; none comes back by default. */
export const LeadQuerySchema=z.object({
  west:z.coerce.number().min(-180).max(180),south:z.coerce.number().min(-90).max(90),
  east:z.coerce.number().min(-180).max(180),north:z.coerce.number().min(-90).max(90),
  target:LeadTargetSchema.optional(),scope:LeadScopeSchema.optional(),
  sources:Csv(z.string().regex(/^[A-Za-z][A-Za-z0-9_.:-]{1,80}$/u)).optional(),
  areaTypes:Csv(z.string().regex(/^[A-Z_]{2,40}$/u)).optional(),
  minimumConfidence:z.coerce.number().min(0).max(1).optional(),
  minimumHeightMetres:z.coerce.number().min(0).max(2000).optional(),maximumHeightMetres:z.coerce.number().min(0).max(2000).optional(),
  minimumAreaSquareMetres:z.coerce.number().min(0).optional(),
  /** `searched` and `unsearched` look at whether anyone has recorded a finding. */
  exploration:z.enum(['any','unsearched','searched']).default('any'),
  evidence:z.enum(['any','detected','imported','reported','several']).default('any'),
  busted:Flag.default('false'),resolved:Flag.default('false'),excluded:Flag.default('false'),superseded:Flag.default('false'),
  sort:LeadSortSchema.default('DEFAULT'),
  nearLongitude:z.coerce.number().min(-180).max(180).optional(),nearLatitude:z.coerce.number().min(-90).max(90).optional(),
  shapes:Flag.default('false'),
  cursor:z.string().max(200).optional(),limit:z.coerce.number().int().min(1).max(500).default(100),
}).strict().refine(q=>q.south<=q.north,'south must not exceed north')
  .refine(q=>(q.nearLongitude===undefined)===(q.nearLatitude===undefined),'nearLongitude and nearLatitude go together')
  .refine(q=>q.sort!=='DISTANCE'||q.nearLongitude!==undefined,'Sorting by distance needs a place to measure from');
export type LeadQuery=z.infer<typeof LeadQuerySchema>;
export const LeadPageSchema=z.object({contract:z.literal(LEADS_CONTRACT),leads:z.array(LeadSummarySchema),nextCursor:z.string().nullable()}).strict();

export const LeadEvidenceSchema=z.object({
  id:UuidSchema,kind:LeadEvidenceKindSchema,source:z.string(),detector:z.string().nullable(),sourceKey:z.string().nullable(),
  contentSha256:Sha256Schema,role:z.enum(['SUPPORTING','CONFLICTING']),currency:LeadEvidenceCurrencySchema,
  target:LeadTargetSchema,scope:LeadScopeSchema,location:LeadPointSchema,uncertaintyMetres:z.number().nullable(),score:z.number().nullable(),
  summary:z.record(z.unknown()),binding:z.record(z.unknown()),recordedAt:IsoDateTimeSchema,
  /** The discovery candidate this evidence was migrated from. Its full record stays where it was. */
  legacyCandidateId:UuidSchema.nullable(),
}).strict();
export const LeadFindingSchema=z.object({
  id:UuidSchema,determination:LeadFindingDeterminationSchema,method:LeadFindingMethodSchema,actor:z.string(),
  observedAt:IsoDateTimeSchema,recordedAt:IsoDateTimeSchema,note:z.string().nullable(),withdrawn:z.boolean(),detail:z.record(z.unknown()),
}).strict();
export const LeadResolutionReceiptSchema=z.object({
  id:UuidSchema,resolution:LeadResolutionSchema,basis:z.string(),placeId:z.string().nullable(),placeKind:LeadTargetSchema.nullable(),
  actor:z.string().nullable(),recordedAt:IsoDateTimeSchema,inForce:z.boolean(),detail:z.record(z.unknown()),
}).strict();
export const LeadSearchedPatchSchema=z.object({
  id:UuidSchema,whole:z.boolean(),geometry:LeadShapeSchema.nullable(),actor:z.string(),searchedAt:IsoDateTimeSchema,recordedAt:IsoDateTimeSchema,
  leadRevision:z.number().int().positive(),explorationRevision:z.number().int().positive(),note:z.string(),withdrawn:z.boolean(),
}).strict();
/** How much of something is covered. UNKNOWN is a statement: nothing measures it yet. */
export const LeadCoverageMeasureSchema=z.object({share:Unit.nullable(),status:z.enum(['MEASURED','UNKNOWN','NOT_APPLICABLE']),basis:z.string().max(120).nullable()}).strict();
/** Four measures that are never derived from one another. */
export const LeadExplorationSchema=z.object({
  revision:z.number().int().positive(),
  /** Share of the lead's shape that the installed datasets cover. */
  dataCoverage:LeadCoverageMeasureSchema,
  /** Share of the lead's shape that detectors have processed. */
  processingCoverage:LeadCoverageMeasureSchema,
  /** Share of the lead's shape that people recorded as searched. */
  searched:LeadCoverageMeasureSchema.extend({squareMetres:z.number().nonnegative().nullable(),patches:z.number().int().nonnegative()}).strict(),
  /** Climbing places found here. */
  discoveries:z.number().int().nonnegative(),
}).strict();
export type LeadExploration=z.infer<typeof LeadExplorationSchema>;
export const LeadMatchSchema=z.object({
  id:UuidSchema,leadId:UuidSchema,otherLeadId:UuidSchema.nullable(),placeId:z.string().nullable(),basis:z.string(),
  distanceMetres:z.number().nullable(),overlap:z.number().nullable(),state:z.enum(['PENDING','SAME','DIFFERENT','OBSOLETE']),
  decidedBy:z.string().nullable(),decidedAt:IsoDateTimeSchema.nullable(),createdAt:IsoDateTimeSchema,
}).strict();
export const LeadDossierSchema=z.object({
  contract:z.literal(LEADS_CONTRACT),
  lead:LeadSummarySchema,
  /** Set when the identity asked for was merged: the lead above is what it continues as. */
  requestedId:UuidSchema.nullable(),
  assessment:LeadAssessmentSchema.nullable(),
  assessmentHistory:z.array(z.object({id:UuidSchema,algorithm:z.string(),createdAt:IsoDateTimeSchema,summary:z.record(z.unknown())}).strict()),
  evidence:z.array(LeadEvidenceSchema),
  findings:z.array(LeadFindingSchema),
  resolutions:z.array(LeadResolutionReceiptSchema),
  discoveries:z.array(z.object({placeId:z.string(),placeKind:LeadTargetSchema,recordedAt:IsoDateTimeSchema,source:z.string()}).strict()),
  exploration:LeadExplorationSchema,
  searchedGround:z.array(LeadSearchedPatchSchema),
  identity:z.array(z.object({kind:z.string(),relatedLeadIds:z.array(UuidSchema),evidenceIds:z.array(UuidSchema),actor:z.string().nullable(),
    recordedAt:IsoDateTimeSchema,detail:z.record(z.unknown())}).strict()),
  matches:z.array(LeadMatchSchema),
  nearby:z.object({
    leads:z.array(z.object({id:UuidSchema,target:LeadTargetSchema,scope:LeadScopeSchema,resolution:LeadResolutionSchema,distanceMetres:z.number(),confidence:z.number().nullable()}).strict()),
    places:z.array(z.object({id:z.string(),kind:z.string(),name:z.string().nullable(),distanceMetres:z.number()}).strict()),
  }).strict(),
}).strict();
export type LeadDossier=z.infer<typeof LeadDossierSchema>;

const Note=z.string().trim().max(4000);
/** A lead a person reports: something seen, or ground worth a look. */
export const LeadReportRequestSchema=z.object({
  mutationId:UuidSchema,target:LeadTargetSchema,scope:LeadScopeSchema,geometry:LeadGeometrySchema,
  uncertaintyMetres:z.number().min(0).max(5000).nullable(),
  certainty:z.enum(['SEEN','SUSPECTED']),note:Note.default(''),observedAt:IsoDateTimeSchema.optional(),
}).strict().refine(r=>r.scope==='OBJECT'||r.geometry.type!=='Point','An area needs a boundary');
export const LeadFindingRequestSchema=z.object({
  mutationId:UuidSchema,expectedRevision:z.number().int().positive().optional(),
  determination:LeadFindingDeterminationSchema,method:LeadHumanMethodSchema,
  observedAt:IsoDateTimeSchema.optional(),note:Note.default(''),
  geometry:LeadGeometrySchema.optional(),correctTarget:LeadTargetSchema.optional(),
}).strict().refine(r=>(r.determination==='WRONG_TARGET')===(r.correctTarget!==undefined),'A wrong target names the right one')
  .refine(r=>r.determination!=='NOTE'||r.note.length>0,'A note needs text');
export const LeadFindingWithdrawalRequestSchema=z.object({mutationId:UuidSchema,reason:Note.min(1)}).strict();
/** Ground someone looked at: a drawn patch, or the whole of the lead's shape. The patch identifier is the caller's, so
 * a patch drawn offline keeps its identity when it is delivered. */
export const LeadSearchedRequestSchema=z.object({
  mutationId:UuidSchema,expectedRevision:z.number().int().positive().optional(),patchId:UuidSchema,
  whole:z.boolean(),geometry:LeadAreaGeometrySchema.optional(),searchedAt:IsoDateTimeSchema.optional(),note:Note.default(''),
}).strict().refine(r=>r.whole!==(r.geometry!==undefined),'Either the whole area or a drawn patch');
export const LeadSearchedWithdrawalRequestSchema=z.object({mutationId:UuidSchema,reason:Note.default('')}).strict();
/** Completing and busting are decisions a person makes; OPEN takes a completion back. A bust is not taken back. */
export const LeadResolutionRequestSchema=z.object({
  mutationId:UuidSchema,expectedRevision:z.number().int().positive(),resolution:z.enum(['COMPLETED','BUSTED','OPEN']),reason:Note.default(''),
}).strict();
/** Confirming a single object: a new climbing place at the lead's position, or the place the catalogue already has.
 * An area is never confirmed: places found inside it are added and it stays open. */
export const LeadConfirmationRequestSchema=z.object({
  mutationId:UuidSchema,expectedRevision:z.number().int().positive(),
  place:z.discriminatedUnion('mode',[
    z.object({mode:z.literal('CREATE'),name:z.string().trim().min(1).max(240),parentId:z.string().min(1).max(512).optional()}).strict(),
    z.object({mode:z.literal('LINK'),placeId:z.string().min(1).max(512)}).strict(),
  ]),
  /** The evidence the person stands behind. None named means all evidence in use. */
  evidenceIds:z.array(UuidSchema).max(64).default([]),note:Note.default(''),
}).strict();
export const LeadSearchedQuerySchema=z.object({
  west:z.coerce.number().min(-180).max(180),south:z.coerce.number().min(-90).max(90),
  east:z.coerce.number().min(-180).max(180),north:z.coerce.number().min(-90).max(90),
  limit:z.coerce.number().int().min(1).max(2000).default(1000),
}).strict().refine(q=>q.south<=q.north,'south must not exceed north');
/** Ground people recorded as searched on leads, as shapes for the map. A patch that covers all of its lead carries
 * the lead's own shape. */
export const LeadSearchedPageSchema=z.object({contract:z.literal(LEADS_CONTRACT),
  patches:z.array(z.object({id:UuidSchema,leadId:UuidSchema,whole:z.boolean(),geometry:LeadShapeSchema,searchedAt:IsoDateTimeSchema}).strict()),
  limited:z.boolean()}).strict();
export const LeadMergeRequestSchema=z.object({
  mutationId:UuidSchema,expectedRevision:z.number().int().positive(),
  others:z.array(z.object({id:UuidSchema,expectedRevision:z.number().int().positive()}).strict()).min(1).max(16),reason:Note.min(1),
}).strict();
export const LeadSplitRequestSchema=z.object({
  mutationId:UuidSchema,expectedRevision:z.number().int().positive(),evidenceIds:z.array(UuidSchema).min(1).max(64),reason:Note.min(1),
}).strict();
export const LeadMatchDecisionRequestSchema=z.object({mutationId:UuidSchema,decision:z.enum(['SAME','DIFFERENT']),reason:Note.default('')}).strict();
export const LeadMutationReceiptSchema=z.object({
  contract:z.literal(LEADS_CONTRACT),operation:z.string(),leadId:UuidSchema,revision:z.number().int().positive(),
  replayed:z.boolean(),createdLeadId:UuidSchema.optional(),findingId:UuidSchema.optional(),matchIds:z.array(UuidSchema).optional(),
  patchId:UuidSchema.optional(),resolutionId:UuidSchema.optional(),
  /** The climbing place a confirmation created or linked. */
  placeId:z.string().optional(),placeCreated:z.boolean().optional(),
}).strict();
export type LeadMutationReceipt=z.infer<typeof LeadMutationReceiptSchema>;

/** One piece of evidence offered for reconciliation by a detector, an importer or a person. */
export const LeadEvidenceInputSchema=z.object({
  id:UuidSchema,kind:LeadEvidenceKindSchema,source:z.string().regex(/^[A-Za-z][A-Za-z0-9_.:-]{1,80}$/u),detector:z.string().max(80).nullable(),
  sourceKey:z.string().min(1).max(600).nullable(),contentSha256:Sha256Schema,binding:z.record(z.unknown()).default({}),
  target:LeadTargetSchema,scope:LeadScopeSchema,geometry:LeadGeometrySchema,uncertaintyMetres:z.number().min(0).max(5000).nullable(),
  score:z.number().min(0).max(1).nullable(),summary:z.record(z.unknown()).default({}),payload:z.record(z.unknown()).nullable().default(null),
  actorId:z.string().max(200).nullable().default(null),recordedAt:IsoDateTimeSchema,regionId:z.string().max(64).nullable().default(null),
}).strict();
export type LeadEvidenceInput=z.infer<typeof LeadEvidenceInputSchema>;
export const LeadReconciliationOutcomeSchema=z.enum(['CREATED','ATTACHED','REPLAYED','SUPPRESSED']);

export const LeadReconciliationReportSchema=z.object({
  contract:z.literal('topomare.rockdev.lead-reconciliation-report.v1'),
  generatedAt:IsoDateTimeSchema,consistent:z.boolean(),
  /** What the source tables hold. */
  source:z.record(z.number().int().nonnegative()),
  /** What the lead tables hold for the same things. */
  identities:z.record(z.number().int().nonnegative()),
  active:z.record(z.number().int().nonnegative()),
  outcomes:z.record(z.number().int().nonnegative()),
  geography:z.record(z.number().int().nonnegative()),
  provenance:z.record(z.number().int().nonnegative()),
  /** Every comparison made, and whether both sides agree. */
  checks:z.array(z.object({name:z.string(),expected:z.number(),actual:z.number(),agrees:z.boolean()}).strict()),
  pending:z.object({queued:z.number().int().nonnegative(),stale:z.number().int().nonnegative()}).strict(),
}).strict();
export type LeadReconciliationReport=z.infer<typeof LeadReconciliationReportSchema>;
