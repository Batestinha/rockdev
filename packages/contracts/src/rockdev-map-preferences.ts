import {z} from 'zod';
import {UuidSchema} from './common.js';

export const RockdevPoiCategorySchema=z.enum(['OUTDOORS','TRANSPORT','FACILITIES','FOOD','STAY','OTHER']);
export type RockdevPoiCategory=z.infer<typeof RockdevPoiCategorySchema>;
export const ROCKDEV_POI_CATEGORIES=RockdevPoiCategorySchema.options;
export const DEFAULT_ROCKDEV_POI_CATEGORIES:readonly RockdevPoiCategory[]=['OUTDOORS'];
export const RockdevMapPreferencesPatchSchema=z.object({
  mutationId:UuidSchema,
  categories:z.record(RockdevPoiCategorySchema,z.boolean()).refine(value=>Object.keys(value).length>0,'Change at least one category'),
}).strict();
export const RockdevMapPreferencesSchema=z.object({
  schemaVersion:z.literal(1),actorId:UuidSchema,
  categories:z.array(RockdevPoiCategorySchema).max(6).refine(value=>new Set(value).size===value.length),
}).strict();
export type RockdevMapPreferences=z.infer<typeof RockdevMapPreferencesSchema>;
export type RockdevMapPreferencesPatch=z.infer<typeof RockdevMapPreferencesPatchSchema>;
