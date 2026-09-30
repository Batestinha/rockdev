import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createInterface } from "node:readline";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  RockdevGeoJsonAreaSchema,
  RockdevTrailAccessClassSchema,
  RockdevTrailClassSchema,
  RockdevTrailRoutingGraphDocumentV1Schema,
  encodeRockdevTrailRoutingGraph,
  type RockdevGeoJsonArea,
  type RockdevTrailAccessClass,
  type RockdevTrailClass,
  type RockdevTrailRoutingEdge,
  type RockdevTrailRoutingNode,
} from "@topomare/rockdev-contracts";
import { z } from "zod";

const MAXIMUM_INPUT_BYTES = 512 * 1_048_576;
const MAXIMUM_FEATURES = 1_000_000;
const MAXIMUM_FEATURE_BYTES = 16 * 1_048_576;
const pavedSurfaces = new Set([
  "asphalt", "concrete", "concrete:lanes", "concrete:plates", "paved", "paving_stones",
  "sett", "cobblestone", "metal", "wood",
]);
const excludedPhysicalHighways = new Set([
  "motorway", "motorway_link", "construction", "proposed", "platform", "planned",
  "abandoned", "disused", "razed", "demolished", "bus_stop", "street_lamp",
  "traffic_signals", "crossing", "elevator", "emergency_bay", "services", "rest_area",
  "turning_circle", "turning_loop", "give_way", "stop", "milestone", "speed_camera",
  "toll_gantry",
]);

const LineFeatureSchema = z.object({
  type: z.literal("Feature"),
  geometry: z.object({
    type: z.literal("LineString"),
    coordinates: z.array(z.tuple([
      z.number().min(-180).max(180),
      z.number().min(-90).max(90),
    ])).min(2).max(100_000),
  }).strict(),
  properties: z.record(z.string(), z.unknown()),
}).passthrough();

const AreaDocumentSchema = z.union([
  RockdevGeoJsonAreaSchema,
  z.object({ type: z.literal("Feature"), geometry: RockdevGeoJsonAreaSchema }).passthrough(),
  z.object({
    type: z.literal("FeatureCollection"),
    features: z.array(z.object({
      type: z.literal("Feature"),
      geometry: RockdevGeoJsonAreaSchema,
    }).passthrough()).min(1).max(10_000),
  }).passthrough(),
]);

export interface NormalizedTrail {
  osmWayId: string;
  trailClass: RockdevTrailClass;
  accessClass: RockdevTrailAccessClass;
  name?: string;
  ref?: string;
  surface?: string;
  tracktype?: string;
  smoothness?: string;
  widthMetres?: number;
  incline?: string;
  sacScale?: string;
  trailVisibility?: string;
  access?: string;
  foot?: string;
  bicycle?: string;
  horse?: string;
  motorVehicle?: string;
  bridge?: string;
  tunnel?: string;
  seasonal?: string;
  openingHours?: string;
  oneWayFoot?: "FORWARD" | "REVERSE";
}

function stringTag(properties: Record<string, unknown>, name: string): string | undefined {
  const nested = properties.tags;
  const value = nested && typeof nested === "object" && !Array.isArray(nested)
    ? (nested as Record<string, unknown>)[name]
    : properties[name];
  return typeof value === "string" && value.length <= 2_000 ? value.trim() || undefined : undefined;
}

export function deriveTrailAccessClass(tags: Record<string, string | undefined>): RockdevTrailAccessClass {
  const value = (tags.foot ?? tags.access)?.toLocaleLowerCase();
  if (value === "no") return "PROHIBITED";
  if (value === "private") return "PRIVATE";
  if (value === "permissive") return "PERMISSIVE";
  if (value === "designated" || value === "official") return "DESIGNATED";
  if (value === "yes" || value === "public") return "ALLOWED";
  return "UNKNOWN";
}

