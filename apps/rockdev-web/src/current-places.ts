import {z} from 'zod';
import {ClimbingEditorPlaceSchema,ClimbingEditorPlacesPageSchema,ClimbingEditorPlaceDetailSchema,
  ClimbingEditorAncestorSchema,ClimbingEditorPlaceKindSchema,type ClimbingEditorPlace} from '@topomare/rockexplorer/climbing/editor-places';
import {DevelopmentStageSchema,RecordIdSchema} from '@topomare/rockexplorer/climbing/model';
import {RockdevPlaceV4Schema as HistoricalV4,RockdevPlaceV5Schema as HistoricalV5,
  RockdevPlaceDetailV6Schema as HistoricalDetail,RockdevPlaceFeedResponseSchema as HistoricalFeed,
  MapNodeViewportV1Schema as HistoricalViewport,RockdevMapChildrenPageSchema as HistoricalChildren,
  RockdevMapChildrenQuerySchema as HistoricalChildrenQuery,RockdevPlaceActionCapabilitiesSchema,
  type RockdevPlaceV4 as SavedV4,type RockdevPlaceV5 as SavedV5} from '@topomare/rockdev-contracts';
import type {RockdevPlaceBrowseEntry as SavedEntry,RockdevPlacePageResponse as SavedPage,
  RockdevPlaceInventoryItem as SavedInventory,RockdevSearchResponseV6 as SavedSearch} from '@topomare/rockdev-contracts';

/** Historical snapshots remain readable. Connected owner records use their
 * shared schema without imposing old nesting, UUID or stage restrictions. */
export type RockdevPlaceV4=SavedV4|ClimbingEditorPlace;
export type RockdevPlaceV5=SavedV5|ClimbingEditorPlace;
export const RockdevPlaceV4Schema=z.union([ClimbingEditorPlaceSchema,HistoricalV4]);
export const RockdevPlaceV5Schema=z.union([ClimbingEditorPlaceSchema,HistoricalV5]);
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
type Trail={placeId:string;name:string;kind:Exclude<RockdevPlaceKind,'BOULDER'>}[];
export type RockdevPlaceBrowseEntry=Omit<SavedEntry,'source'|'kind'|'lifecycle'|'breadcrumbs'>&{
  source:RockdevPlaceV5['source'];kind:RockdevPlaceKind;lifecycle:RockdevPlaceLifecycle;breadcrumbs:Trail};
export type RockdevPlacePageResponse=Omit<SavedPage,'places'>&{places:RockdevPlaceBrowseEntry[]};
export type RockdevPlaceInventoryItem=Extract<SavedInventory,{recordType:'CANDIDATE'}>|
  Omit<Extract<SavedInventory,{recordType:'PLACE'}>,'source'|'kind'|'lifecycle'|'breadcrumbs'>&{
    source:RockdevPlaceV5['source'];kind:RockdevPlaceKind;lifecycle:RockdevPlaceLifecycle;breadcrumbs:Trail};
export type RockdevSearchResponseV6=Omit<SavedSearch,'rockdev'>&{rockdev:Omit<SavedSearch['rockdev'],'entries'>&{
  entries:{origin:'ROCKDEV';place:RockdevPlaceBrowseEntry&{characteristics:RockdevPlaceV5['characteristics']}}[]}};
