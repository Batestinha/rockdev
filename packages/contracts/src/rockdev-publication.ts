import {z} from 'zod';
import {UuidSchema} from './shared-rockdb/common.js';

/**
 * RockDB publication readiness is an explicit curator decision, independent of development stage.
 * Readiness says whether a place may be published; delivery says what RockDB has confirmed.
 */
export const ROCKDEV_PUBLICATION_V1='rockdev.place-publication.v1' as const;
export const PublicationReadinessStateSchema=z.enum(['NOT_ENABLED','APPROVED','WITHDRAWN']);
export const PublicationDeliveryStateSchema=z.enum(['NOT_ENABLED','PENDING_PUBLICATION','PUBLISHED','UPDATES_PENDING','DELIVERY_FAILED','WITHDRAWN']);
export const PublicationPolicySchema=z.enum(['STAGE_ADVANCED','PAUSED','EXPLICIT_APPROVAL']);
export const PublicationPlaceRefSchema=z.object({placeId:UuidSchema,name:z.string().max(500),
  kind:z.enum(['REGION','AREA','SECTOR','BOULDER','SEARCH_AREA','LOW_CLIFF','CLIFF_TO_APRON'])}).strict();
export const PublicationReadinessV1Schema=z.object({
  state:PublicationReadinessStateSchema,revision:z.number().int().nonnegative().safe(),
  approvalId:UuidSchema.nullable(),approvedRevision:z.number().int().positive().safe().nullable(),
  approvedBy:UuidSchema.nullable(),approvedAt:z.string().datetime({offset:true}).nullable(),
  withdrawnBy:UuidSchema.nullable(),withdrawnAt:z.string().datetime({offset:true}).nullable(),
  origin:z.enum(['CURATOR','V1_MIGRATION']).nullable(),
}).strict();
export const PlacePublicationStatusV1Schema=z.object({
  contract:z.literal(ROCKDEV_PUBLICATION_V1),placeId:UuidSchema,
  /** Producer mode: stage-based v1 until cutover, paused during it, explicit approval afterwards. */
  policy:z.enum(['STAGE_ADVANCED','PAUSED','EXPLICIT_APPROVAL']),
  readiness:PublicationReadinessV1Schema,delivery:PublicationDeliveryStateSchema,
  /** Producer policy: STAGE_ADVANCED before cutover (advanced places publish), PAUSED during cutover, EXPLICIT_APPROVAL after. */
  policy:PublicationPolicySchema,
  /** Present only while the place is published as supporting context for another approved place. */
  contextFor:z.array(PublicationPlaceRefSchema).max(100),
  eligible:z.boolean(),ineligibleReason:z.enum(['RETIRED','BUSTED','ARCHIVED','DELETED','QUARANTINED']).nullable(),
  lastConfirmedAt:z.string().datetime({offset:true}).nullable(),lastError:z.string().max(200).nullable(),
  pendingMedia:z.number().int().nonnegative(),
  /** Source-scoped RockDB explorer identity; null until RockDB confirms the place. */
  rockdbItemId:z.string().regex(/^rockdev:[0-9a-f-]{36}:[0-9a-f-]{36}$/u).nullable(),
  canChange:z.boolean(),
}).strict();
export const PublicationPreviewV1Schema=z.object({
  contract:z.literal(ROCKDEV_PUBLICATION_V1),placeId:UuidSchema,action:z.enum(['APPROVE','WITHDRAW']),
  readinessRevision:z.number().int().nonnegative().safe(),
  place:PublicationPlaceRefSchema,parents:z.array(PublicationPlaceRefSchema).max(40),
  photos:z.number().int().nonnegative(),topos:z.number().int().nonnegative(),problems:z.number().int().nonnegative(),
  approaches:z.number().int().nonnegative(),parkings:z.number().int().nonnegative(),
  /** Descendants are listed so the curator knows they are not included without their own approval. */
  excludedDescendants:z.number().int().nonnegative(),
  /** For withdrawal: shared context that stays published because another approved place needs it. */
  retainedContext:z.array(PublicationPlaceRefSchema).max(100),
}).strict();
export const PublicationMutationV1Schema=z.object({
  idempotencyKey:UuidSchema,expectedRevision:z.number().int().nonnegative().safe(),
}).strict();
export type PublicationReadinessV1=z.infer<typeof PublicationReadinessV1Schema>;
export type PlacePublicationStatusV1=z.infer<typeof PlacePublicationStatusV1Schema>;
export type PublicationPreviewV1=z.infer<typeof PublicationPreviewV1Schema>;
export type PublicationMutationV1=z.infer<typeof PublicationMutationV1Schema>;
export type PublicationPolicy=z.infer<typeof PublicationPolicySchema>;
export type PublicationDeliveryState=z.infer<typeof PublicationDeliveryStateSchema>;

/** Bounded, permission-filtered feed of server-side work for My work and Activity. Device-local drafts are merged by the client. */
export const ROCKDEV_WORK_FEED_V1='rockdev.work-feed.v1' as const;
export const WorkItemKindSchema=z.enum(['RECENT_EDIT','NEEDS_PHOTOS','INCOMPLETE_TOPO','OSM_CONTRIBUTION','PUBLICATION','SCAN','DRAWING_VERIFICATION']);
export const WorkItemStatusSchema=z.enum(['NEEDS_ATTENTION','RUNNING','RECENT']);
export const WorkItemV1Schema=z.object({
  id:z.string().min(1).max(200),kind:WorkItemKindSchema,status:WorkItemStatusSchema,
  title:z.string().max(500),detail:z.string().max(1000),updatedAt:z.string().datetime({offset:true}),
  /** Resume destination, expressed as workspace URL parameters. */
  resume:z.object({panel:z.enum(['paths','discovery','offline','work']).nullable(),place:UuidSchema.nullable(),
    tab:z.enum(['overview','access','media','sync','rockdb']).nullable(),pathView:z.enum(['trails','approaches','parking','osm']).nullable(),
    photo:UuidSchema.nullable(),problem:UuidSchema.nullable(),candidate:UuidSchema.nullable()}).strict(),
}).strict();
export const WorkFeedV1Schema=z.object({contract:z.literal(ROCKDEV_WORK_FEED_V1),generatedAt:z.string().datetime({offset:true}),
  items:z.array(WorkItemV1Schema).max(200),limited:z.boolean()}).strict();
export type WorkItemV1=z.infer<typeof WorkItemV1Schema>;
export type WorkFeedV1=z.infer<typeof WorkFeedV1Schema>;
