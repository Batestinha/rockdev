import {ClimbingClient,ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';
import {AccessCommandSchema,type AccessCommand} from '@topomare/rockexplorer/climbing/access-command';
import {unmappedAccessForPlaces} from '@topomare/rockexplorer/climbing/access-notes';
import {projectAccess,accessOwnerContext} from '@topomare/rockexplorer/climbing/access-projection';
import {climbingActorCredential} from './climbing-actor.js';
import {ApproachQueryV3Schema,RockdevAccessPlaceResponseV3Schema,RockdevParkingContextV3Schema,RockdevOfflineApproachContextV3Schema,
  matchesApproachPathFiltersV3,type ApproachSection,RockdevSharedApproachError} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import type {PoolClient} from 'pg';
import type {ApproachNetworkService} from './approach-network-service.js';
type Workspace=Awaited<ReturnType<ClimbingClient['editorWorkspace']>>;

/** Rockdev's network/file services provide immutable Follow evidence. All
 * climbing values, edits and revision decisions go through their owner. */
export class ClimbingAccess{
  constructor(private readonly pool:DatabasePool,private readonly owner:ClimbingClient,private readonly network:ApproachNetworkService,
    private readonly currentWorkspace:()=>Workspace|undefined=()=>undefined){}
  private workspace(actor:string){return this.currentWorkspace()??this.owner.editorWorkspace(climbingActorCredential(actor));}
  private project(workspace:Workspace){return projectAccess([...workspace.access,...workspace.places.map(place=>place.record)]);}
  private async radius(actor:string,db:Pick<PoolClient,'query'>=this.pool){return (await db.query<{snap_radius_metres:number}>(
    'SELECT snap_radius_metres FROM rockdev.account_approach_preferences WHERE actor_user_id=$1',[actor])).rows[0]?.snap_radius_metres??10;}
  async forPlace(actor:string,id:string,query:unknown={}){
    const input=ApproachQueryV3Schema.parse({characteristicFilters:[],...query as object}),workspace=await this.workspace(actor),
      place=workspace.places.find(place=>place.placeId===id&&place.lifecycle!=='ARCHIVED');
    if(!place)throw new ClimbingTransportError(404,'record_unavailable');
    const access=this.project(workspace),places=new Map(workspace.places.map(p=>[p.placeId,p.record]));
    const sectors=new Set<string>();
    for(const p of workspace.places.filter(p=>p.kind==='SECTOR')){
      let r=places.get(p.placeId);const seen=new Set<string>();
      while(r&&!seen.has(r.id)){if(r.id===id){sectors.add(p.placeId);break;}seen.add(r.id);r=r.parentId?places.get(r.parentId):undefined;}
    }
    if(place.kind==='BOULDER'&&place.parentPlaceId)sectors.add(place.parentPlaceId);
    const approaches=place.kind==='SECTOR'?access.approaches.filter(a=>a.owners.some(owner=>owner.sectorId===id&&
      a.paths.some(path=>path.pathId===owner.pathId&&matchesApproachPathFiltersV3(path,input.characteristicFilters)))):[];
    return RockdevAccessPlaceResponseV3Schema.parse({schemaVersion:3,contract:'topomare.rockdev.access.v3',placeId:id,placeKind:place.kind,
      parkings:access.parkings.filter(p=>p.placeIds.some(owner=>owner===id||sectors.has(owner))),unmapped:unmappedAccessForPlaces(access.unmapped,new Set([id,...sectors])),approaches,ownerContext:accessOwnerContext(approaches),historicalRoutes:[],
      network:await this.network.current(),snapRadiusMetres:await this.radius(actor),preferenceRevision:place.kind==='SECTOR'?
        place.record.access?.preferenceRevision??Math.max(1,...approaches.flatMap(a=>a.owners.filter(o=>o.sectorId===id).map(o=>o.preferenceRevision))):null});
  }
  async parkingContext(actor:string,id:string){
    const workspace=await this.workspace(actor),access=this.project(workspace),parking=access.parkings.find(p=>p.parkingId===id);
    if(!parking)throw new ClimbingTransportError(404,'record_unavailable');
    const ownerContext=accessOwnerContext(access.approaches.filter(a=>a.parkingId===id)),ids=new Set(ownerContext.map(o=>o.sectorId));
    return RockdevParkingContextV3Schema.parse({schemaVersion:3,contract:'topomare.rockdev.access.v3',parkingId:id,
      parkingRevision:parking.aggregateRevision,ownerContext,sectorNames:workspace.places.filter(p=>ids.has(p.placeId)).map(p=>({sectorId:p.placeId,name:p.name}))});
  }
  async offlineContext(actor:string,sectorIds:string[],db:PoolClient){
    const workspace=await this.workspace(actor),access=this.project(workspace),ids=new Set(sectorIds);
    const places=new Map(workspace.places.map(p=>[p.placeId,p.record]));
    for(const sectorId of sectorIds){let parent=places.get(sectorId)?.parentId;const seen=new Set<string>();
      while(parent&&!seen.has(parent)){seen.add(parent);ids.add(parent);parent=places.get(parent)?.parentId;}}
    const approaches=access.approaches.filter(a=>a.owners.some(o=>ids.has(o.sectorId))),parkings=access.parkings.filter(p=>p.placeIds.some(id=>ids.has(id)));
    const currentNetwork=await this.network.current(db),bindings=new Map<string,{releaseId:string;manifestSha256:string}>();
    if(currentNetwork)bindings.set(currentNetwork.releaseId,currentNetwork);
    for(const a of approaches)for(const segment of a.segments)for(const section of segment.sections)if(section.mode==='FOLLOW'){
      const previous=bindings.get(section.network.releaseId);if(previous&&previous.manifestSha256!==section.network.manifestSha256)
        throw new ClimbingTransportError(503,'network_evidence_conflict');bindings.set(section.network.releaseId,section.network);
    }
    const networkReleases=[];
    for(const binding of bindings.values())networkReleases.push({binding,manifest:(await this.network.manifest(binding.releaseId,binding.manifestSha256,db)).manifest});
    return RockdevOfflineApproachContextV3Schema.parse({approaches,parkings,unmapped:unmappedAccessForPlaces(access.unmapped,ids),ownerContext:accessOwnerContext(approaches),networkReleases,currentNetwork,
      snapRadiusMetres:await this.radius(actor,db),sectorPreferences:sectorIds.map(sectorId=>({sectorId,
        revision:workspace.places.find(p=>p.placeId===sectorId)?.record.access?.preferenceRevision??
          Math.max(1,...approaches.flatMap(a=>a.owners.filter(o=>o.sectorId===sectorId).map(o=>o.preferenceRevision)))}))});
  }
  async command(actor:string,raw:AccessCommand){
    const command=AccessCommandSchema.parse(raw),credential=climbingActorCredential(actor);
    const sections:ApproachSection[]=command.operation==='CREATE'?command.request.segments.flatMap(s=>s.sections):
      command.operation==='OWNERS'?command.request.newSegments.flatMap(s=>s.sections):command.operation==='SEGMENT'?command.request.sections:[];
    await this.network.validateAll(sections.filter(s=>s.mode==='FOLLOW'));
    try{return await this.owner.access(credential,command);}
    catch(error){if(error instanceof ClimbingTransportError&&error.status===409)
      throw new RockdevSharedApproachError('revision_conflict','The owner changed since this draft was saved');throw error;}
  }
}
