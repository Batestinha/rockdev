import {z} from 'zod';
import type {Verification} from '@topomare/rockexplorer';
import {PendingGuideMapsSchema} from '@topomare/rockexplorer/climbing/ingestion-preparation';
type PendingGuideMaps=z.infer<typeof PendingGuideMapsSchema>;
import {ClimbingEditorPlaceSchema,ClimbingEditorPlacesPageSchema,ClimbingEditorPlaceDetailSchema,
  ClimbingEditorAncestorSchema,ClimbingEditorPlaceKindSchema,ClimbingEditorPlaceMutationSchema,ClimbingEditorPlaceListSchema,ClimbingEditorPlaceListEntrySchema,type ClimbingEditorPlace} from '@topomare/rockexplorer/climbing/editor-places';
import {ParentCandidatesQuerySchema,ParentCandidatesSchema} from '@topomare/rockexplorer/climbing/parent-candidates';
import {DevelopmentStageSchema,RecordIdSchema} from '@topomare/rockexplorer/climbing/model';
import {RockdevPlaceV4Schema as HistoricalV4,RockdevPlaceV5Schema as HistoricalV5,
  RockdevPlaceDetailV6Schema as HistoricalDetail,RockdevPlaceFeedResponseSchema as HistoricalFeed,
  MapNodeViewportV1Schema as HistoricalViewport,RockdevMapChildrenPageSchema as HistoricalChildren,
  RockdevMapChildrenQuerySchema as HistoricalChildrenQuery,RockdevPlaceActionCapabilitiesSchema,
  RockdevPlaceMutationResponseSchema as HistoricalMutation,RockdevPlaceTransitionV2RequestSchema as HistoricalTransition,
  RockdevBoulderCreateV3RequestSchema as HistoricalCreate,RockdevSearchAreaRadiusCommitSchema as HistoricalRadius,
  RockdevPlaceTreeQuerySchema as HistoricalTree,RockdevParentCandidatesResponseSchema as HistoricalParents,
  RockdevPlacePageResponseSchema as HistoricalPage,RockdevPlaceChildrenQuerySchema as HistoricalChildrenPage,
  RockdevPlaceSearchQuerySchema as HistoricalSearchPage,
  type RockdevPlaceV4 as SavedV4,type RockdevPlaceV5 as SavedV5} from '@topomare/rockdev-contracts';
import type {RockdevPlaceBrowseEntry as SavedEntry,RockdevPlacePageResponse as SavedPage,
  RockdevPlaceInventoryItem as SavedInventory,RockdevSearchResponseV6 as SavedSearch} from '@topomare/rockdev-contracts';

/** Historical snapshots remain readable. Connected owner records use their
 * shared schema without imposing old nesting, UUID or stage restrictions. */
export type RockdevPlaceV4=SavedV4|ClimbingEditorPlace;
export type RockdevPlaceV5=SavedV5|ClimbingEditorPlace;
export const RockdevPlaceV4Schema=z.union([ClimbingEditorPlaceSchema,HistoricalV4]);
export const RockdevPlaceV5Schema=z.union([ClimbingEditorPlaceSchema,HistoricalV5]);
export type RockdevPlaceMutationResponse={place:RockdevPlaceV5;replayed:boolean;sequence?:string};
export const RockdevPlaceMutationResponseSchema:z.ZodType<RockdevPlaceMutationResponse,z.ZodTypeDef,unknown>=z.union([ClimbingEditorPlaceMutationSchema,HistoricalMutation]);
export const RockdevPlaceTransitionV2RequestSchema=HistoricalTransition.extend({lifecycle:DevelopmentStageSchema});
export const RockdevBoulderCreateV3RequestSchema=HistoricalCreate.innerType().extend({parentPlaceId:RecordIdSchema.nullable().default(null)})
  .superRefine((value,ctx)=>{
    if((value.parentPlaceId===null)!==(value.expectedParentAggregateRevision===null))ctx.addIssue({code:'custom',message:'A parent requires its revision'});
    if((value.location===undefined)!==(value.positionSource===undefined))ctx.addIssue({code:'custom',message:'A position requires its measurement method'});
  });
