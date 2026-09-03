import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, open, unlink } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import {
  canonicalJson,
  RockdevLnegContextFeatureSchema,
  RockdevLnegContextFeatureBatchImportSchema,
  type RockdevLnegContextFeature,
} from "@topomare/rockdev-contracts";
import { z } from "zod";

const MAXIMUM_REQUEST_BYTES = 1_048_576;
const MAXIMUM_PAGE_BYTES = 16 * 1_048_576;
const MAXIMUM_RUN_BYTES = 256 * 1_048_576;
const MAXIMUM_PAGES = 100;
const MAXIMUM_FEATURES = 100_000;

const HttpsUrlSchema = z.string().url().max(2_048).superRefine((value, context) => {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "OGC URLs must be credential-free HTTPS" });
  }
});

const CollectionSchema = z.object({
  collectionId: z.string().trim().min(1).max(255),
  itemsUrl: HttpsUrlSchema,
  featureKind: z.enum(["LITHOLOGY", "FAULT"]),
  idProperty: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/u).nullable(),
  lithologyProperty: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/u).nullable(),
  geologicalSystemProperty: z.string().regex(/^[A-Za-z][A-Za-z0-9_.-]{0,127}$/u).nullable(),
}).strict().superRefine((collection, context) => {
  const mappings = collection.lithologyProperty !== null && collection.geologicalSystemProperty !== null;
  if ((collection.featureKind === "LITHOLOGY") !== mappings) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["lithologyProperty"], message: "only lithology collections require classification mappings" });
  }
});

const RequestSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.lneg-ogc-acquisition-request.v1"),
  contextReleaseId: z.string().uuid(),
  acquiredAt: z.string().datetime({ offset: true }),
  toolImageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  coordinateReferenceSystem: z.literal("EPSG:3763"),
  collections: z.tuple([CollectionSchema, CollectionSchema]),
}).strict().superRefine((request, context) => {
  if (request.collections[0].featureKind !== "LITHOLOGY" ||
      request.collections[1].featureKind !== "FAULT") {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["collections"], message: "LNEG request must contain lithology then fault collections" });
  }
  const origins = request.collections.map((collection) => new URL(collection.itemsUrl).origin);
  if (origins[0] !== origins[1]) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["collections"], message: "reviewed LNEG collections must share one origin" });
  }
  for (const [index, collection] of request.collections.entries()) {
    const url = new URL(collection.itemsUrl);
    if (!url.searchParams.has("crs") || !decodeURIComponent(url.searchParams.get("crs")!).includes("3763")) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["collections", index, "itemsUrl"], message: "LNEG item requests must explicitly request EPSG:3763" });
    }
  }
});

const GeoJsonFeatureSchema = z.object({
  type: z.literal("Feature"),
  id: z.union([z.string(), z.number().finite()]).optional(),
  geometry: z.unknown(),
  properties: z.record(z.unknown()).nullable(),
}).passthrough();

const GeoJsonPageSchema = z.object({
  type: z.literal("FeatureCollection"),
  features: z.array(GeoJsonFeatureSchema).max(MAXIMUM_FEATURES),
  links: z.array(z.object({ rel: z.string(), href: z.string() }).passthrough()).max(100).optional(),
  numberMatched: z.number().int().nonnegative().max(MAXIMUM_FEATURES).optional(),
  numberReturned: z.number().int().nonnegative().max(MAXIMUM_FEATURES).optional(),
}).passthrough();

function digestCanonical(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export function validateLnegNextUrl(current: URL, href: string, reviewedOrigin: string): URL {
  const next = new URL(href, current);
  if (next.origin !== reviewedOrigin || next.protocol !== "https:" || next.username || next.password || next.hash) {
    throw new Error("LNEG OGC next link left the reviewed credential-free origin");
  }
  return next;
}

function requiredProperty(properties: Record<string, unknown>, key: string, maximum: number): string {
  const value = properties[key];
  if (typeof value !== "string" || value.trim().length < 1 || value.trim().length > maximum) {
    throw new Error(`LNEG feature property ${key} is missing or outside its bound`);
  }
  return value.trim();
}

export function normalizeLnegFeature(
  collection: z.infer<typeof CollectionSchema>,
  featureInput: unknown,
  ordinal: number,
): RockdevLnegContextFeature {
  const feature = GeoJsonFeatureSchema.parse(featureInput);
  const properties = feature.properties ?? {};
  const providerIdValue = collection.idProperty === null ? feature.id : properties[collection.idProperty];
  if ((typeof providerIdValue !== "string" && typeof providerIdValue !== "number") ||
      String(providerIdValue).trim().length < 1 || String(providerIdValue).length > 255) {
    throw new Error("LNEG feature has no bounded stable provider identity");
  }
  const sourcePropertiesSha256 = digestCanonical(properties);
  const basis = {
    ordinal,
    providerFeatureId: `${collection.collectionId}:${String(providerIdValue).trim()}`,
    featureKind: collection.featureKind,
    geometry: feature.geometry,
    lithology: collection.lithologyProperty === null
      ? null : requiredProperty(properties, collection.lithologyProperty, 240),
    geologicalSystem: collection.geologicalSystemProperty === null
      ? null : requiredProperty(properties, collection.geologicalSystemProperty, 120),
    sourcePropertiesSha256,
  };
  return RockdevLnegContextFeatureSchema.parse({
    ...basis,
    featureSha256: digestCanonical(basis),
  });
}

async function boundedResponse(url: URL): Promise<{ document: unknown; bytes: Uint8Array }> {
  const response = await fetch(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(60_000),
    headers: { accept: "application/geo+json, application/json;q=0.9" },
  });
  if (response.status >= 300 && response.status < 400) throw new Error("LNEG OGC redirects are prohibited");
  if (!response.ok) throw new Error(`LNEG OGC request failed with sanitized status ${response.status}`);
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > MAXIMUM_PAGE_BYTES) throw new Error("LNEG OGC page exceeds 16 MiB");
  if (!response.body) throw new Error("LNEG OGC response has no body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const result = await reader.read();
    if (result.done) break;
    size += result.value.byteLength;
    if (size > MAXIMUM_PAGE_BYTES) {
      await reader.cancel();
      throw new Error("LNEG OGC page exceeds 16 MiB");
    }
    chunks.push(result.value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  chunks.forEach((chunk) => { bytes.set(chunk, offset); offset += chunk.byteLength; });
  return { document: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)), bytes };
}