export function normalizePhysicalTrail(properties: Record<string, unknown>): NormalizedTrail | undefined {
  const highway = stringTag(properties, "highway")?.toLocaleLowerCase();
  const surface = stringTag(properties, "surface")?.toLocaleLowerCase();
  const tracktype = stringTag(properties, "tracktype")?.toLocaleLowerCase();
  if (!highway || stringTag(properties, "area") === "yes" || (surface && pavedSurfaces.has(surface))) {
    return undefined;
  }
  const primary: Record<string, RockdevTrailClass> = {
    path: "PATH", footway: "FOOTWAY", track: "TRACK", bridleway: "BRIDLEWAY", steps: "STEPS",
  };
  let trailClass = primary[highway];
  if (!trailClass && ["service", "unclassified", "cycleway"].includes(highway) &&
      ((surface !== undefined && !pavedSurfaces.has(surface)) || tracktype !== undefined)) {
    trailClass = "UNPAVED_ROAD";
  }
  if (!trailClass) return undefined;
  const identifierValue = properties["@id"] ?? properties.id;
  const identifier = typeof identifierValue === "number" && Number.isSafeInteger(identifierValue) &&
      identifierValue > 0
    ? String(identifierValue)
    : typeof identifierValue === "string" && identifierValue.length <= 64
      ? identifierValue.trim()
      : undefined;
  const match = identifier?.match(/^(?:way\/|w)?([0-9]{1,19})$/u);
  if (!match) return undefined;
  const foot = stringTag(properties, "foot");
  const access = stringTag(properties, "access");
  const width = Number(stringTag(properties, "width")?.replace(",", "."));
  const oneWay = stringTag(properties, "oneway:foot")?.toLocaleLowerCase();
  const result: NormalizedTrail = {
    osmWayId: match[1]!,
    trailClass: RockdevTrailClassSchema.parse(trailClass),
    accessClass: RockdevTrailAccessClassSchema.parse(deriveTrailAccessClass({ foot, access })),
  };
  const optional = (key: keyof NormalizedTrail, value: unknown) => {
    if (value !== undefined) Object.assign(result, { [key]: value });
  };
  optional("name", stringTag(properties, "name")?.slice(0, 240));
  optional("ref", stringTag(properties, "ref")?.slice(0, 80));
  optional("surface", surface?.slice(0, 80));
  optional("tracktype", tracktype?.slice(0, 40));
  optional("smoothness", stringTag(properties, "smoothness")?.slice(0, 80));
  if (Number.isFinite(width) && width > 0 && width <= 100) optional("widthMetres", width);
  optional("incline", stringTag(properties, "incline")?.slice(0, 40));
  optional("sacScale", stringTag(properties, "sac_scale")?.slice(0, 80));
  optional("trailVisibility", stringTag(properties, "trail_visibility")?.slice(0, 80));
  optional("access", access?.slice(0, 80));
  optional("foot", foot?.slice(0, 80));
  optional("bicycle", stringTag(properties, "bicycle")?.slice(0, 80));
  optional("horse", stringTag(properties, "horse")?.slice(0, 80));
  optional("motorVehicle", stringTag(properties, "motor_vehicle")?.slice(0, 80));
  optional("bridge", stringTag(properties, "bridge")?.slice(0, 80));
  optional("tunnel", stringTag(properties, "tunnel")?.slice(0, 80));
  optional("seasonal", stringTag(properties, "seasonal")?.slice(0, 80));
  optional("openingHours", stringTag(properties, "opening_hours")?.slice(0, 240));
  if (["yes", "true", "1"].includes(oneWay ?? "")) result.oneWayFoot = "FORWARD";
  else if (oneWay === "-1" || oneWay === "reverse") result.oneWayFoot = "REVERSE";
  return result;
}

export interface NormalizedAccessWay {
  osmWayId: string;
  highway: string;
  accessClass: RockdevTrailAccessClass;
  access?: string;
  foot?: string;
}

export function normalizePhysicalAccessWay(
  properties: Record<string, unknown>,
): NormalizedAccessWay | undefined {
  const highway = stringTag(properties, "highway")?.toLocaleLowerCase();
  if (!highway || !/^[a-z][a-z0-9_]{0,39}$/u.test(highway) ||
      excludedPhysicalHighways.has(highway) || stringTag(properties, "area") === "yes") return undefined;
  const identifierValue = properties["@id"] ?? properties.id;
  const identifier = typeof identifierValue === "number" && Number.isSafeInteger(identifierValue) &&
      identifierValue > 0
    ? String(identifierValue)
    : typeof identifierValue === "string" && identifierValue.length <= 64
      ? identifierValue.trim()
      : undefined;
  const match = identifier?.match(/^(?:way\/|w)?([0-9]{1,20})$/u);
  if (!match) return undefined;
  const access = stringTag(properties, "access")?.toLocaleLowerCase();
  const foot = stringTag(properties, "foot")?.toLocaleLowerCase();
  return {
    osmWayId: match[1]!,
    highway,
    accessClass: RockdevTrailAccessClassSchema.parse(deriveTrailAccessClass({ access, foot })),
    ...(access ? { access: access.slice(0, 80) } : {}),
    ...(foot ? { foot: foot.slice(0, 80) } : {}),
  };
}