export const RockdevSearchAreaRadiusCommitSchema=HistoricalRadius.extend({placeId:RecordIdSchema});
export const RockdevPlaceTreeQuerySchema=HistoricalTree.extend({rootPlaceId:RecordIdSchema.optional()});
export const RockdevParentCandidateQuerySchema=ParentCandidatesQuerySchema;
export const RockdevParentCandidatesResponseSchema=z.union([ParentCandidatesSchema,HistoricalParents]);
export type RockdevParentCandidatesResponse=z.infer<typeof RockdevParentCandidatesResponseSchema>;
const PlacePageWire=z.union([ClimbingEditorPlaceListSchema,HistoricalPage]);
export const RockdevPlacePageResponseSchema=PlacePageWire.transform(normalizePlacePage);
export const RockdevPlaceChildrenQuerySchema=HistoricalChildrenPage.extend({parentPlaceId:RecordIdSchema.optional(),cursor:z.string().max(512).optional()});
const SearchPage=HistoricalSearchPage.extend({ancestorPlaceId:RecordIdSchema.optional(),cursor:z.string().max(512).optional(),
  kind:ClimbingEditorPlaceKindSchema.optional(),lifecycle:DevelopmentStageSchema.optional()});
export function currentPlacePageScope(mode:'CHILDREN'|'SEARCH',raw:unknown){
  if(mode==='CHILDREN'){
    const q=RockdevPlaceChildrenQuerySchema.parse(raw);
    return {mode,parentPlaceId:q.parentPlaceId??null,ancestorPlaceId:null,q:'',kind:null,lifecycle:null,
      includeArchived:q.includeArchived,cursor:q.cursor??null,limit:q.limit,...(q.includeBusted!==undefined?{includeBusted:q.includeBusted}:{})};
  }
  const q=SearchPage.parse(raw);return {mode,parentPlaceId:null,ancestorPlaceId:q.ancestorPlaceId??null,q:q.q,kind:q.kind??null,lifecycle:q.lifecycle??null,
    includeArchived:q.includeArchived,cursor:q.cursor??null,limit:q.limit,...(q.includeBusted!==undefined?{includeBusted:q.includeBusted}:{})};
}
export const RockdevPlaceKindSchema=ClimbingEditorPlaceKindSchema;
export type RockdevPlaceKind=z.infer<typeof RockdevPlaceKindSchema>;
export const RockdevPlaceLifecycleSchema=DevelopmentStageSchema;
export type RockdevPlaceLifecycle=z.infer<typeof RockdevPlaceLifecycleSchema>;
export const RockdevPlaceFeedResponseSchema=z.union([ClimbingEditorPlacesPageSchema,HistoricalFeed]);
export type RockdevPlaceFeedResponse={places:RockdevPlaceV5[];truncated:boolean;schemaVersion?:number;contract?:string};
export const MapNodeViewportV1Schema=z.union([ClimbingEditorPlacesPageSchema,HistoricalViewport]);
export const RockdevMapChildrenPageSchema=z.union([ClimbingEditorPlacesPageSchema,HistoricalChildren]);
export const RockdevMapChildrenQuerySchema=HistoricalChildrenQuery.innerType().extend({parentPlaceId:RecordIdSchema.optional(),cursor:z.string().min(1).max(512).optional()});
export const RockdevPlaceDetailV6Schema=z.union([
  ClimbingEditorPlaceDetailSchema.extend({capabilities:RockdevPlaceActionCapabilitiesSchema}),HistoricalDetail]);
export type RockdevPlaceDetailV6=z.infer<typeof RockdevPlaceDetailV6Schema>;
export const RockdevPlaceAncestorSchema=ClimbingEditorAncestorSchema;
export type RockdevPlaceAncestor=z.infer<typeof RockdevPlaceAncestorSchema>;
export type {MapNodeV1} from '@topomare/rockexplorer/map/hierarchy';

