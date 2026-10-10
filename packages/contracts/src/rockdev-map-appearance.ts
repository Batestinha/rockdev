import {z} from 'zod';
import {IsoDateTimeSchema,UuidSchema} from './common.js';

export const ContainerBoundaryColorSchema=z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a six-digit hex color, such as #F4511E')
  .transform(value=>value.toUpperCase());
export const ContainerBoundaryColorsSchema=z.object({
  REGION:ContainerBoundaryColorSchema,AREA:ContainerBoundaryColorSchema,SECTOR:ContainerBoundaryColorSchema,
}).strict();
export type ContainerBoundaryColors=Readonly<z.infer<typeof ContainerBoundaryColorsSchema>>;
export const DEFAULT_CONTAINER_BOUNDARY_COLORS:ContainerBoundaryColors=Object.freeze({REGION:'#A855F7',AREA:'#22D3EE',SECTOR:'#F4511E'});
export const RockdevMapAppearanceV1Schema=z.object({
  schemaVersion:z.literal(1),revision:z.number().int().positive().safe(),containerColors:ContainerBoundaryColorsSchema,
  updatedAt:IsoDateTimeSchema,updatedBy:UuidSchema.nullable(),
}).strict();
export type RockdevMapAppearanceV1=z.infer<typeof RockdevMapAppearanceV1Schema>;
export const RockdevMapAppearanceUpdateV1Schema=z.object({
  expectedRevision:z.number().int().positive().safe(),mutationId:UuidSchema,containerColors:ContainerBoundaryColorsSchema,
}).strict();
export type RockdevMapAppearanceUpdateV1=z.infer<typeof RockdevMapAppearanceUpdateV1Schema>;
