import {z} from 'zod';
import {UnmappedAccessSchema} from '@topomare/rockexplorer/climbing/access-notes';
import {UuidSchema} from './common.js';
import {ApproachNetworkBindingSchema,ApproachNetworkManifestSchema} from './approach-network.js';
import {ApproachOwnerContextV3Schema,ApproachRecordV3Schema} from './rockdev-access-v3.js';
import {RockdevParkingRecordSchema} from './rockdev-access.js';
import {RockdevOfflineWorkspaceManifestV12Schema,validateWorkspaceV12References,type WorkspaceV12References} from './rockdev-offline-workspace-v12.js';
import {RockdevOfflineFieldProblemV13Schema,type RockdevOfflineFieldProblemV13} from './rockdev-offline-workspace-v13.js';

export const ROCKDEV_WORKSPACE_V14_CONTRACT='topomare.rockdev.offline.v14' as const;
// Declared by name below: core 2.8.x's access records (passages, v2 metrics) made the V14 manifest's inferred declaration
// exceed what the compiler serializes (TS7056), as V15/V16 already found. The schema itself is unchanged.
const ApproachContextV3=z.object({
  unmapped:UnmappedAccessSchema.optional(),
  approaches:z.array(ApproachRecordV3Schema).max(10_000),parkings:z.array(RockdevParkingRecordSchema).max(10_000),
  ownerContext:z.array(ApproachOwnerContextV3Schema).max(50_000),
  sectorPreferences:z.array(z.object({sectorId:UuidSchema,revision:z.number().int().positive().safe()}).strict()).max(50_000),
  networkReleases:z.array(z.object({binding:ApproachNetworkBindingSchema,manifest:ApproachNetworkManifestSchema}).strict()).max(128),
  currentNetwork:ApproachNetworkBindingSchema.nullable(),snapRadiusMetres:z.number().finite().min(1).max(100),
}).strict().superRefine((access,ctx)=>{
  const unique=(ids:string[])=>new Set(ids).size===ids.length;
  if(!unique(access.approaches.map(approach=>approach.approachId))||!unique(access.parkings.map(parking=>parking.parkingId))||
    !unique(access.ownerContext.map(owner=>`${owner.approachId}:${owner.sectorId}:${owner.pathId}`))||
    !unique(access.sectorPreferences.map(preference=>preference.sectorId))||!unique(access.networkReleases.map(release=>release.binding.releaseId)))
    ctx.addIssue({code:'custom',message:'Saved access components and association contexts must be unique'});
  const unlocatedParking=new Set(access.unmapped?.parkings.map(p=>p.id)??[]);
  const parking=new Map(access.parkings.map(value=>[value.parkingId,value])),contexts=new Map(access.ownerContext.map(value=>[
    `${value.approachId}:${value.sectorId}:${value.pathId}`,value])),preferences=new Map(access.sectorPreferences.map(value=>[value.sectorId,value.revision]));
  const releases=new Map(access.networkReleases.map(value=>[value.binding.releaseId,value]));
  for(const release of access.networkReleases)if(release.binding.releaseId!==release.manifest.releaseId)
    ctx.addIssue({code:'custom',message:'Network manifest must bind its retained release'});
  if(access.currentNetwork){const current=releases.get(access.currentNetwork.releaseId);
    if(!current||current.binding.manifestSha256!==access.currentNetwork.manifestSha256)
      ctx.addIssue({code:'custom',message:'Current authoring network must bind one retained immutable manifest'});}
  // This is a saved read snapshot of owner evidence, not a new path command.
  // Source paths can retain a gap to parking, including coordinate rounding.
  // Never invent a connector or discard the path to satisfy editing rules.
  // Association preference bases may predate the current Sector preference set.
  for(const approach of access.approaches){const start=approach.parkingId?parking.get(approach.parkingId)?.location.coordinates:undefined;
    for(const owner of approach.owners){const path=approach.paths.find(value=>value.pathId===owner.pathId),context=contexts.get(
        `${approach.approachId}:${owner.sectorId}:${owner.pathId}`);
      if(!path||approach.parkingId&&!start&&!unlocatedParking.has(approach.parkingId)||!context||context.geometryRevision!==path.geometryRevision||context.membershipRevision!==owner.membershipRevision||
        context.preferenceRevision!==owner.preferenceRevision||!preferences.has(owner.sectorId)||
        preferences.get(owner.sectorId)!<owner.preferenceRevision)ctx.addIssue({code:'custom',
          message:'Saved paths require retained parking and every affected Sector/path context'});}
    for(const segment of approach.segments)for(const section of segment.sections)if(section.mode==='FOLLOW'){
      const release=releases.get(section.network.releaseId);if(!release||release.binding.manifestSha256!==section.network.manifestSha256)
        ctx.addIssue({code:'custom',message:'Saved Follow sections must retain their digest-bound network release'});}}
});
export type RockdevOfflineApproachContextV3=z.infer<typeof ApproachContextV3>;
export const RockdevOfflineApproachContextV3Schema:z.ZodType<RockdevOfflineApproachContextV3,z.ZodTypeDef,unknown>=ApproachContextV3;
const WorkspaceV14Fields=RockdevOfflineWorkspaceManifestV12Schema.innerType().extend({
  schemaVersion:z.literal(14),contract:z.literal(ROCKDEV_WORKSPACE_V14_CONTRACT),
  fieldProblems:z.array(RockdevOfflineFieldProblemV13Schema).max(50_000),access:RockdevOfflineApproachContextV3Schema,
}).strict();

type WorkspaceV14References = Omit<WorkspaceV12References, 'fieldProblems'> & {
  fieldProblems: RockdevOfflineFieldProblemV13[];
  access: Pick<RockdevOfflineApproachContextV3, 'ownerContext'>;
};

export function validateWorkspaceV14References(workspace: WorkspaceV14References, ctx: z.RefinementCtx) {
  const {access, fieldProblems} = workspace;
  validateWorkspaceV12References(workspace, ctx);
  const sectors=new Set(workspace.placeHierarchy.places.filter(place=>place.kind==='SECTOR').map(place=>place.placeId));
  if(access.ownerContext.some(owner=>!sectors.has(owner.sectorId)))ctx.addIssue({code:'custom',path:['access'],message:'Saved owners must be workspace Sectors'});
  const bases=new Map(workspace.drawingBases.map(base=>[base.drawingDocumentId,base]));
  for(const problem of fieldProblems){const revision=problem.drawingStatus.revision,base=bases.get(problem.drawingDocumentId);
    if(revision&&(revision.revisionId!==base?.revisionId||revision.revisionNumber!==base.revisionNumber||
      revision.renderedPngSha256!==base.renderedPngSha256||revision.verifiedAt!==base.verifiedAt))
      ctx.addIssue({code:'custom',path:['fieldProblems'],message:'Verified problem pixels must bind the saved drawing base'});}
}

export const RockdevOfflineWorkspaceManifestV14Schema = WorkspaceV14Fields.superRefine(validateWorkspaceV14References);
export type RockdevOfflineWorkspaceManifestV14=z.infer<typeof RockdevOfflineWorkspaceManifestV14Schema>;
