import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  RockdevDgtAcquisitionPolygonSchema,
  RockdevDgtAgentSnapshotSubmissionSchema,
  RockdevDgtInventoryItemSchema,
  type RockdevDgtAcquisitionPolygon,
  type RockdevDgtAgentSnapshotSubmission,
  type RockdevDgtCollectionPolicy,
  type RockdevDgtInventoryItem,
} from "@topomare/rockdev-contracts";
import { z } from "zod";
import {
  BoundedCookieJar,
  HARD_MAXIMUM_REDIRECTS,
  ProviderPacer,
  SafeNetworkError,
  safeRequest,
  safeOpenStream,
  validateUrl,
  type AddressResolver,
  type UrlPolicy,
} from "./safe-network.js";

export const DGT_MAIN_ORIGIN = "https://cdd.dgterritorio.gov.pt";
export const DGT_AUTH_ORIGIN = "https://auth.cdd.dgterritorio.gov.pt";

export function dgtRangeObjectSize(status:number,headers:Record<string,unknown>):number {
  const range=typeof headers['content-range']==='string'?/^bytes 0-0\/([0-9]{1,12})$/u.exec(headers['content-range']):null;
  const size=range?Number(range[1]):0;
  if(status!==206||headers['content-length']!=='1'||!Number.isSafeInteger(size)||size<1||size>MAXIMUM_FILE_BYTES)
    throw new DgtProviderError('unsafe_metadata',`official asset did not return a bounded one-byte range (HTTP ${status})`);
  return size;
}
export const DGT_COLLECTIONS_URL = `${DGT_MAIN_ORIGIN}/dgt-be/v1/collections`;
export const DGT_SEARCH_URL = `${DGT_MAIN_ORIGIN}/dgt-be/v1/search`;
export const DGT_LOGIN_URL = `${DGT_MAIN_ORIGIN}/auth/login`;

const MAXIMUM_SEARCH_ITEMS = 1_000;
const MAXIMUM_PREVIEW_ITEMS = 5_000;
const MAXIMUM_FILE_BYTES = 64 * 1_073_741_824;
const MAXIMUM_AGGREGATE_BYTES = 128 * 1_073_741_824;
const MAXIMUM_CHUNK_SQUARE_METRES = 180_000_000;
const ITEM_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u;
const HTML_HEADERS = Object.freeze({
  "user-agent": "Rockdev-DGT-Acquisition/1.0",
  accept: "text/html,application/xhtml+xml",
  "accept-language": "pt-PT,pt;q=0.9,en;q=0.8",
});

const CollectionsSchema = z.array(z.unknown()).max(1_000);
const DirectCollectionListSchema = z.object({ collections: CollectionsSchema }).passthrough();
const WrappedCollectionListSchema = z.object({
  data: z.object({ collections: CollectionsSchema }).passthrough(),
}).passthrough();
const CollectionShapeSchema = z.object({
  id: z.string().regex(ITEM_ID),
  title: z.string().trim().min(1).max(500).optional(),
  description: z.string().trim().min(1).max(4_000).optional(),
  extent: z.unknown().optional(),
}).passthrough();
const BboxSchema = z.array(z.number().finite()).min(4).max(6);

const AssetSchema = z.object({
  href: z.string().url().max(4_096),
  type: z.string().trim().min(1).max(255),
  "file:size": z.number().int().positive().max(MAXIMUM_FILE_BYTES).optional(),
}).passthrough();
// LAZ STAC footprints include elevation. Keep it in the metadata fingerprint,
// while the acquisition boundary uses the same horizontal footprint as before.
const ProviderPositionSchema = z.union([
  z.tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90)]),
  z.tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90), z.number().finite()]),
]);
const ProviderPolygonSchema = z.object({
  type: z.literal("Polygon"),
  coordinates: z.tuple([z.array(ProviderPositionSchema).min(4).max(500)
    .refine(ring => ring.every(point => point.length === ring[0]!.length) &&
      ring[0]!.every((value, index) => value === ring.at(-1)![index]), "Provider polygon must be consistently dimensioned and closed")]),
}).strict();
const StacFeatureSchema = z.object({
  type: z.literal("Feature"),
  id: z.string().regex(ITEM_ID),
  collection: z.string().regex(ITEM_ID),
  geometry: ProviderPolygonSchema,
  properties: z.record(z.string(), z.unknown()),
  assets: z.record(z.string().regex(ITEM_ID), z.unknown()),
}).passthrough();
const StacSearchSchema = z.object({
  type: z.literal("FeatureCollection"),
  features: z.array(StacFeatureSchema).max(MAXIMUM_SEARCH_ITEMS),
  numberMatched: z.number().int().nonnegative().optional(),
  numberReturned: z.number().int().nonnegative().max(MAXIMUM_SEARCH_ITEMS).optional(),
}).passthrough();