// In-memory views used by historical offline screens. These are not new wire
// contracts and never replace validation of a downloaded historical snapshot.
type Trail={placeId:string;name:string;kind:Exclude<RockdevPlaceKind,'BOULDER'>;verification?:Verification;guideMaps?:PendingGuideMaps}[];
export type RockdevPlaceBrowseEntry=Omit<SavedEntry,'source'|'kind'|'lifecycle'|'breadcrumbs'>&{
  source:RockdevPlaceV5['source'];kind:RockdevPlaceKind;lifecycle:RockdevPlaceLifecycle;breadcrumbs:Trail;verification?:Verification;guideMaps?:PendingGuideMaps;
  characteristics?:RockdevPlaceV5['characteristics']};
type OwnerPlacePage=z.infer<typeof ClimbingEditorPlaceListSchema>;
type OwnerBrowseEntry=z.infer<typeof ClimbingEditorPlaceListEntrySchema>;
type WireTrailEntry=SavedEntry['breadcrumbs'][number]|OwnerBrowseEntry['breadcrumbs'][number]|Trail[number];
export type RockdevPlacePageResponse=(Omit<SavedPage,'places'|'scope'>&{scope:SavedPage['scope']|ReturnType<typeof currentPlacePageScope>;places:RockdevPlaceBrowseEntry[]})|
  (Omit<OwnerPlacePage,'places'>&{places:RockdevPlaceBrowseEntry[]});

/** Both codecs validate their own wire format before this view is constructed.
 * Zod optional members can be explicitly undefined in the current SDK. The
 * in-memory view omits only absent members; every supplied mark, map assessment,
 * identity and location survives unchanged, including a real null point. */
export function normalizePlaceBrowseEntry(entry:SavedEntry|OwnerBrowseEntry|RockdevPlaceBrowseEntry):RockdevPlaceBrowseEntry{
  const verification='verification' in entry?entry.verification:undefined;
  const guideMaps='guideMaps' in entry?entry.guideMaps:undefined;
  const characteristics='characteristics' in entry?entry.characteristics:undefined;
  const parents:readonly WireTrailEntry[]=entry.breadcrumbs;
  const breadcrumbs:Trail=parents.map(parent=>{
    const mark='verification' in parent?parent.verification:undefined;
    const maps='guideMaps' in parent?parent.guideMaps:undefined;
    return {placeId:parent.placeId,kind:parent.kind,name:parent.name,...(mark!==undefined?{verification:mark}:{}),...(maps!==undefined?{guideMaps:maps}:{})};
  });
  return {placeId:entry.placeId,name:entry.name,kind:entry.kind,source:entry.source,lifecycle:entry.lifecycle,
    parentPlaceId:entry.parentPlaceId,depth:entry.depth,location:entry.location,hasChildren:entry.hasChildren,
    ...(entry.featureKind!==undefined?{featureKind:entry.featureKind}:{}),breadcrumbs,
    ...(verification!==undefined?{verification}:{}),...(guideMaps!==undefined?{guideMaps}:{}),
    ...(characteristics!==undefined?{characteristics}:{})};
}

function normalizePlacePage(page:z.infer<typeof PlacePageWire>):RockdevPlacePageResponse{
  const places=page.places.map(normalizePlaceBrowseEntry);
  return 'scope' in page?{...page,places}:{...page,places};
}
export type RockdevPlaceInventoryItem=Extract<SavedInventory,{recordType:'CANDIDATE'}>|
  Omit<Extract<SavedInventory,{recordType:'PLACE'}>,'source'|'kind'|'lifecycle'|'breadcrumbs'>&{
    source:RockdevPlaceV5['source'];kind:RockdevPlaceKind;lifecycle:RockdevPlaceLifecycle;breadcrumbs:Trail};
export type RockdevSearchResponseV6=Omit<SavedSearch,'rockdev'|'query'>&{query:Omit<SavedSearch['query'],'kind'|'lifecycle'>&{kind?:RockdevPlaceKind|undefined;lifecycle?:RockdevPlaceLifecycle|undefined};rockdev:Omit<SavedSearch['rockdev'],'entries'>&{
  entries:{origin:'ROCKDEV';place:RockdevPlaceBrowseEntry&{characteristics:RockdevPlaceV5['characteristics']}}[]}};
