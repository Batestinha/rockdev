import {z} from "zod";
import {IsoDateTimeSchema,Sha256Schema,UuidSchema} from "./common.js";
import {CharacteristicReadValueSchema} from "./characteristics.js";
import {ClimbingRecordSchema} from './climbing-record.js';
import {RockdevOfflineWorkspaceManifestV11Schema,validateWorkspaceV11References,type WorkspaceV11References} from "./rockdev-collaboration.js";

export const ROCKDEV_WORKSPACE_V12_CONTRACT="topomare.rockdev.offline.v12" as const;

// Authoritative Rockdev problems are available even before their Mergin projection.
export const RockdevOfflineFieldProblemV12Schema=z.object({
  problemId:UuidSchema,boulderId:UuidSchema,photoId:UuidSchema,drawingDocumentId:UuidSchema,
  stableCode:z.string().regex(/^R[0-9]{3,}$/u),number:z.number().int().positive().optional(),name:z.string().max(240).nullable(),
  description:z.string().max(10_000),gradeValue:z.string().max(50).nullable(),
  metadataRevision:z.number().int().positive().safe(),
  lifecycleRevision:z.number().int().positive().safe(),archiveState:z.enum(["ACTIVE","ARCHIVED"]),
  characteristics:z.array(CharacteristicReadValueSchema).max(32),
  record:ClimbingRecordSchema.optional(),
}).strict();
export type RockdevOfflineFieldProblemV12=z.infer<typeof RockdevOfflineFieldProblemV12Schema>;

const DrawingBaseSchema = z.object({drawingDocumentId:UuidSchema,photoId:UuidSchema,
      lifecycleRevision:z.number().int().positive().safe(),
      archiveState:z.enum(["ACTIVE","ARCHIVED"]),
      revisionId:UuidSchema.nullable(),revisionNumber:z.number().int().positive().safe().nullable(),
      renderedPngSha256:Sha256Schema.nullable(),verifiedAt:IsoDateTimeSchema.nullable(),
    }).strict();

const WorkspaceV12Fields=RockdevOfflineWorkspaceManifestV11Schema.innerType()
  .extend({schemaVersion:z.literal(12),contract:z.literal(ROCKDEV_WORKSPACE_V12_CONTRACT),
    snapshot:z.object({snapshotId:UuidSchema,accountId:UuidSchema,stateSha256:Sha256Schema}).strict(),
    fieldProblems:z.array(RockdevOfflineFieldProblemV12Schema).max(50_000),
    drawingBases:z.array(DrawingBaseSchema).max(50_000),
  }).strict();

export type WorkspaceV12References = WorkspaceV11References & {
  fieldProblems: Pick<RockdevOfflineFieldProblemV12, 'problemId' | 'boulderId' | 'photoId' | 'drawingDocumentId'>[];
  drawingBases: z.output<typeof DrawingBaseSchema>[];
};

export function validateWorkspaceV12References(workspace: WorkspaceV12References, context: z.RefinementCtx) {
  const {fieldProblems, drawingBases} = workspace;
  const projectedProblems = new Set(workspace.problems.map(problem => problem.problemId));
  validateWorkspaceV11References({
    ...workspace,
    fieldRevisions: workspace.fieldRevisions.filter(field => field.recordKind === 'PLACE' || projectedProblems.has(field.recordId)),
  }, context);
  const places=new Set(workspace.placeHierarchy.places.map(place=>place.placeId));
  const problems=new Set<string>(),drawings=new Map(drawingBases.map(base=>[base.drawingDocumentId,base]));
  if(drawings.size!==drawingBases.length)context.addIssue({code:"custom",path:["drawingBases"],
    message:"Drawing bases must be unique"});
  for(const [index,problem] of fieldProblems.entries()){
    const drawing=drawings.get(problem.drawingDocumentId);
    if(problems.has(problem.problemId)||!places.has(problem.boulderId)||drawing?.photoId!==problem.photoId)
      context.addIssue({code:"custom",path:["fieldProblems",index],
        message:"Field problems need unique identities, a saved Boulder and a matching drawing base"});
    problems.add(problem.problemId);
  }
  const revisions=new Set<string>();
  for(const [index,field] of workspace.fieldRevisions.entries()){
    const key=`${field.recordKind}:${field.recordId}:${field.fieldKey}`;
    if(revisions.has(key)||(field.recordKind==="PLACE"?!places.has(field.recordId):!problems.has(field.recordId)))
      context.addIssue({code:"custom",path:["fieldRevisions",index],message:"Invalid or duplicate field revision"});
    revisions.add(key);
  }
  for(const [index,base] of drawingBases.entries()){
    const complete=[base.revisionId,base.revisionNumber,base.renderedPngSha256,base.verifiedAt];
    if(complete.some(value=>value===null)&&complete.some(value=>value!==null))
      context.addIssue({code:"custom",path:["drawingBases",index],message:"A drawing base must be a complete verified revision"});
  }
}

export const RockdevOfflineWorkspaceManifestV12Schema = WorkspaceV12Fields.superRefine(validateWorkspaceV12References);
export type RockdevOfflineWorkspaceManifestV12=z.infer<typeof RockdevOfflineWorkspaceManifestV12Schema>;
