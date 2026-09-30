import {z} from 'zod';
import {UuidSchema,Sha256Schema,IsoDateTimeSchema} from './common.js';
export const RockdevCatalogBindingsRequestSchema=z.object({mutationId:UuidSchema,expectedSnapshotSha256:Sha256Schema}).strict();
export const RockdevCatalogBindingsResponseSchema=z.object({snapshotId:UuidSchema,snapshotSha256:Sha256Schema,
  catalogProposalId:UuidSchema,receiptSha256:Sha256Schema,importedAt:IsoDateTimeSchema,replayed:z.boolean(),
  bindings:z.array(z.object({resourceKind:z.enum(['CONTAINER_PLACE','BOULDER','TOPO_LINE','PARKING','SECTOR_ACCESS_POINT','APPROACH_ROUTE','APPROACH']),
    resourceId:UuidSchema,catalogEntityId:UuidSchema,catalogVersion:z.number().int().positive().safe()}).strict()).max(80)}).strict();
export type RockdevCatalogBindingsRequest=z.infer<typeof RockdevCatalogBindingsRequestSchema>;
export type RockdevCatalogBindingsResponse=z.infer<typeof RockdevCatalogBindingsResponseSchema>;
