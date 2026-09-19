import {z} from 'zod';
import {UuidSchema} from './common.js';

export const RockdevActorLabelsRequestSchema=z.object({ids:z.array(UuidSchema).max(100)}).strict();
export const RockdevActorLabelsResponseSchema=z.object({labels:z.array(z.object({
  id:UuidSchema,displayName:z.string().trim().min(1).max(240),
}).strict()).max(100)}).strict();
