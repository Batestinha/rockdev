import {z} from "zod";
import {Sha256Schema} from "@topomare/rockdev-contracts";
const Size=z.number().int().positive().max(64*1024**3);
export const TerrainRenderReceiptSchema=z.object({
  schemaVersion:z.literal(2),contract:z.literal("topomare.rockdev.visualization-terrain-receipt.v2"),
  sourceReleaseId:z.string().trim().min(1).max(255),sourceSha256:Sha256Schema,fallbackSourceSha256:Sha256Schema.nullable(),
  landMaskSha256:Sha256Schema,landMaskByteSize:Size,coverageSha256:Sha256Schema,coverageByteSize:Size,
  builderImageDigest:z.string().regex(/^sha256:[a-f0-9]{64}$/u),implementationSha256:Sha256Schema,
  algorithm:z.literal("BILATERAL_SIGMA1_RANGE1_5_RADIUS3_TERRARIUM_V2"),sigmaPixels:z.literal(1),rangeSigmaMetres:z.literal(1.5),radiusPixels:z.literal(3),
  archiveBoundaryRule:z.literal("CLAMP"),internalMissingRule:z.literal("FALLBACK_DTM_OR_REJECT"),seaRule:z.literal("VERIFIED_LAND_MASK_ZERO"),
  validZeroElevation:z.literal(true),zooms:z.tuple([z.literal(15),z.literal(16)]),z16TileCount:z.number().int().positive(),
  z15Derivation:z.literal("AVERAGE_ELEVATION_2X2"),encodingPrecisionMetres:z.literal(1/256),
  sourceVersion:z.literal("dgt-lidar-render-2m-bilateral-v2"),nativeResolutionMetres:z.literal(2),displayExaggeration:z.literal(1),
  output:z.object({fileName:z.literal("arrabida-terrain-render-v2.pmtiles"),sha256:Sha256Schema,byteSize:Size}).strict(),receiptSha256:Sha256Schema,
}).strict();