export type AuthenticationResult =
  | "VALID"
  | "INVALID"
  | "MFA_REQUIRED"
  | "CAPTCHA_REQUIRED"
  | "CONSENT_REQUIRED"
  | "PROVIDER_DRIFT"
  | "NETWORK_ERROR";

export class DgtProviderError extends Error {
  constructor(
    readonly code:
      | "authentication"
      | "provider_drift"
      | "provider_unavailable"
      | "catalog_incomplete"
      | "metadata_drift"
      | "unsafe_metadata"
      | "inventory_limit",
    message: string,
  ) { super(message); }
}

/**
 * The reviewed origin and path-prefix arrays are parallel route pairs. Keeping
 * them paired prevents an origin approved for one store from inheriting a path
 * approved for another store.
 */
export function reviewedDownloadPolicy(
  policy: Pick<RockdevDgtCollectionPolicy, "allowedOrigins" | "allowedPathPrefixes">,
): UrlPolicy {
  if (policy.allowedOrigins.length !== policy.allowedPathPrefixes.length) {
    throw new DgtProviderError("unsafe_metadata", "reviewed download routes are not paired");
  }
  return {
    routes: policy.allowedOrigins.map((origin, index) => ({
      origin,
      pathPrefixes: [policy.allowedPathPrefixes[index]!],
    })),
  };
}

interface Form {
  action: string;
  hidden: Record<string, string>;
}

function decodeEntity(value: string): string {
  return value.replace(/&(?:amp|quot|#39|lt|gt|#x[0-9a-f]+|#[0-9]+);/giu, (entity) => {
    if (entity.toLowerCase() === "&amp;") return "&";
    if (entity.toLowerCase() === "&quot;") return "\"";
    if (entity.toLowerCase() === "&#39;") return "'";
    if (entity.toLowerCase() === "&lt;") return "<";
    if (entity.toLowerCase() === "&gt;") return ">";
    const point = entity.toLowerCase().startsWith("&#x")
      ? Number.parseInt(entity.slice(3, -1), 16) : Number.parseInt(entity.slice(2, -1), 10);
    return Number.isInteger(point) && point >= 0 && point <= 0x10ffff
      ? String.fromCodePoint(point) : entity;
  });
}

function attributes(tag: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const match of tag.matchAll(/([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
    result[match[1]!.toLowerCase()] = decodeEntity(match[2] ?? match[3] ?? "");
  }
  return result;
}

export function parseKeycloakLoginForm(html: string): Form | undefined {
  if (Buffer.byteLength(html) > 2 * 1_048_576) return undefined;
  const formMatch = /<form\b[^>]*\bid\s*=\s*(?:"kc-form-login"|'kc-form-login')[^>]*>([\s\S]*?)<\/form\s*>/iu.exec(html);
  if (!formMatch) return undefined;
  const openTag = formMatch[0]!.slice(0, formMatch[0]!.indexOf(">") + 1);
  const formAttributes = attributes(openTag);
  if (!formAttributes.action || formAttributes.action.length > 4_096) return undefined;
  const hidden: Record<string, string> = {};
  for (const input of formMatch[1]!.matchAll(/<input\b[^>]*>/giu)) {
    const parsed = attributes(input[0]);
    if (parsed.type?.toLowerCase() === "hidden" && parsed.name && parsed.name.length <= 128 &&
        (parsed.value?.length ?? 0) <= 4_096) {
      hidden[parsed.name] = parsed.value ?? "";
    }
  }
  if (Object.keys(hidden).length > 64) return undefined;
  return { action: formAttributes.action, hidden };
}

function policyForSession(): UrlPolicy {
  return {
    origins: [DGT_MAIN_ORIGIN, DGT_AUTH_ORIGIN],
    pathPrefixes: ["/"],
  };
}

function bodyText(bytes: Buffer): string {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new DgtProviderError("provider_drift", "provider returned invalid UTF-8"); }
}

function providerJson(bytes: Buffer): unknown {
  try { return JSON.parse(bodyText(bytes)); }
  catch { throw new DgtProviderError("provider_drift", "provider returned invalid JSON"); }
}

export function parseCollectionList(value: unknown): unknown[] {
  const direct = DirectCollectionListSchema.safeParse(value);
  if (direct.success) return direct.data.collections;
  return WrappedCollectionListSchema.parse(value).data.collections;
}

function polygonFromExtent(value: unknown): RockdevDgtAcquisitionPolygon | undefined {
  const extent = z.object({ spatial: z.object({ bbox: z.array(BboxSchema).min(1).max(32) }).passthrough() })
    .passthrough().safeParse(value);
  if (!extent.success) return undefined;
  const boxes = extent.data.spatial.bbox;
  const west = Math.min(...boxes.map((bbox) => bbox[0]!));
  const south = Math.min(...boxes.map((bbox) => bbox[1]!));
  const east = Math.max(...boxes.map((bbox) => bbox.length === 6 ? bbox[3]! : bbox[2]!));
  const north = Math.max(...boxes.map((bbox) => bbox.length === 6 ? bbox[4]! : bbox[3]!));
  return RockdevDgtAcquisitionPolygonSchema.safeParse({
    type: "Polygon",
    coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]],
  }).data;
}