function areaPolygons(area: RockdevGeoJsonArea): [number, number][][][] {
  return area.type === "Polygon" ? [area.coordinates] : area.coordinates;
}

function pointInRing(point: [number, number], ring: [number, number][]): boolean {
  let inside = false;
  for (let current = 0, previous = ring.length - 1; current < ring.length; previous = current++) {
    const [x, y] = ring[current]!;
    const [previousX, previousY] = ring[previous]!;
    if ((y > point[1]) !== (previousY > point[1]) &&
        point[0] < (previousX - x) * (point[1] - y) / (previousY - y) + x) inside = !inside;
  }
  return inside;
}

function areaContains(area: RockdevGeoJsonArea, point: [number, number]): boolean {
  return areaPolygons(area).some((polygon) =>
    pointInRing(point, polygon[0] ?? []) && polygon.slice(1).every((ring) => !pointInRing(point, ring)));
}

type Bounds = [west: number, south: number, east: number, north: number];

function boundsForArea(area: RockdevGeoJsonArea): Bounds {
  const points = areaPolygons(area).flatMap((polygon) => polygon.flatMap((ring) => ring));
  return points.reduce<Bounds>((bounds, [longitude, latitude]) => [
    Math.min(bounds[0], longitude), Math.min(bounds[1], latitude),
    Math.max(bounds[2], longitude), Math.max(bounds[3], latitude),
  ], [Infinity, Infinity, -Infinity, -Infinity]);
}

function lineIntersectsBounds(coordinates: [number, number][], bounds: Bounds): boolean {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [longitude, latitude] of coordinates) {
    west = Math.min(west, longitude);
    south = Math.min(south, latitude);
    east = Math.max(east, longitude);
    north = Math.max(north, latitude);
  }
  return east >= bounds[0] && west <= bounds[2] && north >= bounds[1] && south <= bounds[3];
}

function segmentIntersectionT(
  start: [number, number],
  end: [number, number],
  left: [number, number],
  right: [number, number],
): number | undefined {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const edgeX = right[0] - left[0];
  const edgeY = right[1] - left[1];
  const denominator = dx * edgeY - dy * edgeX;
  if (Math.abs(denominator) < 1e-14) return undefined;
  const offsetX = left[0] - start[0];
  const offsetY = left[1] - start[1];
  const t = (offsetX * edgeY - offsetY * edgeX) / denominator;
  const u = (offsetX * dy - offsetY * dx) / denominator;
  return t > 0 && t < 1 && u >= 0 && u <= 1 ? t : undefined;
}

function interpolate(
  start: [number, number],
  end: [number, number],
  progress: number,
): [number, number] {
  return [start[0] + (end[0] - start[0]) * progress, start[1] + (end[1] - start[1]) * progress];
}

export function clipLineToArea(
  coordinates: [number, number][],
  area: RockdevGeoJsonArea,
): [number, number][][] {
  const pieces: [number, number][][] = [];
  for (let index = 1; index < coordinates.length; index += 1) {
    const start = coordinates[index - 1]!;
    const end = coordinates[index]!;
    const breaks = [0, 1];
    for (const polygon of areaPolygons(area)) {
      for (const ring of polygon) {
        for (let edge = 1; edge < ring.length; edge += 1) {
          const progress = segmentIntersectionT(start, end, ring[edge - 1]!, ring[edge]!);
          if (progress !== undefined) breaks.push(progress);
        }
      }
    }
    breaks.sort((left, right) => left - right);
    for (let interval = 1; interval < breaks.length; interval += 1) {
      const left = breaks[interval - 1]!;
      const right = breaks[interval]!;
      if (right - left < 1e-12 || !areaContains(area, interpolate(start, end, (left + right) / 2))) continue;
      const clippedStart = interpolate(start, end, left);
      const clippedEnd = interpolate(start, end, right);
      const last = pieces.at(-1);
      if (last && last.at(-1)?.[0] === clippedStart[0] && last.at(-1)?.[1] === clippedStart[1]) {
        last.push(clippedEnd);
      } else pieces.push([clippedStart, clippedEnd]);
    }
  }
  return pieces;
}

function metres(left: [number, number], right: [number, number]): number {
  const radians = (value: number) => value * Math.PI / 180;
  return Math.hypot(
    radians(right[0] - left[0]) * Math.cos(radians((left[1] + right[1]) / 2)),
    radians(right[1] - left[1]),
  ) * 6_371_008.8;
}

