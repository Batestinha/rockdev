import { z } from "zod";

/** Search-area subtype. Direct kinds have none and are presented as boulders. */
export const DiscoveryAreaTypeSchema = z.enum(["COMPLEX_CLUSTER", "ROCKFALL_RECEIVING", "EXPOSED_BEDROCK", "UNCLASSIFIED"]);
export type DiscoveryAreaType = z.infer<typeof DiscoveryAreaTypeSchema>;

/** How a saved search area came to exist: reviewed from a candidate, or drawn by a person. */
export const SearchAreaProspectSchema = z.object({
  origin: z.enum(["CANDIDATE", "MANUAL"]), areaType: DiscoveryAreaTypeSchema.nullable(),
  foundBoulders: z.number().int().nonnegative(),
}).strict().refine(p => p.origin === "CANDIDATE" || p.areaType === null, "manual search areas have no candidate area type");
export type SearchAreaProspect = z.infer<typeof SearchAreaProspectSchema>;
