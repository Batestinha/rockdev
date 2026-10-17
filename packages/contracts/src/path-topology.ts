import {z} from 'zod';
import {UuidSchema} from './common.js';

export const PathOsmOriginSchema=z.enum(['https://www.openstreetmap.org','https://master.apis.dev.openstreetmap.org']);
const OsmId=z.number().int().positive().safe();
export const PathTopologySchema=z.object({
  nodeIds:z.array(UuidSchema).min(2).max(16384),
  osm:z.object({origin:PathOsmOriginSchema,wayId:OsmId,version:OsmId,
    nodeIds:z.array(OsmId.nullable()).min(2).max(4096)}).strict().optional(),
}).strict();
export type PathTopology=z.infer<typeof PathTopologySchema>;
export const PathNodeTraversalSchema=z.object({fromNodeId:UuidSchema,toNodeId:UuidSchema,
  fromOccurrence:z.number().int().min(0).max(4095).optional(),toOccurrence:z.number().int().min(0).max(4095).optional()}).strict();
export type PathNodeTraversal=z.infer<typeof PathNodeTraversalSchema>;
export const PathTagsSchema=z.record(z.string().min(1).max(255),z.string().max(255))
  .refine(tags=>Object.keys(tags).length<=100,'At most 100 tags are supported');
export const PATH_SAC_SCALES=['strolling','hiking','mountain_hiking','demanding_mountain_hiking','alpine_hiking','demanding_alpine_hiking','difficult_alpine_hiking'] as const;
