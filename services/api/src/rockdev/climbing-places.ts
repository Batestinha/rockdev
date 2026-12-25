import {z} from 'zod';
import {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingEditorPlacesQuerySchema,type ClimbingEditorPlacesQuery} from '@topomare/rockexplorer/climbing/editor-places';
import {RecordIdSchema} from '@topomare/rockexplorer/climbing/model';
import {isPositionedRockKind} from '@topomare/rockexplorer/climbing/container-definitions';
import {ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';
import {ClimbingEditorPlaceMutationSchema} from '@topomare/rockexplorer/climbing/editor-places';
import type {ClimbingCommandBatch} from '@topomare/rockexplorer/climbing/record-state';
import {CreatePlaceCommandSchema} from '@topomare/rockexplorer/climbing/place-command';
import {RockdevBoulderCreateV3RequestSchema,RockdevBoulderPositionRequestSchema,RockdevPlaceGeometryUpdateRequestSchema,
  RockdevPlaceTransitionV2RequestSchema,RockdevPlaceDeleteRequestSchema,RockdevSearchAreaRadiusRequestSchema,RockdevPlaceBoundaryResetRequestSchema} from '@topomare/rockdev-contracts';
import {DevelopmentStageSchema} from '@topomare/rockexplorer/climbing/model';
import {createHash} from 'node:crypto';

/** Existing editor URLs transport one owner projection. No local place query,
 * name replacement or source-specific semantic fallback belongs on this path. */
export class ClimbingPlaces{
  constructor(private readonly owner:ClimbingClient){}
  private async execute(credential:string,batch:ClimbingCommandBatch){
    const receipt=await this.owner.batch(credential,batch),record=receipt.records[0]!;
    // Fetch the currently authorized shared presentation after acknowledgement.
    // A concurrently changed record is shown with its current revision; the
    // receipt sequence still identifies this exact, replayable command.
    const detail=await this.owner.editorPlace(credential,record.id);
    return ClimbingEditorPlaceMutationSchema.parse({place:detail.place,replayed:receipt.replayed,sequence:receipt.sequence});
  }
  async position(credential:string,id:string,raw:unknown){
    const body=RockdevBoulderPositionRequestSchema.parse(raw);
    return this.execute(credential,{mutationId:body.mutationId,...(body.reason?{reason:body.reason}:{}),commands:[{
      operation:'POSITION',id:RecordIdSchema.parse(id),expectedRevision:body.expectedAggregateRevision,position:body.location,
      horizontalUncertaintyMetres:body.accuracyMetres??null,method:body.positionSource,observedAt:body.observedAt??null}]});
  }
  stage(credential:string,id:string,raw:unknown,observedAt:string|null=null){
    const body=RockdevPlaceTransitionV2RequestSchema.extend({lifecycle:DevelopmentStageSchema}).parse(raw);
    return this.execute(credential,{mutationId:body.mutationId,...(body.reason?{reason:body.reason}:{}),commands:[{
      operation:'STAGE',id:RecordIdSchema.parse(id),expectedRevision:body.expectedAggregateRevision,stage:body.lifecycle,observedAt}]});
  }
  geometry(credential:string,id:string,raw:unknown){
    // A container's drawn boundary can be handed back to its members: no outline is sent, only the revisions.
    if(raw&&typeof raw==='object'&&(raw as {automatic?:unknown}).automatic===true){
      const body=RockdevPlaceBoundaryResetRequestSchema.parse(raw);
      return this.execute(credential,{mutationId:body.mutationId,reason:body.reason,commands:[{
        operation:'GEOMETRY',id:RecordIdSchema.parse(id),expectedRevision:body.expectedAggregateRevision,point:null,footprint:null}]});
    }
    const body=RockdevPlaceGeometryUpdateRequestSchema.parse(raw);
    return this.execute(credential,{mutationId:body.mutationId,...(body.reason?{reason:body.reason}:{}),commands:[{
      operation:'GEOMETRY',id:RecordIdSchema.parse(id),expectedRevision:body.expectedAggregateRevision,point:body.labelPoint,footprint:body.footprint}]});
  }
  radius(credential:string,id:string,raw:unknown){
    const body=RockdevSearchAreaRadiusRequestSchema.parse(raw);
    return this.execute(credential,{mutationId:body.mutationId,commands:[{operation:'SEARCH_AREA_RADIUS',id:RecordIdSchema.parse(id),
      expectedRevision:body.expectedAggregateRevision,radiusMetres:body.radiusMetres}]});
  }
  archive(credential:string,id:string,raw:unknown){
    const body=RockdevPlaceDeleteRequestSchema.parse(raw);
    return this.execute(credential,{mutationId:body.mutationId,commands:[{operation:'STAGE',id:RecordIdSchema.parse(id),
      expectedRevision:body.expectedAggregateRevision,stage:'ARCHIVED',observedAt:null}]});
  }
  create(credential:string,actor:string,raw:unknown,pointProposal=false){
    const object=z.record(z.unknown()).parse(raw),kind=pointProposal?object.kind:'BOULDER';
    if(kind!=='BOULDER'&&kind!=='SEARCH_AREA')throw new ClimbingTransportError(409,'manual_groups_retired');
    const {kind:_kind,...input}=object;
    const body=kind==='BOULDER'?RockdevBoulderCreateV3RequestSchema.innerType().extend({parentPlaceId:RecordIdSchema.nullable().default(null)})
      .refine(value=>(value.location===undefined)===(value.positionSource===undefined),'A position requires its measurement method').parse(input):
      z.object({mutationId:z.string().uuid(),name:CreatePlaceCommandSchema.shape.name,location:CreatePlaceCommandSchema.shape.position.unwrap(),
        radiusMetres:CreatePlaceCommandSchema.shape.radiusMetres.unwrap().default(25),searchTarget:z.enum(['BOULDERS','CLIFFS']).default('BOULDERS')}).strict().parse(input);
    const h=createHash('sha256').update(JSON.stringify(['rockdev:create-place',actor,body.mutationId])).digest('hex');
    const id=`${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;
    return this.execute(credential,{mutationId:body.mutationId,commands:[CreatePlaceCommandSchema.parse({operation:'CREATE_PLACE',id,
      kind:'featureKind' in body?body.featureKind:'SEARCH_AREA',name:body.name,description:'notes' in body?body.notes??'':'',
      parentId:'parentPlaceId' in body?body.parentPlaceId:null,expectedParentRevision:'expectedParentAggregateRevision' in body?body.expectedParentAggregateRevision:null,
      position:body.location??null,horizontalUncertaintyMetres:null,method:'positionSource' in body?body.positionSource??'MANUAL':'MANUAL',observedAt:null,
      radiusMetres:'radiusMetres' in body?body.radiusMetres:null,...('searchTarget' in body?{searchTarget:body.searchTarget==='CLIFFS'?'CLIFF':'BOULDER'}:{})})]});
  }
  private query(view:ClimbingEditorPlacesQuery['view'],raw:unknown){
    const input=z.record(z.unknown()).parse(raw),{parentPlaceId,rootPlaceId,ancestorPlaceId,lifecycle,includeArchived,includeBusted,...query}=input;
    const boolean=z.union([z.boolean(),z.enum(['true','false']).transform(v=>v==='true')]);
    return ClimbingEditorPlacesQuerySchema.parse({...query,view,...(view==='VIEWPORT'?{archive:'ACTIVE'}:{}),
      ...(parentPlaceId!==undefined?{parent:RecordIdSchema.parse(parentPlaceId)}:{}),
      ...(rootPlaceId!==undefined||ancestorPlaceId!==undefined?{root:RecordIdSchema.parse(rootPlaceId??ancestorPlaceId)}:{}),
      ...(lifecycle!==undefined?{stage:DevelopmentStageSchema.parse(lifecycle)}:{}),
      ...(view!=='VIEWPORT'&&includeArchived!==undefined&&query.archive===undefined?{archive:boolean.parse(includeArchived)?'ALL':'ACTIVE'}:{}),
      ...(includeBusted!==undefined?{includeBusted:boolean.parse(includeBusted)}:{})});
  }
  page(credential:string,view:ClimbingEditorPlacesQuery['view'],raw:unknown){return this.owner.editorPlaces(credential,this.query(view,raw));}
  list(credential:string,view:ClimbingEditorPlacesQuery['view'],raw:unknown){return this.owner.editorPlaceList(credential,this.query(view,raw));}
  async detail(credential:string,id:string){
    const result=await this.owner.editorPlace(credential,RecordIdSchema.parse(id)),physical=isPositionedRockKind(result.place.kind);
    // These are transport capabilities, not grants. The owner checks the exact
    // mutation permission and revision again when the person acts.
    const direct={transport:'DIRECT' as const},blocked={transport:'BLOCKED' as const,reason:'invalid_place_kind' as const};
    return {...result,capabilities:{rename:direct,lifecycle:direct,position:physical?direct:blocked,
      // A container's boundary can be drawn; a rock's shape is its position.
      geometry:physical?blocked:direct}};
  }
}
