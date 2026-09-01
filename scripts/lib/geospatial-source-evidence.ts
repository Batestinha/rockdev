import { z } from "zod";

export const GeospatialSourceEvidenceKindSchema = z.enum([
  "SOURCE_REVIEW",
  "CDD_RECEIPT",
  "BASE_DTM_ARCHIVE",
  "BASE_DTM",
  "OSM_PBF",
  "AOI_PARK",
  "AOI_LAND",
  "AOI_ACQUISITION",
  "AOI_TERRAIN_SUPPORT",
  "AOI_POSITIVE_TERRAIN",
]);