function sha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function selectedProperties(properties: Record<string, unknown>, pointCloud = false): Record<string, unknown> {
  const retained: Record<string, unknown> = {};
  for (const key of ["version", "file:size", "datetime", "proj:epsg", "proj:shape", "size", "bands",
    ...(pointCloud ? ["pc:encoding", "pc:count", "pc:schemas", "proj:wkt2", "proj:projjson", "proj:bbox"] : [])]) {
    if (properties[key] !== undefined) retained[key] = properties[key];
  }
  return retained;
}

export interface RefreshedItem {
  inventory: RockdevDgtInventoryItem;
  href: string;
  mediaType: string;
}

/** A size observation that can be resumed across bounded worker admissions. */
export interface InventoryMeasurement {
  collectionId: string;
  itemId: string;
  assetKey: string;
  stableMetadataSha256: string;
  estimatedBytes: number;
}

function measurementKey(item: Pick<InventoryMeasurement, "collectionId" | "itemId" | "assetKey">): string {
  return `${item.collectionId}\0${item.itemId}\0${item.assetKey}`;
}

export function normalizeFeature(featureInput: unknown, policy: RockdevDgtCollectionPolicy): RefreshedItem {
  const feature = StacFeatureSchema.parse(featureInput);
  if (feature.collection !== policy.collectionId) {
    throw new DgtProviderError("unsafe_metadata", "provider item belongs to another collection");
  }
  const usable = Object.entries(feature.assets).filter(([key]) => policy.allowedAssetKeys.includes(key));
  if (usable.length !== 1) {
    throw new DgtProviderError("unsafe_metadata", "provider item has an ambiguous reviewed asset set");
  }
  const [assetKey, rawAsset] = usable[0]!;
  const asset = AssetSchema.parse(rawAsset);
  const pointCloud = policy.collectionKey === "LIDAR_LAZ";
  const mediaType = asset.type.split(";", 1)[0]!.trim().toLowerCase();
  if (pointCloud ? mediaType !== "application/vnd.laszip" : !asset.type.toLowerCase().startsWith("image/tiff")) {
    throw new DgtProviderError("unsafe_metadata", pointCloud ? "provider item asset is not reviewed LAZ" : "provider item asset is not a GeoTIFF");
  }
  validateUrl(asset.href, reviewedDownloadPolicy(policy));
  const footprint = RockdevDgtAcquisitionPolygonSchema.parse({type: "Polygon",
    coordinates: [feature.geometry.coordinates[0].map(point => [point[0], point[1]])]});
  const stable = {
    collectionId: feature.collection,
    itemId: feature.id,
    footprint: feature.geometry,
    assetKey,
    mediaType: asset.type,
    properties: selectedProperties(feature.properties, pointCloud),
  };
  const declared = asset["file:size"] ?? feature.properties["file:size"];
  const estimatedBytes = declared === undefined ? MAXIMUM_FILE_BYTES
    : z.number().int().positive().max(MAXIMUM_FILE_BYTES).parse(declared);
  return {
    inventory: RockdevDgtInventoryItemSchema.parse({
      ordinal: 0,
      collectionId: feature.collection,
      itemId: feature.id,
      footprint,
      assetKey,
      stableMetadataSha256: sha256(stable),
      estimatedBytes,
    }),
    href: asset.href,
    mediaType: asset.type,
  };
}

