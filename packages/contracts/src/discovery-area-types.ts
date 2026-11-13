import { z } from "zod";

/** Search-area subtype. Direct kinds have none and are presented as boulders. */
export const DiscoveryAreaTypeSchema = z.enum(["COMPLEX_CLUSTER", "ROCKFALL_RECEIVING", "EXPOSED_BEDROCK", "UNCLASSIFIED"]);
export type DiscoveryAreaType = z.infer<typeof DiscoveryAreaTypeSchema>;

/** What a search area searches for (user, 2026-11-12): boulders or cliffs. Its map marker is a magnifying glass over
 * a boulder or over a cliff. Areas saved before this was recorded search for boulders. */
export const SearchAreaTargetSchema = z.enum(["BOULDERS", "CLIFFS"]);
export type SearchAreaTarget = z.infer<typeof SearchAreaTargetSchema>;

/** How a saved search area came to exist: reviewed from a candidate, or drawn by a person; and what it searches for. */
export const SearchAreaProspectSchema = z.object({
  origin: z.enum(["CANDIDATE", "MANUAL"]), areaType: DiscoveryAreaTypeSchema.nullable(),
  foundBoulders: z.number().int().nonnegative(),
  target: SearchAreaTargetSchema.optional(),
}).strict().refine(p => p.origin === "CANDIDATE" || p.areaType === null, "manual search areas have no candidate area type");
export type SearchAreaProspect = z.infer<typeof SearchAreaProspectSchema>;