async function acquireCollection(
  collection: z.infer<typeof CollectionSchema>,
  startingOrdinal: number,
  maximumPages: number,
  maximumBytes: number,
): Promise<{ features: RockdevLnegContextFeature[]; pages: number; bytes: number; collectionSha256: string }> {
  const reviewedOrigin = new URL(collection.itemsUrl).origin;
  let url = new URL(collection.itemsUrl);
  const seen = new Set<string>();
  const features: RockdevLnegContextFeature[] = [];
  const collectionHash = createHash("sha256");
  let pages = 0;
  let totalBytes = 0;
  while (true) {
    if (seen.has(url.href)) throw new Error("LNEG OGC pagination loop detected");
    seen.add(url.href);
    pages += 1;
    if (pages > maximumPages) throw new Error("LNEG OGC acquisition exceeds 100 pages");
    const response = await boundedResponse(url);
    totalBytes += response.bytes.byteLength;
    if (totalBytes > maximumBytes) throw new Error("LNEG OGC acquisition exceeds 256 MiB");
    collectionHash.update(response.bytes);
    const page = GeoJsonPageSchema.parse(response.document);
    if (page.numberReturned !== undefined && page.numberReturned !== page.features.length) {
      throw new Error("LNEG OGC page count declaration is inconsistent");
    }
    for (const feature of page.features) {
      if (startingOrdinal + features.length >= MAXIMUM_FEATURES) {
        throw new Error("LNEG OGC acquisition exceeds 100,000 features");
      }
      features.push(normalizeLnegFeature(collection, feature, startingOrdinal + features.length));
    }
    const nextLinks = (page.links ?? []).filter((link) => link.rel.toLowerCase() === "next");
    if (nextLinks.length > 1) throw new Error("LNEG OGC page contains multiple next links");
    if (!nextLinks[0]) break;
    url = validateLnegNextUrl(url, nextLinks[0].href, reviewedOrigin);
  }
  return { features, pages, bytes: totalBytes, collectionSha256: collectionHash.digest("hex") };
}

async function readRequest(path: string) {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error("LNEG request path must be absolute and normalized");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 2 || metadata.size > MAXIMUM_REQUEST_BYTES) {
      throw new Error("LNEG acquisition request is not one bounded regular file");
    }
    return RequestSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await handle.readFile())));
  } finally { await handle.close(); }
}

async function writeExclusive(path: string, value: unknown): Promise<void> {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error("LNEG output path must be absolute and normalized");
  const bytes = new TextEncoder().encode(`${canonicalJson(value)}\n`);
  const temporary = `${path}.${randomUUID()}.partial`;
  const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
  try { await link(temporary, path); } finally { await unlink(temporary).catch(() => undefined); }
}

async function main(): Promise<void> {
  const requestIndex = process.argv.indexOf("--request");
  const outputIndex = process.argv.indexOf("--output");
  if (requestIndex < 0 || outputIndex < 0 || !process.argv[requestIndex + 1] || !process.argv[outputIndex + 1] ||
      process.argv.length !== 6) {
    throw new Error("usage: acquire-lneg-ogc --request ABSOLUTE_JSON --output ABSOLUTE_JSON");
  }
  const request = await readRequest(process.argv[requestIndex + 1]!);
  const lithology = await acquireCollection(
    request.collections[0], 0, MAXIMUM_PAGES, MAXIMUM_RUN_BYTES,
  );
  const faults = await acquireCollection(
    request.collections[1], lithology.features.length,
    MAXIMUM_PAGES - lithology.pages, MAXIMUM_RUN_BYTES - lithology.bytes,
  );
  const features = [...lithology.features, ...faults.features];
  const featureBatchSha256 = digestCanonical(features);
  const batch = RockdevLnegContextFeatureBatchImportSchema.parse({
    batchId: randomUUID(),
    contextReleaseId: request.contextReleaseId,
    acquiredAt: request.acquiredAt,
    pageCount: lithology.pages + faults.pages,
    responseBytes: lithology.bytes + faults.bytes,
    toolImageDigest: request.toolImageDigest,
    features,
    featureBatchSha256,
  });
  await writeExclusive(process.argv[outputIndex + 1]!, {
    schemaVersion: 1,
    contract: "topomare.rockdev.lneg-ogc-acquisition.v1",
    coordinateReferenceSystem: "EPSG:3763",
    lithologyCollectionId: request.collections[0].collectionId,
    lithologyCollectionSha256: lithology.collectionSha256,
    faultCollectionId: request.collections[1].collectionId,
    faultCollectionSha256: faults.collectionSha256,
    batch,
  });
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  await main();
}