export type Bbox = readonly [number, number, number, number];

function approximateArea(bbox: Bbox): number {
  const [west, south, east, north] = bbox;
  const nearestEquator = south <= 0 && north >= 0 ? 0 : Math.min(Math.abs(south), Math.abs(north));
  const width = Math.abs(east - west) * 111_320 * Math.cos(nearestEquator * Math.PI / 180);
  const height = Math.abs(north - south) * 111_320;
  return width * height;
}

function bisectBbox(bbox: Bbox): [Bbox, Bbox] {
  const [west, south, east, north] = bbox;
  const width = (east - west) * Math.cos(((south + north) / 2) * Math.PI / 180);
  const height = north - south;
  if (width >= height) {
    const middle = (west + east) / 2;
    return [[west, south, middle, north], [middle, south, east, north]];
  }
  const middle = (south + north) / 2;
  return [[west, south, east, middle], [west, middle, east, north]];
}

export function polygonEnvelope(polygon: RockdevDgtAcquisitionPolygon): Bbox {
  const positions = polygon.coordinates[0];
  return [
    Math.min(...positions.map((point) => point[0])),
    Math.min(...positions.map((point) => point[1])),
    Math.max(...positions.map((point) => point[0])),
    Math.max(...positions.map((point) => point[1])),
  ];
}

export function splitBbox(bbox: Bbox, maximumArea = MAXIMUM_CHUNK_SQUARE_METRES): Bbox[] {
  const pending = [bbox];
  const result: Bbox[] = [];
  while (pending.length) {
    const current = pending.shift()!;
    if (approximateArea(current) <= maximumArea) result.push(current);
    else {
      const halves = bisectBbox(current);
      if (halves.some((half) => half[0] === half[2] || half[1] === half[3])) {
        throw new DgtProviderError("catalog_incomplete", "provider query cannot be split safely");
      }
      pending.push(...halves);
    }
    if (pending.length + result.length > 16_384) {
      throw new DgtProviderError("catalog_incomplete", "provider query requires too many chunks");
    }
  }
  return result;
}

