import { z } from "zod";
import {BoulderNumberingContextSchema,PrintedRouteLabelSchema} from './boulder-numbering.js';
import {RockdevLineColorSchema} from "./rockdev-topo-colors.js";
import { IsoDateTimeSchema, Sha256Schema, UuidSchema } from "./common.js";
import { DrawpileLayerIdSchema, DrawpileLayerNameSchema, DrawpileSessionUlidSchema, DrawpileStableCodeSchema,
  DrawpileExportFrozenContributionSchema,drawpileContributionLayerName } from "./drawpile-command-agent.js";

/** Signed render evidence: numbers and colours must come from the PNG renderer. */
const RenderedRouteSchema=z.object({lineId:UuidSchema,number:z.number().int().positive(),
  labelColor:z.string().regex(/^#[a-f0-9]{6}$/i),labelDrawn:z.boolean(),
  /** What the image shows instead of the number: the guide's printed label. */
  label:PrintedRouteLabelSchema.optional()}).strict();
const presentationFields={palette:z.array(z.string().regex(/^#[a-f0-9]{6}$/i)).max(64),defaultColor:z.literal('#ff00e3')};
export const DrawingRenderedPresentationSchema=z.discriminatedUnion('schemaVersion',[
  z.object({schemaVersion:z.literal(3),policy:z.literal('PROBLEM_COLOR_NUMBERED_ROUTES_V1'),...presentationFields,
    routes:z.array(RenderedRouteSchema).max(256)}).strict(),
  z.object({schemaVersion:z.literal(4),policy:z.literal('LEFT_TO_RIGHT_STARTS_V1'),...presentationFields,
    routes:z.array(RenderedRouteSchema.extend({startPosition:z.tuple([z.number().int().nonnegative(),z.number().int().nonnegative()]).nullable()}).strict()).max(256)}).strict(),
  z.object({schemaVersion:z.literal(5),policy:z.literal('BOULDER_PHOTO_ORDER_V1'),...presentationFields,
    numbering:BoulderNumberingContextSchema,
    routes:z.array(RenderedRouteSchema.extend({startPosition:z.tuple([z.number().int().nonnegative(),z.number().int().nonnegative()]).nullable()}).strict()).max(256)}).strict(),
  z.object({schemaVersion:z.literal(6),policy:z.literal('ROCKSUITE_TOPO_V2'),...presentationFields,
    numbering:BoulderNumberingContextSchema.optional(),
    routes:z.array(RenderedRouteSchema.omit({label:true}).extend({startPosition:z.tuple([z.number().int().nonnegative(),z.number().int().nonnegative()]).nullable()}).strict()).max(256)}).strict(),
]).superRefine((value,ctx)=>{
  if(new Set(value.routes.map(r=>r.lineId)).size!==value.routes.length||new Set(value.routes.map(r=>r.number)).size!==value.routes.length)
    ctx.addIssue({code:'custom',message:'Rendered route identities and numbers must be unique'});
  if(value.schemaVersion===4||value.schemaVersion===5||value.schemaVersion===6){const sorted=[...value.routes].sort((a,b)=>a.number-b.number);let last=-Infinity;
    const offset=value.schemaVersion===5?value.numbering.offset:0;
    for(const [index,route] of sorted.entries()){const x=route.startPosition?.[0]??Infinity;
      if(route.number!==offset+index+1||x<last||route.labelDrawn!==(route.startPosition!==null))ctx.addIssue({code:'custom',message:'Route numbers must follow visible starts from left to right'});last=x;}}
  const labels=value.schemaVersion===5?value.numbering.labels:undefined;
  // A photo whose planned labels miss a route (one that reached it since they were planned) is
  // drawn with counted numbers: no route carries a label then. Otherwise every label is the numbering's.
  const counted=value.routes.every(route=>!('label' in route)||route.label===undefined);
  if(!counted&&value.routes.some(route=>!('label' in route)||route.label===undefined||route.label!==labels?.[route.lineId]))ctx.addIssue({code:'custom',message:'Printed labels must be exactly the numbering\'s'});
});

export type DrawingRenderedPresentation = z.infer<typeof DrawingRenderedPresentationSchema>;

export const DrawingRevisionActiveLineSchema = z.object({
  problemId: UuidSchema,
  stableCode: DrawpileStableCodeSchema,
  semanticLayerId: UuidSchema,
  drawpileLayerId: z.string().regex(/^[1-9][0-9]{0,7}$/u),
  metadataRevision: z.number().int().positive().safe(),
  lineColor: RockdevLineColorSchema.optional(),
}).strict();

export const DrawingRevisionRetainedLineSchema = DrawingRevisionActiveLineSchema.extend({
  active: z.boolean(),
}).strict();

function retainedLineIdentity(value: z.infer<typeof DrawingRevisionActiveLineSchema>): string {
  return `${value.problemId}\0${value.stableCode}\0${value.semanticLayerId}\0${value.drawpileLayerId}\0${value.metadataRevision}\0${value.lineColor??""}`;
}

function validateLineSelection(
  value: { activeLines: Array<z.infer<typeof DrawingRevisionActiveLineSchema>>;
    retainedLines: Array<z.infer<typeof DrawingRevisionRetainedLineSchema>>;
    attributedContributions?:Array<z.infer<typeof DrawpileExportFrozenContributionSchema>>|undefined },
  context: z.RefinementCtx,
): void {
  const selected = value.retainedLines.filter((line) => line.active)
    .map(retainedLineIdentity).sort();
  const active = value.activeLines.map(retainedLineIdentity).sort();
  if (new Set(value.retainedLines.map((line) => line.problemId)).size !== value.retainedLines.length ||
      selected.length !== active.length || selected.some((identity, index) => identity !== active[index])) {
    context.addIssue({ code: z.ZodIssueCode.custom,
      message: "active drawing lines must be the exact active subset of retained lines" });
  }
  const contributions=value.attributedContributions??[],ids=new Set<string>();
  const layers=new Set(value.retainedLines.map(line=>Number(line.drawpileLayerId)));
  for(const [index,contribution] of contributions.entries()){
    const line=value.retainedLines.find(line=>line.problemId===contribution.lineId);
    if(!line||ids.has(contribution.contributionId)||layers.has(contribution.drawpileLayerId)||
      contribution.drawpileLayerId===1||contribution.layerName!==drawpileContributionLayerName(
        line.stableCode,contribution.actorUserId,contribution.contributionId)||
      index>0&&contribution.drawpileLayerId<=contributions[index-1]!.drawpileLayerId)
      context.addIssue({code:"custom",path:["attributedContributions",index],
        message:"Contributions must bind unique attributed layers to retained problems in layer order"});
    ids.add(contribution.contributionId);layers.add(contribution.drawpileLayerId);
  }
}

export const DrawingRevisionRequestSchema = z.object({
  schemaVersion: z.literal(1),
  numbering:BoulderNumberingContextSchema.optional(),
  idempotencyKey: z.string().min(1).max(255),
  drawingDocumentId: UuidSchema,
  drawpileSessionUlid: DrawpileSessionUlidSchema,
  requestedAt: IsoDateTimeSchema,
  activeLines: z.array(DrawingRevisionActiveLineSchema).max(256),
  retainedLines: z.array(DrawingRevisionRetainedLineSchema).max(256),
  attributedContributions:z.array(DrawpileExportFrozenContributionSchema).max(4096).optional(),
}).strict().superRefine(validateLineSelection);
export type DrawingRevisionRequest = z.infer<typeof DrawingRevisionRequestSchema>;

export const DrawingRevisionResultSchema = z.object({
  schemaVersion: z.literal(1),
  idempotencyKey: z.string().min(1).max(255),
  drawingDocumentId: UuidSchema,
  drawpileSessionUlid: DrawpileSessionUlidSchema,
  requestedAt: IsoDateTimeSchema,
  cutResetStartId: z.number().int().nonnegative().max(4_294_967_295),
  cutHistoryPosition: z.number().int().nonnegative().max(4_294_967_295),
  recordingPrefixSha256: Sha256Schema,
  activeLines: z.array(DrawingRevisionActiveLineSchema).max(256),
  retainedLines: z.array(DrawingRevisionRetainedLineSchema).max(256),
  attributedContributions:z.array(DrawpileExportFrozenContributionSchema).max(4096).optional(),
  renderedObjectKey: z.string().regex(/^sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u),
  renderedPngSha256: Sha256Schema,
  renderedPngByteSize: z.number().int().positive().safe(),
  verificationResult: z.record(z.string(), z.unknown()),
  verifiedAt: IsoDateTimeSchema,
}).strict().superRefine(validateLineSelection);
export type DrawingRevisionResult = z.infer<typeof DrawingRevisionResultSchema>;

export const DrawingRevisionCheckpointSchema = z.object({
  schemaVersion: z.literal(1),
  idempotencyKey: z.string().min(1).max(255),
  drawingDocumentId: UuidSchema,
  drawpileSessionUlid: DrawpileSessionUlidSchema,
  checkpointNonce: Sha256Schema,
  recordingFileName: z.string().regex(/^\.topomare-export-[0-7][0-9a-hjkmnp-tv-z]{25}-[a-f0-9]{64}\.dprec$/u),
  recordingByteSize: z.number().int().positive().max(536_870_912),
  recordingSha256: Sha256Schema,
  policyBindingSha256: Sha256Schema,
  resetStartId: z.number().int().positive().max(4_294_967_295),
  firstHistoryPosition: z.number().int().nonnegative().max(4_294_967_295),
  historyPosition: z.number().int().nonnegative().max(4_294_967_295),
  sealedAt: IsoDateTimeSchema,
  activeLines: z.array(DrawingRevisionActiveLineSchema).max(256),
  retainedLines: z.array(DrawingRevisionRetainedLineSchema).max(256),
  attributedContributions:z.array(DrawpileExportFrozenContributionSchema).max(4096).optional(),
  // Optional for durable checkpoints written before presentation evidence was
  // returned. The command agent adds it to every new checkpoint response.
  linePresentations: z.array(z.object({
    problemId: UuidSchema,
    layerName: DrawpileLayerNameSchema,
  }).strict()).max(256).optional(),
  provisionEvidence: z.object({
    sessionAlias: z.string().regex(/^topo-[0-9a-f]{19}$/u),
    photoLayerId: DrawpileLayerIdSchema,
    backgroundBlobSha256: Sha256Schema,
    backgroundPixelSha256: Sha256Schema,
    adminDescriptionSha256: Sha256Schema,
    bootstrapContractSha256: Sha256Schema,
  }).strict(),
  verification: z.object({
    durableSynchronized: z.literal(true),
    editingFrozen: z.literal(false),
    exactActiveLineMapping: z.literal(true),
  }).strict(),
}).strict().superRefine((value, context) => {
  validateLineSelection(value, context);
  if (value.linePresentations && (
      value.linePresentations.length !== value.retainedLines.length ||
      value.linePresentations.some((item, index) =>
        item.problemId !== value.retainedLines[index]?.problemId))) {
    context.addIssue({ code: z.ZodIssueCode.custom,
      message: "revision layer presentations must match retained line order" });
  }
  if (value.recordingFileName !==
      `.topomare-export-${value.drawpileSessionUlid}-${value.checkpointNonce}.dprec` ||
      value.historyPosition < value.firstHistoryPosition) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "revision checkpoint identity differs" });
  }
});
export type DrawingRevisionCheckpoint = z.infer<typeof DrawingRevisionCheckpointSchema>;

export const DrawingRevisionReleaseRequestSchema = z.object({
  schemaVersion: z.literal(1),
  idempotencyKey: z.string().min(1).max(255),
  drawingDocumentId: UuidSchema,
  drawpileSessionUlid: DrawpileSessionUlidSchema,
  checkpointNonce: Sha256Schema,
}).strict();
export type DrawingRevisionReleaseRequest = z.infer<typeof DrawingRevisionReleaseRequestSchema>;

export const DrawingRevisionReleaseResponseSchema = DrawingRevisionReleaseRequestSchema.extend({
  released: z.literal(true),
}).strict();
export type DrawingRevisionReleaseResponse = z.infer<typeof DrawingRevisionReleaseResponseSchema>;
