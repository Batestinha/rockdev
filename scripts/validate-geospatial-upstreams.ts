import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { IsoDateTimeSchema, NonEmptyIdentifierSchema } from "@topomare/rockdev-contracts";
import { z } from "zod";

const MAXIMUM_MANIFEST_BYTES = 1_048_576;
const MAXIMUM_PROBE_BYTES = 4 * 1_048_576;
const TIMEOUT_MILLISECONDS = 20_000;

const HttpsUrlSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "upstream probes require credential-free HTTPS URLs without fragments",
    });
  }
});

export const GeospatialUpstreamValidationManifestSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.geospatial-upstream-validation.v1"),
  documents: z.array(z.object({
    probeId: NonEmptyIdentifierSchema,
    url: HttpsUrlSchema,
    maximumBytes: z.number().int().positive().max(MAXIMUM_PROBE_BYTES),
    expectedFragments: z.array(z.string().min(1).max(500)).min(1).max(30),
  }).strict()).min(1).max(20),
  wms: z.object({
    probeId: NonEmptyIdentifierSchema,
    baseUrl: HttpsUrlSchema.refine((value) => new URL(value).search === "", {
      message: "WMS base URL cannot contain a query",
    }),
    version: z.literal("1.1.1"),
    layer: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._,:-]{0,511}$/u),
    spatialReference: z.literal("EPSG:3857"),
    format: z.literal("image/jpeg"),
    tileSize: z.literal(256),
    sampleBbox: z.tuple([
      z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite(),
    ]).refine((bbox) => bbox[0] < bbox[2] && bbox[1] < bbox[3]),
    maximumCapabilitiesBytes: z.number().int().positive().max(MAXIMUM_PROBE_BYTES),
    maximumMapBytes: z.number().int().positive().max(MAXIMUM_PROBE_BYTES),
    expectedCorsAllowOrigin: z.literal("*"),
  }).strict(),
}).strict();

export type GeospatialUpstreamValidationManifest = z.infer<
  typeof GeospatialUpstreamValidationManifestSchema
>;

interface ProbeEvidence {
  probeId: string;
  url: string;
  contentType: string;
  byteSize: number;
  sha256: string;
}

async function boundedResponseBody(response: Response, maximumBytes: number): Promise<Uint8Array> {
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null && Number(declaredLength) > maximumBytes) {
    throw new Error("upstream response exceeds its declared byte bound");
  }
  if (!response.body) throw new Error("upstream response has no body");
  const chunks: Uint8Array[] = [];
  let byteSize = 0;
  for await (const chunk of response.body) {
    const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    byteSize += bytes.byteLength;
    if (byteSize > maximumBytes) throw new Error("upstream response exceeded its byte bound");
    chunks.push(bytes);
  }
  const body = new Uint8Array(byteSize);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function evidence(probeId: string, url: string, response: Response, body: Uint8Array): ProbeEvidence {
  return {
    probeId,
    url,
    contentType: response.headers.get("content-type") ?? "",
    byteSize: body.byteLength,
    sha256: createHash("sha256").update(body).digest("hex"),
  };
}

function searchableText(body: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(body)
    .replace(/&nbsp;|&#160;/giu, " ")
    .replace(/\s+/gu, " ");
}

async function fetchBounded(
  fetchImplementation: typeof fetch,
  url: string,
  maximumBytes: number,
): Promise<{ response: Response; body: Uint8Array }> {
  const response = await fetchImplementation(url, {
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MILLISECONDS),
    headers: { accept: "application/json, application/xml, text/xml, text/html, image/jpeg" },
  });
  if (!response.ok) throw new Error(`upstream probe failed (${response.status}) for ${url}`);
  return { response, body: await boundedResponseBody(response, maximumBytes) };
}