export class DgtProviderSession {
  readonly #cookies = new BoundedCookieJar({
    allowedHostOnlyHttpsCookiesWithoutSecure: [{
      origin: DGT_MAIN_ORIGIN,
      name: "connect.sid",
    }],
  });
  readonly #pacer: ProviderPacer;
  readonly #resolver: AddressResolver | undefined;
  #authenticated = false;

  constructor(options: { pacer?: ProviderPacer; resolver?: AddressResolver } = {}) {
    this.#pacer = options.pacer ?? new ProviderPacer();
    this.#resolver = options.resolver;
  }

  async authenticate(login: string, password: string): Promise<AuthenticationResult> {
    this.#cookies.clear();
    this.#authenticated = false;
    try {
      const common = {
        policy: policyForSession(), redirectPolicy: policyForSession(),
        cookieJar: this.#cookies, pacer: this.#pacer,
        maximumRedirects: HARD_MAXIMUM_REDIRECTS,
        ...(this.#resolver ? { resolver: this.#resolver } : {}),
        timeoutMs: 30_000, maximumBodyBytes: 2 * 1_048_576,
      };
      const main = await safeRequest(DGT_MAIN_ORIGIN, { ...common, headers: HTML_HEADERS });
      if (main.status===429||main.status>=500) return "NETWORK_ERROR";
      if (main.status < 200 || main.status > 399) return "PROVIDER_DRIFT";
      const loginPage = await safeRequest(DGT_LOGIN_URL, { ...common, headers: HTML_HEADERS });
      if (loginPage.status===429||loginPage.status>=500) return "NETWORK_ERROR";
      if (loginPage.status !== 200) return "PROVIDER_DRIFT";
      const form = parseKeycloakLoginForm(bodyText(loginPage.body));
      if (!form) return this.#classifyAuthenticationPage(bodyText(loginPage.body));
      const action = validateUrl(new URL(form.action, loginPage.url), {
        origins: [DGT_AUTH_ORIGIN],
        pathPrefixes: ["/realms/dgterritorio/"],
      });
      const encoded = new URLSearchParams({ ...form.hidden, username: login, password }).toString();
      const submitted = await safeRequest(action, {
        ...common,
        method: "POST",
        headers: {
          ...HTML_HEADERS,
          "content-type": "application/x-www-form-urlencoded",
          origin: DGT_AUTH_ORIGIN,
          referer: loginPage.url.toString(),
        },
        body: Buffer.from(encoded),
      });
      if (submitted.status===429||submitted.status>=500) return "NETWORK_ERROR";
      if (submitted.url.origin !== DGT_MAIN_ORIGIN) {
        return this.#classifyAuthenticationPage(bodyText(submitted.body));
      }
      const valid = await this.#testSession();
      this.#authenticated = valid;
      return valid ? "VALID" : "INVALID";
    } catch (error) {
      if (error instanceof SafeNetworkError && ["unsafe_url", "unsafe_address", "redirect_invalid", "redirect_limit"]
        .includes(error.code)) return "PROVIDER_DRIFT";
      return "NETWORK_ERROR";
    }
  }

  async catalogSnapshot(agentImageDigest: string): Promise<RockdevDgtAgentSnapshotSubmission> {
    this.#assertAuthenticated();
    const response = await this.#json(DGT_COLLECTIONS_URL, "GET");
    const collections = parseCollectionList(response);
    const observedAt = new Date().toISOString();
    const normalized = collections.map((raw) => {
      const collection = CollectionShapeSchema.parse(raw);
      const extent = polygonFromExtent(collection.extent);
      const value = {
        providerCollectionId: collection.id,
        title: collection.title ?? collection.description ?? collection.id,
        ...(extent ? { extent } : {}),
      };
      return {
        ...value,
        normalizedCollectionSha256: sha256(value),
      };
    }).sort((left, right) => left.providerCollectionId.localeCompare(right.providerCollectionId));
    if (new Set(normalized.map((item) => item.providerCollectionId)).size !== normalized.length) {
      throw new DgtProviderError("provider_drift", "provider catalog contains duplicate collections");
    }
    const catalogSha256 = sha256({ collections: normalized.map((entry) => ({
      providerCollectionId: entry.providerCollectionId,
      title: entry.title,
      normalizedCollectionSha256: entry.normalizedCollectionSha256,
      ...(entry.extent ? { extent: entry.extent } : {}),
    })) });
    return RockdevDgtAgentSnapshotSubmissionSchema.parse({
      schemaVersion: 1,
      contract: "topomare.rockdev.dgt-cdd-agent.v1",
      mutationId: randomUUID(),
      observedAt,
      agentImageDigest,
      catalogSha256,
      collections: normalized.map((entry) => ({
        snapshotId: randomUUID(), observedAt,
        providerCollectionId: entry.providerCollectionId,
        normalizedCollectionSha256: entry.normalizedCollectionSha256,
        ...(entry.extent ? { extent: entry.extent } : {}),
        reviewStatus: "REVIEW_REQUIRED",
        title: entry.title,
      })),
    });
  }

  async inventory(
    geometryInput: RockdevDgtAcquisitionPolygon,
    policies: readonly RockdevDgtCollectionPolicy[],
    options: {
      measurements?: readonly InventoryMeasurement[];
      afterMeasurement?: (measurement: InventoryMeasurement) => Promise<void>;
      shouldYield?: () => boolean;
    } = {},
  ): Promise<RefreshedItem[] | undefined> {
    this.#assertAuthenticated();
    const geometry = RockdevDgtAcquisitionPolygonSchema.parse(geometryInput);
    const chunks = splitBbox(polygonEnvelope(geometry));
    const items = new Map<string, RefreshedItem>();
    for (const policy of [...policies].sort((a, b) => a.collectionKey.localeCompare(b.collectionKey))) {
      for (const chunk of chunks) await this.#enumerateChunk(policy, chunk, items, 0);
    }
    const result = [...items.values()].sort((left, right) =>
      left.inventory.collectionId.localeCompare(right.inventory.collectionId) ||
      left.inventory.itemId.localeCompare(right.inventory.itemId) ||
      left.inventory.assetKey.localeCompare(right.inventory.assetKey));
    if (result.length > MAXIMUM_PREVIEW_ITEMS) {
      throw new DgtProviderError("inventory_limit", "provider inventory exceeds 5,000 files");
    }
    // Official STAC file:size can describe an earlier encoding of the raster.
    // Freeze the exact served object's length for every item. The original
    // catalog metadata digest remains bound independently and full downloads
    // must still match this measured length and pass native raster validation.
    const priorMeasurements = new Map((options.measurements ?? []).map((measurement) =>
      [measurementKey(measurement), measurement]));
    for(const item of result) {
      if (options.shouldYield?.()) return undefined;
      const prior = priorMeasurements.get(measurementKey(item.inventory));
      if (prior?.stableMetadataSha256 === item.inventory.stableMetadataSha256 &&
          Number.isSafeInteger(prior.estimatedBytes) && prior.estimatedBytes > 0 &&
          prior.estimatedBytes <= MAXIMUM_FILE_BYTES) {
        item.inventory = { ...item.inventory, estimatedBytes: prior.estimatedBytes };
        continue;
      }
      const policy=policies.find(p=>p.collectionId===item.inventory.collectionId)!;
      const route=reviewedDownloadPolicy(policy);
      const response=await safeOpenStream(item.href,{method:"GET",headers:{range:"bytes=0-0"},policy:route,redirectPolicy:route,
        cookieJar:this.#cookies,pacer:this.#pacer,...(this.#resolver?{resolver:this.#resolver}:{}),timeoutMs:30000,maximumBodyBytes:1024});
      response.stream.destroy();
      item.inventory={...item.inventory,estimatedBytes:dgtRangeObjectSize(response.status,response.headers)};
      await options.afterMeasurement?.({
        collectionId: item.inventory.collectionId,
        itemId: item.inventory.itemId,
        assetKey: item.inventory.assetKey,
        stableMetadataSha256: item.inventory.stableMetadataSha256,
        estimatedBytes: item.inventory.estimatedBytes,
      });
      if (options.shouldYield?.()) return undefined;
    }
    const estimated = result.reduce((sum, item) => sum + item.inventory.estimatedBytes, 0);
    if (estimated > MAXIMUM_AGGREGATE_BYTES) {
      throw new DgtProviderError("inventory_limit", "provider inventory exceeds 128 GiB");
    }
    return result.map((item, ordinal) => ({
      ...item,
      inventory: RockdevDgtInventoryItemSchema.parse({ ...item.inventory, ordinal }),
    }));
  }

  async refreshItem(
    frozen: RockdevDgtInventoryItem,
    policy: RockdevDgtCollectionPolicy,
  ): Promise<RefreshedItem> {
    this.#assertAuthenticated();
    const document = StacSearchSchema.parse(await this.#json(DGT_SEARCH_URL, "POST", {
      ids: [frozen.itemId], collections: [frozen.collectionId], limit: 2,
    }));
    if (document.features.length !== 1) {
      throw new DgtProviderError("metadata_drift", "provider item refresh is not unique");
    }
    const refreshed = normalizeFeature(document.features[0], policy);
    if (refreshed.inventory.collectionId !== frozen.collectionId ||
        refreshed.inventory.itemId !== frozen.itemId ||
        refreshed.inventory.assetKey !== frozen.assetKey ||
        refreshed.inventory.stableMetadataSha256 !== frozen.stableMetadataSha256 ||
        canonicalJson(refreshed.inventory.footprint) !== canonicalJson(frozen.footprint)) {
      throw new DgtProviderError("metadata_drift", "provider item metadata changed after confirmation");
    }
    return { ...refreshed, inventory: frozen };
  }

  cookieJar(): BoundedCookieJar { return this.#cookies; }
  pacer(): ProviderPacer { return this.#pacer; }
  resolver(): AddressResolver | undefined { return this.#resolver; }

  async #enumerateChunk(
    policy: RockdevDgtCollectionPolicy,
    bbox: Bbox,
    output: Map<string, RefreshedItem>,
    depth: number,
  ): Promise<void> {
    if (depth > 24) throw new DgtProviderError("catalog_incomplete", "provider result limit cannot be resolved");
    const document = StacSearchSchema.parse(await this.#json(DGT_SEARCH_URL, "POST", {
      bbox, collections: [policy.collectionId], limit: MAXIMUM_SEARCH_ITEMS,
    }));
    const limited = document.features.length === MAXIMUM_SEARCH_ITEMS ||
      (document.numberMatched !== undefined && document.numberMatched > document.features.length);
    if (limited) {
      const halves = bisectBbox(bbox);
      if (approximateArea(bbox) < 1 || halves.some((half) => half[0] === half[2] || half[1] === half[3])) {
        throw new DgtProviderError("catalog_incomplete", "provider completeness cannot be proven");
      }
      await this.#enumerateChunk(policy, halves[0], output, depth + 1);
      await this.#enumerateChunk(policy, halves[1], output, depth + 1);
      return;
    }
    for (const feature of document.features) {
      const normalized = normalizeFeature(feature, policy);
      const key = `${normalized.inventory.collectionId}\0${normalized.inventory.itemId}\0${normalized.inventory.assetKey}`;
      const existing = output.get(key);
      if (existing && existing.inventory.stableMetadataSha256 !== normalized.inventory.stableMetadataSha256) {
        throw new DgtProviderError("provider_drift", "provider item differs between query chunks");
      }
      output.set(key, normalized);
      if (output.size > MAXIMUM_PREVIEW_ITEMS) {
        throw new DgtProviderError("inventory_limit", "provider inventory exceeds 5,000 files");
      }
    }
  }

  async #json(url: string, method: "GET" | "POST", value?: unknown): Promise<unknown> {
    const response = await safeRequest(url, {
      method,
      headers: {
        accept: "application/json",
        ...(value === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(value === undefined ? {} : { body: Buffer.from(JSON.stringify(value)) }),
      policy: { origins: [DGT_MAIN_ORIGIN], pathPrefixes: ["/dgt-be/v1/"] },
      redirectPolicy: policyForSession(),
      cookieJar: this.#cookies,
      pacer: this.#pacer,
      ...(this.#resolver ? { resolver: this.#resolver } : {}),
      timeoutMs: 60_000,
      maximumBodyBytes: 16 * 1_048_576,
    });
    if (response.status===429||response.status>=500) {
      throw new DgtProviderError('provider_unavailable','provider is temporarily unavailable');
    }
    if (response.status !== 200) {
      throw new DgtProviderError("provider_drift", `provider returned HTTP ${response.status}`);
    }
    const contentType = String(response.headers["content-type"] ?? "").split(";", 1)[0]?.trim();
    if (contentType !== "application/json" && contentType !== "application/geo+json") {
      throw new DgtProviderError("provider_drift", "provider response is not JSON");
    }
    return providerJson(response.body);
  }

  async #testSession(): Promise<boolean> {
    try {
      const response = await this.#json(DGT_SEARCH_URL, "POST", {
        bbox: [-9, 38, -8.99, 38.01], limit: 1,
      });
      return StacSearchSchema.safeParse(response).success;
    } catch(error) {
      // A failed test request must not mark valid credentials INVALID, which
      // could exclude an account just because the provider is unavailable.
      if(error instanceof SafeNetworkError || error instanceof DgtProviderError&&error.code==='provider_unavailable') throw error;
      return false;
    }
  }

  #classifyAuthenticationPage(html: string): AuthenticationResult {
    const lowered = html.toLowerCase();
    if (/captcha|recaptcha|hcaptcha/u.test(lowered)) return "CAPTCHA_REQUIRED";
    if (/one.?time|\botp\b|totp|authenticator code/u.test(lowered)) return "MFA_REQUIRED";
    if (/consent|terms and conditions|review profile|accept terms/u.test(lowered)) return "CONSENT_REQUIRED";
    if (/kc-form-login|invalid username|invalid password|login-error/u.test(lowered)) return "INVALID";
    return "PROVIDER_DRIFT";
  }

  #assertAuthenticated(): void {
    if (!this.#authenticated) throw new DgtProviderError("authentication", "DGT session is not authenticated");
  }
}

export function policySetSha256(policies: readonly RockdevDgtCollectionPolicy[]): string {
  return sha256([...policies].sort((left, right) =>
    left.collectionKey.localeCompare(right.collectionKey) ||
    left.policySha256.localeCompare(right.policySha256)).map((policy) => policy.policySha256));
}

export function inventorySha256(items: readonly RefreshedItem[]): string {
  return sha256(items.map(({ inventory }) => ({
    collectionId: inventory.collectionId,
    itemId: inventory.itemId,
    footprint: inventory.footprint,
    assetKey: inventory.assetKey,
    stableMetadataSha256: inventory.stableMetadataSha256,
    estimatedBytes: inventory.estimatedBytes,
  })));
}

export function evidenceSha256(value: unknown): string { return sha256(value); }