function extractArea(document: z.infer<typeof AreaDocumentSchema>): RockdevGeoJsonArea {
  if (document.type === "Polygon" || document.type === "MultiPolygon") return document;
  if (document.type === "Feature") return document.geometry;
  const polygons = document.features.flatMap((feature) => areaPolygons(feature.geometry));
  return { type: "MultiPolygon", coordinates: polygons };
}

async function readArea(path: string): Promise<RockdevGeoJsonArea> {
  const handle = await boundedFile(path, 32 * 1_048_576);
  try {
    return extractArea(AreaDocumentSchema.parse(JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(await handle.readFile()),
    )));
  } finally { await handle.close(); }
}

async function boundedFile(path: string, maximumBytes: number) {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error("trail artifact paths must be absolute");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const metadata = await handle.stat();
  if (!metadata.isFile() || metadata.size < 1 || metadata.size > maximumBytes) {
    await handle.close();
    throw new Error("trail artifact input is not one bounded regular file");
  }
  return handle;
}

export async function buildTrailArtifacts(input: {
  geoJsonSequencePath: string;
  landAreaPath: string;
  outputTrailsPath: string;
  outputJunctionsPath: string;
  outputGraphPath?: string;
  outputAccessWaysPath?: string;
  graphVersion?: string;
  sourceSnapshot: string;
}): Promise<{ features: number; nodes: number; edges: number; lengthMetres: number;
  accessWays: number; accessHighwayClasses: string[] }> {
  const area = await readArea(input.landAreaPath);
  const areaBounds = boundsForArea(area);
  const source = await boundedFile(input.geoJsonSequencePath, MAXIMUM_INPUT_BYTES);
  const trails = await open(input.outputTrailsPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  const junctions = await open(input.outputJunctionsPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  const graphOutput = input.outputGraphPath ? await open(input.outputGraphPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600) : undefined;
  const accessWays = input.outputAccessWaysPath
    ? await open(input.outputAccessWaysPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    : undefined;
  const nodes: RockdevTrailRoutingNode[] = [];
  const edges: RockdevTrailRoutingEdge[] = [];
  const nodeIds = new Map<string, number>();
  const incidence = new Map<number, number>();
  let features = 0;
  let sourceFeatures = 0;
  let lengthMetres = 0;
  let accessWayCount = 0;
  const accessHighwayClasses = new Set<string>();
  const nodeId = (coordinate: [number, number]) => {
    const longitude = Math.round(coordinate[0] * 10_000_000) / 10_000_000;
    const latitude = Math.round(coordinate[1] * 10_000_000) / 10_000_000;
    const key = `${longitude},${latitude}`;
    let id = nodeIds.get(key);
    if (id === undefined) {
      id = nodes.length;
      nodeIds.set(key, id);
      nodes.push({ id, longitude, latitude });
    }
    return id;
  };
  try {
    const lines = createInterface({ input: source.createReadStream({ autoClose: false }), crlfDelay: Infinity });
    for await (const rawLine of lines) {
      const line = rawLine.startsWith("\u001e") ? rawLine.slice(1) : rawLine;
      if (!line.trim()) continue;
      sourceFeatures += 1;
      if (sourceFeatures > MAXIMUM_FEATURES || Buffer.byteLength(line, "utf8") > MAXIMUM_FEATURE_BYTES) {
        throw new Error("trail source feature count or byte size exceeded its bound");
      }
      const feature = LineFeatureSchema.safeParse(JSON.parse(line));
      if (!feature.success) continue;
      const normalizedAccess = normalizePhysicalAccessWay(feature.data.properties);
      if (normalizedAccess && accessWays &&
          lineIntersectsBounds(feature.data.geometry.coordinates, areaBounds)) {
        const accessPieces = clipLineToArea(feature.data.geometry.coordinates, area);
        for (const piece of accessPieces) {
          if (piece.length < 2) continue;
          if (accessWayCount >= MAXIMUM_FEATURES) {
            throw new Error("physical access-way feature count exceeded its bound");
          }
          accessWayCount += 1;
          accessHighwayClasses.add(normalizedAccess.highway);
          await accessWays.write(`${JSON.stringify({
            type: "Feature",
            id: normalizedAccess.osmWayId,
            properties: {
              way_id: normalizedAccess.osmWayId,
              highway: normalizedAccess.highway,
              access_class: normalizedAccess.accessClass,
              ...(normalizedAccess.access ? { access: normalizedAccess.access } : {}),
              ...(normalizedAccess.foot ? { foot: normalizedAccess.foot } : {}),
              source_snapshot: input.sourceSnapshot,
            },
            geometry: { type: "LineString", coordinates: piece },
          })}\n`);
        }
      }
      const normalized = normalizePhysicalTrail(feature.data.properties);
      if (!normalized) continue;
      if (!lineIntersectsBounds(feature.data.geometry.coordinates, areaBounds)) continue;
      const pieces = clipLineToArea(feature.data.geometry.coordinates, area);
      for (const piece of pieces) {
        if (piece.length < 2) continue;
        if (features >= MAXIMUM_FEATURES) throw new Error("trail feature count exceeded its bound");
        features += 1;
        const properties = { ...normalized, sourceSnapshot: input.sourceSnapshot };
        await trails.write(`${JSON.stringify({
          type: "Feature", properties, geometry: { type: "LineString", coordinates: piece },
        })}\n`);
        for (let index = 1; index < piece.length; index += 1) {
          const fromCoordinate = piece[index - 1]!;
          const toCoordinate = piece[index]!;
          const distanceMetres = Math.max(1, Math.round(metres(fromCoordinate, toCoordinate)));
          lengthMetres += distanceMetres;
          if (["PROHIBITED", "PRIVATE"].includes(normalized.accessClass)) continue;
          const from = nodeId(fromCoordinate);
          const to = nodeId(toCoordinate);
          if (from === to) continue; // Repeated OSM nodes and sub-grid segments carry no route.
          incidence.set(from, (incidence.get(from) ?? 0) + 1);
          incidence.set(to, (incidence.get(to) ?? 0) + 1);
          const shared = {
            distanceMetres,
            trailClass: normalized.trailClass,
            accessClass: normalized.accessClass,
            osmWayId: normalized.osmWayId,
            ...(normalized.name ? { name: normalized.name } : {}),
            ...(normalized.ref ? { ref: normalized.ref } : {}),
          };
          if (normalized.oneWayFoot !== "REVERSE") edges.push({ from, to, ...shared });
          if (normalized.oneWayFoot !== "FORWARD") edges.push({ from: to, to: from, ...shared });
        }
      }
    }
    for (const node of nodes) {
      if ((incidence.get(node.id) ?? 0) < 3) continue;
      await junctions.write(`${JSON.stringify({
        type: "Feature", properties: { degree: incidence.get(node.id), sourceSnapshot: input.sourceSnapshot },
        geometry: { type: "Point", coordinates: [node.longitude, node.latitude] },
      })}\n`);
    }
    if (graphOutput) {
    const graph = RockdevTrailRoutingGraphDocumentV1Schema.parse({
      contract: "topomare.rockdev.trail-routing-graph.v1",
      graphVersion: input.graphVersion,
      sourceSnapshot: input.sourceSnapshot,
      nodes,
      edges,
    });
    const encoded = encodeRockdevTrailRoutingGraph(graph);
    if (encoded.byteLength > 67_108_864) throw new Error("routing graph exceeds 64 MiB");
    await graphOutput.writeFile(encoded);
    }
    await Promise.all([trails.sync(), junctions.sync(), graphOutput?.sync(), accessWays?.sync()]);
    return {
      features, nodes: nodes.length, edges: edges.length, lengthMetres,
      accessWays: accessWayCount,
      accessHighwayClasses: [...accessHighwayClasses].sort(),
    };
  } finally {
    await Promise.all([
      source.close(), trails.close(), junctions.close(), graphOutput?.close(), accessWays?.close(),
    ]);
  }
}

async function main(): Promise<void> {
  const arguments_ = process.argv.slice(2);
  const flags = ["--input", "--land-aoi", "--trails", "--junctions", "--graph", "--access-ways", "--graph-version", "--source-snapshot"];
  if (arguments_.length !== flags.length * 2 || flags.some((flag, index) => arguments_[index * 2] !== flag)) {
    throw new Error("usage: build-trail-artifacts.ts --input /abs/highways.geojsonseq --land-aoi /abs/land.geojson --trails /abs/trails.geojsonseq --junctions /abs/junctions.geojsonseq --graph /abs/graph.pbf --access-ways /abs/access.geojsonseq --graph-version version --source-snapshot ISO_TIME");
  }
  const result = await buildTrailArtifacts({
    geoJsonSequencePath: arguments_[1]!,
    landAreaPath: arguments_[3]!,
    outputTrailsPath: arguments_[5]!,
    outputJunctionsPath: arguments_[7]!,
    outputGraphPath: arguments_[9]!,
    outputAccessWaysPath: arguments_[11]!,
    graphVersion: arguments_[13]!,
    sourceSnapshot: arguments_[15]!,
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
