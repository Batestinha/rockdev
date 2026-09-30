import {z} from 'zod';
import {UuidSchema} from './common.js';
import {ApproachNetworkBindingSchema,ApproachNetworkManifestSchema} from './approach-network.js';
import {ApproachOwnerContextSchema,ApproachRecordSchema} from './rockdev-access-v2.js';
import {RockdevParkingRecordSchema,RockdevSectorAccessPointRecordSchema} from './rockdev-access.js';
import {RockdevOfflineFieldProblemV12Schema,RockdevOfflineWorkspaceManifestV12Schema} from './rockdev-offline-workspace-v12.js';
import {RockdevProblemDrawingStatusSchema,rockdevProblemComplete} from './rockdev-topo-completion.js';

export const ROCKDEV_WORKSPACE_V13_CONTRACT='topomare.rockdev.offline.v13' as const;
export const RockdevOfflineFieldProblemV13Schema=RockdevOfflineFieldProblemV12Schema.extend({
  drawingStatus:RockdevProblemDrawingStatusSchema,complete:z.boolean(),
}).strict().refine(p=>p.complete===rockdevProblemComplete(p.description,p.drawingStatus),
  'Completion requires text and verified visible drawing');
export type RockdevOfflineFieldProblemV13=z.infer<typeof RockdevOfflineFieldProblemV13Schema>;
export const RockdevOfflineApproachContextSchema=z.object({
  approaches:z.array(ApproachRecordSchema).max(10_000),
  parkings:z.array(RockdevParkingRecordSchema).max(10_000),
  entryPoints:z.array(RockdevSectorAccessPointRecordSchema).max(10_000),
  ownerContext:z.array(ApproachOwnerContextSchema).max(50_000),
  sectorPreferences:z.array(z.object({sectorId:UuidSchema,revision:z.number().int().positive().safe()}).strict()).max(50_000),
  networkReleases:z.array(z.object({binding:ApproachNetworkBindingSchema,manifest:ApproachNetworkManifestSchema}).strict()).max(128),
  currentNetwork:ApproachNetworkBindingSchema.nullable(),
  snapRadiusMetres:z.number().finite().min(1).max(100),
}).strict().superRefine((access,ctx)=>{
  const unique=(ids:string[])=>new Set(ids).size===ids.length;
  if(!unique(access.approaches.map(a=>a.approachId))||!unique(access.parkings.map(p=>p.parkingId))||
    !unique(access.entryPoints.map(p=>p.accessPointId))||!unique(access.ownerContext.map(o=>`${o.approachId}:${o.sectorId}`))||
    !unique(access.sectorPreferences.map(p=>p.sectorId))||!unique(access.networkReleases.map(r=>r.binding.releaseId)))
    ctx.addIssue({code:'custom',message:'Saved approach components and contexts must be unique'});
  const parking=new Map(access.parkings.map(p=>[p.parkingId,p])),entries=new Map(access.entryPoints.map(e=>[e.accessPointId,e]));
  const contexts=new Map(access.ownerContext.map(o=>[`${o.approachId}:${o.sectorId}`,o]));
  const preferences=new Map(access.sectorPreferences.map(p=>[p.sectorId,p.revision]));
  const releases=new Map(access.networkReleases.map(r=>[r.binding.releaseId,r]));
  for(const r of access.networkReleases)if(r.binding.releaseId!==r.manifest.releaseId)
    ctx.addIssue({code:'custom',message:'Network manifest must bind its retained release'});
  if(access.currentNetwork){const current=releases.get(access.currentNetwork.releaseId);
    if(!current||current.binding.manifestSha256!==access.currentNetwork.manifestSha256)
      ctx.addIssue({code:'custom',message:'Current authoring network must bind one retained immutable manifest'});}
  for(const a of access.approaches){
    const start=parking.get(a.parkingId)?.location.coordinates;
    for(const o of a.owners){
      const path=a.paths.find(p=>p.pathId===o.pathId),entry=path&&entries.get(path.entryPointId),c=contexts.get(`${a.approachId}:${o.sectorId}`);
      if(!path||!start||!entry||entry.sectorId!==o.sectorId||!c||c.pathId!==o.pathId||
        c.geometryRevision!==path.geometryRevision||c.membershipRevision!==o.membershipRevision||
        c.preferenceRevision!==o.preferenceRevision||preferences.get(o.sectorId)!==o.preferenceRevision||
        JSON.stringify(path.coordinates[0])!==JSON.stringify(start)||
        JSON.stringify(path.coordinates.at(-1))!==JSON.stringify(entry.location.coordinates))
        ctx.addIssue({code:'custom',message:'Saved paths require exact endpoints and every affected owner context'});
    }
    for(const segment of a.segments)for(const section of segment.sections)if(section.mode==='FOLLOW'){
      const r=releases.get(section.network.releaseId);
      if(!r||r.binding.manifestSha256!==section.network.manifestSha256)
        ctx.addIssue({code:'custom',message:'Saved Follow sections must retain their digest-bound network release'});
    }
  }
});
export type RockdevOfflineApproachContext=z.infer<typeof RockdevOfflineApproachContextSchema>;
export const RockdevOfflineWorkspaceManifestV13Schema=RockdevOfflineWorkspaceManifestV12Schema.innerType().extend({
  schemaVersion:z.literal(13),contract:z.literal(ROCKDEV_WORKSPACE_V13_CONTRACT),
  fieldProblems:z.array(RockdevOfflineFieldProblemV13Schema).max(50_000),access:RockdevOfflineApproachContextSchema,
}).strict().superRefine((w,ctx)=>{
  const {access,fieldProblems,...legacy}=w;
  const checked=RockdevOfflineWorkspaceManifestV12Schema.safeParse({...legacy,schemaVersion:12,
    contract:'topomare.rockdev.offline.v12',fieldProblems:fieldProblems.map(({drawingStatus:_s,complete:_c,...p})=>p)});
  if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);
  const sectors=new Set(w.placeHierarchy.places.filter(p=>p.kind==='SECTOR').map(p=>p.placeId));
  if(access.ownerContext.some(o=>!sectors.has(o.sectorId)))ctx.addIssue({code:'custom',path:['access'],message:'Saved owners must be Sectors in this workspace'});
  const bases=new Map(w.drawingBases.map(b=>[b.drawingDocumentId,b]));
  for(const p of fieldProblems){const revision=p.drawingStatus.revision,base=bases.get(p.drawingDocumentId);
    if(revision&&(revision.revisionId!==base?.revisionId||revision.revisionNumber!==base.revisionNumber||
      revision.renderedPngSha256!==base.renderedPngSha256||revision.verifiedAt!==base.verifiedAt))
      ctx.addIssue({code:'custom',path:['fieldProblems'],message:'Verified problem pixels must bind the saved drawing base'});
  }
});
export type RockdevOfflineWorkspaceManifestV13=z.infer<typeof RockdevOfflineWorkspaceManifestV13Schema>;
