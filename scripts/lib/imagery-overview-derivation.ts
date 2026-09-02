import { isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { IsoDateTimeSchema, Sha256Schema } from "@topomare/rockdev-contracts";

const AbsoluteScopedPathSchema = z.string().min(1).refine(
  (path) => isAbsolute(path) && resolve(path) === path && path !== "/",
  "derivation paths must be absolute, normalized, and scoped",
);
const BoundsSchema = z.tuple([
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
]).refine((bounds) => bounds[0] < bounds[2] && bounds[1] < bounds[3], {
  message: "imagery bounds are invalid",
});
const FileBindingSchema = z.object({
  fileName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u),
  byteSize: z.number().int().positive().max(64 * 1_073_741_824),
  sha256: Sha256Schema,
}).strict();
const ExecutableIdentitySchema = z.object({
  path: AbsoluteScopedPathSchema,
  sha256: Sha256Schema,
  version: z.string().trim().min(1).max(240),
}).strict();

export const ROCKDEV_IMAGERY_OVERVIEW_REQUEST_CONTRACT =
  "topomare.rockdev.imagery-overview-request.v1" as const;
export const ROCKDEV_IMAGERY_DERIVATION_RECEIPT_CONTRACT =
  "topomare.rockdev.imagery-overview-derivation.v1" as const;

export const RockdevImageryOverviewRequestSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal(ROCKDEV_IMAGERY_OVERVIEW_REQUEST_CONTRACT),
  protectedBuilder: z.literal(true),
  generatedAt: IsoDateTimeSchema,
  stagingRoot: AbsoluteScopedPathSchema,
  inputPath: AbsoluteScopedPathSchema,
  outputPath: AbsoluteScopedPathSchema,
  receiptPath: AbsoluteScopedPathSchema,
  parent: z.object({
    sourceReleaseId: z.string().uuid(),
    catalogVersion: z.string().trim().min(1).max(255),
    sourceId: z.literal("arrabida-ortofotos-2025"),
    sourceVersion: z.literal("dgt-ortofotos-2025-webp95-v1"),
    ...FileBindingSchema.shape,
    fileName: z.literal("arrabida-ortofotos-2025-v1.pmtiles"),
    minimumZoom: z.literal(14),
    maximumZoom: z.literal(19),
    bounds: BoundsSchema,
  }).strict(),
  output: z.object({
    sourceVersion: z.literal("dgt-ortofotos-2025-webp95-z8-19-v2"),
    fileName: z.literal("arrabida-ortofotos-2025-v2.pmtiles"),
    minimumZoom: z.literal(8),
    maximumZoom: z.literal(19),
  }).strict(),
  builderImage: z.string().regex(/^[^\s@]+@sha256:[a-f0-9]{64}$/u),
  tools: z.object({
    gdaladdo: ExecutableIdentitySchema,
    pmtiles: ExecutableIdentitySchema,
  }).strict(),
  limits: z.object({
    maximumInputBytes: z.literal(64 * 1_073_741_824),
    maximumStagingBytes: z.literal(128 * 1_073_741_824),
    maximumAddressedTiles: z.number().int().min(1).max(2_000_000),
    lowerZoomWebpSamples: z.number().int().min(6).max(64),
    transactionTiles: z.number().int().min(1).max(4_096),
    transactionBytes: z.number().int().min(1_048_576).max(256 * 1_048_576),
  }).strict(),
}).strict().superRefine((request, context) => {
  if (request.parent.fileName !== "arrabida-ortofotos-2025-v1.pmtiles" ||
      request.inputPath.split("/").at(-1) !== request.parent.fileName) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["inputPath"],
      message: "input path must bind the reviewed v1 parent filename",
    });
  }
  if (request.outputPath.split("/").at(-1) !== request.output.fileName) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["outputPath"],
      message: "output path must bind the immutable v2 filename",
    });
  }
  if (request.inputPath === request.outputPath || request.outputPath === request.receiptPath) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "derivation paths must be distinct" });
  }
});
export type RockdevImageryOverviewRequest = z.infer<typeof RockdevImageryOverviewRequestSchema>;

export const RockdevImageryDerivationReceiptSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal(ROCKDEV_IMAGERY_DERIVATION_RECEIPT_CONTRACT),
  generatedAt: IsoDateTimeSchema,
  parent: z.object({
    sourceReleaseId: z.string().uuid(),
    catalogVersion: z.string().trim().min(1).max(255),
    sourceId: z.literal("arrabida-ortofotos-2025"),
    sourceVersion: z.literal("dgt-ortofotos-2025-webp95-v1"),
    ...FileBindingSchema.shape,
    fileName: z.literal("arrabida-ortofotos-2025-v1.pmtiles"),
    minimumZoom: z.literal(14),
    maximumZoom: z.literal(19),
    bounds: BoundsSchema,
  }).strict(),
  output: z.object({
    sourceId: z.literal("arrabida-ortofotos-2025"),
    sourceVersion: z.literal("dgt-ortofotos-2025-webp95-z8-19-v2"),
    ...FileBindingSchema.shape,
    fileName: z.literal("arrabida-ortofotos-2025-v2.pmtiles"),
    minimumZoom: z.literal(8),
    maximumZoom: z.literal(19),
    bounds: BoundsSchema,
  }).strict(),
  toolchain: z.object({
    builderImage: z.string().regex(/^[^\s@]+@sha256:[a-f0-9]{64}$/u),
    node: z.string().regex(/^v22\./u),
    gdaladdo: ExecutableIdentitySchema.omit({ path: true }),
    pmtiles: ExecutableIdentitySchema.omit({ path: true }),
  }).strict(),
  zoomInventory: z.array(z.object({
    zoom: z.number().int().min(8).max(19),
    tileCount: z.number().int().positive().max(2_000_000),
    tileBytes: z.number().int().positive().max(64 * 1_073_741_824),
  }).strict()).length(12),
  validation: z.object({
    inputDigestAndHeaderVerified: z.literal(true),
    boundsUnchanged: z.literal(true),
    highZoomCoordinatesIdentical: z.literal(true),
    highZoomPayloadsByteIdentical: z.literal(true),
    populatedZooms: z.tuple([
      z.literal(8), z.literal(9), z.literal(10), z.literal(11), z.literal(12), z.literal(13),
      z.literal(14), z.literal(15), z.literal(16), z.literal(17), z.literal(18), z.literal(19),
    ]),
    lowerZoomWebpSamples: z.number().int().min(6).max(64),
  }).strict(),
}).strict().superRefine((receipt, context) => {
  if (receipt.zoomInventory.some((item, index) => item.zoom !== index + 8)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["zoomInventory"],
      message: "zoom inventory must contain each zoom 8 through 19 in order",
    });
  }
  if (JSON.stringify(receipt.parent.bounds) !== JSON.stringify(receipt.output.bounds)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["output", "bounds"],
      message: "derived imagery bounds must remain unchanged",
    });
  }
});
export type RockdevImageryDerivationReceipt = z.infer<
  typeof RockdevImageryDerivationReceiptSchema
>;
