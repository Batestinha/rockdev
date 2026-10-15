import {z} from 'zod';
import {UuidSchema} from './common.js';
import {OverlayLayerSchema} from './rockdev-overlays.js';
export const ROCK_TYPES_OVERLAY_ID='efc0df03-936b-5a52-9b8b-61c983706de3';
export const OVERLAY_DETAIL_LEVELS=[0,5,8,11,14,18] as const;
export const OverlaySourceBindingSchema=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('LAND'),key:z.enum(['cos2025','ifap-baldios2025']),releaseId:UuidSchema}).strict(),
  z.object({kind:z.literal('SOURCE'),sourceId:UuidSchema,snapshotId:UuidSchema}).strict(),
  z.object({kind:z.literal('GEOLOGY'),releaseId:UuidSchema,revision:z.string().regex(/^[0-9]{1,18}$/)}).strict(),
]);
export type OverlaySourceBinding=z.infer<typeof OverlaySourceBindingSchema>;
export const OverlayLayerV2Schema=OverlayLayerSchema.extend({displayReleaseId:UuidSchema.nullable(),
  sourceBindings:z.array(OverlaySourceBindingSchema).max(32),geologyRevision:z.string().regex(/^[0-9]{1,18}$/).nullable()}).strict();
export type OverlayLayerV2=z.infer<typeof OverlayLayerV2Schema>;
export const OverlayCatalogV2Schema=z.object({schemaVersion:z.literal(2),layers:z.array(OverlayLayerV2Schema).max(200)}).strict();
