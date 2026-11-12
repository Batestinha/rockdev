import {z} from 'zod';
import {IsoDateTimeSchema} from './common.js';
import {FactReferenceV1Schema,SourceSpatialObservationV1Schema,SpatialFactFeedQueryV1Schema} from './shared-rockdb/spatial-observations.js';
export const CatalogScoutingContextQueryV1Schema=SpatialFactFeedQueryV1Schema.innerType().pick({bbox:true})
  .extend({bbox:z.string().min(7).max(160)}).strict().superRefine((q,c)=>{
    const checked=SpatialFactFeedQueryV1Schema.safeParse(q);if(!checked.success)for(const i of checked.error.issues)c.addIssue(i);
  });
export const CatalogScoutingEvidenceV1Schema=z.object({reference:FactReferenceV1Schema,
  name:z.string().max(100000).nullable(),kind:z.enum(['FEATURE_POSITION','BOULDER_AREA','CLIFF_POSITION','ROPED_AREA','CLIMBING_CONTEXT','ACCESS_CONTEXT']),
  location:SourceSpatialObservationV1Schema,unlocatedBoulderCount:z.number().int().nonnegative(),
  // Present only for roped evidence, so earlier readers keep parsing boulder evidence.
  unlocatedRouteCount:z.number().int().positive().optional(),
  independentOfScanner:z.boolean(),qualificationLabel:z.literal(false)}).strict();
export const CatalogScoutingContextV1Schema=z.object({schemaVersion:z.literal(1),contract:z.literal('rockdev.catalog-scouting-context.v1'),
  through:z.number().int().nonnegative().safe(),complete:z.boolean(),readAt:IsoDateTimeSchema,
  items:z.array(CatalogScoutingEvidenceV1Schema).max(5000)}).strict();
export type CatalogScoutingEvidenceV1=z.infer<typeof CatalogScoutingEvidenceV1Schema>;