export async function validateGeospatialUpstreams(
  input: GeospatialUpstreamValidationManifest,
  options: { fetchImplementation?: typeof fetch; retrievedAt?: string } = {},
): Promise<{
  schemaVersion: 1;
  contract: "topomare.rockdev.geospatial-upstream-evidence.v1";
  retrievedAt: string;
  probes: ProbeEvidence[];
}> {
  const manifest = GeospatialUpstreamValidationManifestSchema.parse(input);
  const fetchImplementation = options.fetchImplementation ?? fetch;
  const retrievedAt = IsoDateTimeSchema.parse(options.retrievedAt ?? new Date().toISOString());
  const documentEvidence = await Promise.all(manifest.documents.map(async (probe) => {
    const { response, body } = await fetchBounded(
      fetchImplementation,
      probe.url,
      probe.maximumBytes,
    );
    const document = searchableText(body);
    for (const fragment of probe.expectedFragments) {
      if (!document.includes(fragment)) {
        throw new Error(`upstream probe ${probe.probeId} is missing reviewed fragment: ${fragment}`);
      }
    }
    return evidence(probe.probeId, probe.url, response, body);
  }));

  const capabilitiesUrl = new URL(manifest.wms.baseUrl);
  capabilitiesUrl.search = new URLSearchParams({
    service: "WMS",
    request: "GetCapabilities",
  }).toString();
  const mapUrl = new URL(manifest.wms.baseUrl);
  mapUrl.search = new URLSearchParams({
    service: "WMS",
    request: "GetMap",
    version: manifest.wms.version,
    layers: manifest.wms.layer,
    styles: "",
    format: manifest.wms.format,
    transparent: "false",
    srs: manifest.wms.spatialReference,
    bbox: manifest.wms.sampleBbox.join(","),
    width: String(manifest.wms.tileSize),
    height: String(manifest.wms.tileSize),
  }).toString();
  const [capabilities, map] = await Promise.all([
    fetchBounded(fetchImplementation, capabilitiesUrl.href, manifest.wms.maximumCapabilitiesBytes),
    fetchBounded(fetchImplementation, mapUrl.href, manifest.wms.maximumMapBytes),
  ]);
  const capabilitiesText = searchableText(capabilities.body);
  for (const expected of [manifest.wms.layer, manifest.wms.spatialReference]) {
    if (!capabilitiesText.includes(expected)) {
      throw new Error(`WMS capabilities do not contain ${expected}`);
    }
  }
  const mapContentType = map.response.headers.get("content-type")?.split(";", 1)[0]?.trim();
  if (
    mapContentType !== manifest.wms.format || map.body[0] !== 0xff || map.body[1] !== 0xd8 ||
    map.response.headers.get("access-control-allow-origin") !== manifest.wms.expectedCorsAllowOrigin
  ) {
    throw new Error("WMS map probe is not one CORS-enabled JPEG response");
  }
  return {
    schemaVersion: 1,
    contract: "topomare.rockdev.geospatial-upstream-evidence.v1",
    retrievedAt,
    probes: [
      ...documentEvidence,
      evidence(`${manifest.wms.probeId}-capabilities`, capabilitiesUrl.href, capabilities.response,
        capabilities.body),
      evidence(`${manifest.wms.probeId}-map`, mapUrl.href, map.response, map.body),
    ],
  };
}

async function readManifest(path: string): Promise<GeospatialUpstreamValidationManifest> {
  if (!isAbsolute(path) || resolve(path) !== path) {
    throw new Error("upstream validation manifest path must be absolute and normalized");
  }
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 2 || metadata.size > MAXIMUM_MANIFEST_BYTES) {
      throw new Error("upstream validation manifest is not one bounded regular file");
    }
    return GeospatialUpstreamValidationManifestSchema.parse(JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(await handle.readFile()),
    ));
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const arguments_ = process.argv.slice(2);
  if (arguments_.length !== 2 || arguments_[0] !== "--manifest") {
    throw new Error("usage: validate-geospatial-upstreams.ts --manifest /absolute/manifest.json");
  }
  const report = await validateGeospatialUpstreams(await readManifest(arguments_[1]!));
  process.stdout.write(`${JSON.stringify(report)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
