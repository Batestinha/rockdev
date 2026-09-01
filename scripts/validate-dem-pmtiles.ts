import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RockdevGeoJsonAreaSchema, type RockdevGeoJsonArea } from "@topomare/rockdev-contracts";
import { decodeCanonicalImage } from "@topomare/rockdev-pixel-decoder";
import { TileType } from "pmtiles";
import {
  enumerateArchiveTiles,
  openLocalPmtiles,
  tilePixelLatitude,
  tilePixelLongitude,
  type TileCoordinate,
} from "./lib/local-pmtiles.js";

function parseArguments(arguments_: string[]): Record<string, string> {
  if (arguments_.length % 2 !== 0) throw new Error("DEM validator arguments require flag/value pairs");
  const values: Record<string, string> = {};
  for (let index = 0; index < arguments_.length; index += 2) {
    const flag = arguments_[index]!;
    if (!flag.startsWith("--") || values[flag] !== undefined) throw new Error("invalid DEM validator flag");
    values[flag] = arguments_[index + 1]!;
  }
  const expected = [
    "--archive", "--minimum-zoom", "--maximum-zoom", "--minimum-elevation",
    "--maximum-elevation", "--nodata-policy", "--land-aoi", "--positive-terrain",
    "--positive-terrain-threshold", "--gdal-location-info",
  ];
  if (Object.keys(values).length !== expected.length || expected.some((flag) => values[flag] === undefined)) {
    throw new Error("DEM validator requires archive, zoom/range bounds, NoData policy, and land AOI");
  }
  if (values["--nodata-policy"] !== "outside-land-only") throw new Error("unsupported DEM NoData policy");
  return values;
}

export function parseLandAreaDocument(value: unknown): RockdevGeoJsonArea {
  if (typeof value === "object" && value !== null && "type" in value) {
    const document = value as { type?: unknown; geometry?: unknown; features?: unknown };
    if (document.type === "Feature") return RockdevGeoJsonAreaSchema.parse(document.geometry);
    if (document.type === "FeatureCollection" && Array.isArray(document.features) &&
        document.features.length === 1) {
      return RockdevGeoJsonAreaSchema.parse(
        (document.features[0] as { geometry?: unknown } | undefined)?.geometry,
      );
    }
  }
  return RockdevGeoJsonAreaSchema.parse(value);
}

async function readLandArea(path: string): Promise<RockdevGeoJsonArea> {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error("land AOI path must be absolute");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 2 || metadata.size > 32 * 1_048_576) {
      throw new Error("land AOI is not one bounded regular file");
    }
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await handle.readFile()));
    return parseLandAreaDocument(value);
  } finally { await handle.close(); }
}

interface GeographicBounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

interface PreparedRing {
  bounds: GeographicBounds;
  edges: Array<{
    x: number;
    y: number;
    previousX: number;
    previousY: number;
  }>;
  edgeBuckets: number[][];
}

interface PreparedLandArea {
  bounds: GeographicBounds;
  polygons: Array<{ outer: PreparedRing; holes: PreparedRing[] }>;
}

interface ArchiveGeographicBounds extends GeographicBounds {
  minimumZoom: number;
  maximumZoom: number;
}

// The terrestrial mask is derived from a 5 m raster and the DEM coastline is
// independently resampled.  A small inward guard keeps legitimate sea-level
// shoreline pixels from being treated as terrain voids while still rejecting
// zero pits in the interior of the park.
const LAND_ZERO_GUARD_METRES = 10;
const WEB_MERCATOR_INITIAL_RESOLUTION_METRES = 156_543.033_928_040_97;

function ringBounds(ring: [number, number][]): GeographicBounds {
  let west = Number.POSITIVE_INFINITY;
  let south = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  let north = Number.NEGATIVE_INFINITY;
  for (const [longitude, latitude] of ring) {
    west = Math.min(west, longitude);
    south = Math.min(south, latitude);
    east = Math.max(east, longitude);
    north = Math.max(north, latitude);
  }
  if (![west, south, east, north].every(Number.isFinite)) {
    throw new Error("land AOI contains an empty or non-finite ring");
  }
  return { west, south, east, north };
}

function boundsContain(bounds: GeographicBounds, point: [number, number]): boolean {
  return point[0] >= bounds.west && point[0] <= bounds.east &&
    point[1] >= bounds.south && point[1] <= bounds.north;
}

function boundsIntersect(left: GeographicBounds, right: GeographicBounds): boolean {
  return left.west <= right.east && left.east >= right.west &&
    left.south <= right.north && left.north >= right.south;
}

function boundedBucketIndex(bounds: GeographicBounds, bucketCount: number, latitude: number): number {
  if (bucketCount <= 1 || bounds.north === bounds.south) return 0;
  const index = Math.floor(
    (latitude - bounds.south) / (bounds.north - bounds.south) * bucketCount,
  );
  return Math.max(0, Math.min(bucketCount - 1, index));
}

function prepareRing(coordinates: [number, number][]): PreparedRing {
  const bounds = ringBounds(coordinates);
  const edges: PreparedRing["edges"] = [];
  for (let current = 0, previous = coordinates.length - 1;
    current < coordinates.length; previous = current++) {
    const [x, y] = coordinates[current]!;
    const [previousX, previousY] = coordinates[previous]!;
    // Horizontal edges can never toggle the exact even/odd test below.
    if (y !== previousY) edges.push({ x, y, previousX, previousY });
  }
  const edgeBuckets = Array.from(
    { length: Math.min(4_096, Math.max(1, Math.ceil(edges.length / 32))) },
    () => [] as number[],
  );
  for (const [edgeIndex, edge] of edges.entries()) {
    const first = boundedBucketIndex(
      bounds, edgeBuckets.length, Math.min(edge.y, edge.previousY),
    );
    const last = boundedBucketIndex(
      bounds, edgeBuckets.length, Math.max(edge.y, edge.previousY),
    );
    for (let bucket = first; bucket <= last; bucket += 1) {
      edgeBuckets[bucket]!.push(edgeIndex);
    }
  }
  return { bounds, edges, edgeBuckets };
}

function pointInPreparedRing(point: [number, number], ring: PreparedRing): boolean {
  if (!boundsContain(ring.bounds, point)) return false;
  let inside = false;
  const bucket = ring.edgeBuckets[
    boundedBucketIndex(ring.bounds, ring.edgeBuckets.length, point[1])
  ]!;
  for (const edgeIndex of bucket) {
    const { x, y, previousX, previousY } = ring.edges[edgeIndex]!;
    if ((y > point[1]) !== (previousY > point[1]) &&
        point[0] < (previousX - x) * (point[1] - y) / (previousY - y) + x) inside = !inside;
  }
  return inside;
}

function prepareLandArea(area: RockdevGeoJsonArea): PreparedLandArea {
  const coordinates = area.type === "Polygon" ? [area.coordinates] : area.coordinates;
  const polygons = coordinates.map((polygon) => {
    const [outer, ...holes] = polygon.map(prepareRing);
    if (!outer) throw new Error("land AOI polygon has no outer ring");
    return { outer, holes };
  });
  if (polygons.length < 1) throw new Error("land AOI has no polygons");
  return {
    bounds: {
      west: Math.min(...polygons.map(({ outer }) => outer.bounds.west)),
      south: Math.min(...polygons.map(({ outer }) => outer.bounds.south)),
      east: Math.max(...polygons.map(({ outer }) => outer.bounds.east)),
      north: Math.max(...polygons.map(({ outer }) => outer.bounds.north)),
    },
    polygons,
  };
}

function contains(
  area: PreparedLandArea,
  point: [number, number],
  candidates: PreparedLandArea["polygons"] = area.polygons,
): boolean {
  if (!boundsContain(area.bounds, point)) return false;
  return candidates.some(({ outer, holes }) =>
    pointInPreparedRing(point, outer) &&
    holes.every((hole) => !boundsContain(hole.bounds, point) ||
      !pointInPreparedRing(point, hole))
  );
}

export function landAreaContains(area: RockdevGeoJsonArea, point: [number, number]): boolean {
  return contains(prepareLandArea(area), point);
}

function landContainsGuardedTilePixel(
  area: PreparedLandArea,
  candidates: PreparedLandArea["polygons"],
  coordinate: TileCoordinate,
  x: number,
  y: number,
): boolean {
  const centreLatitude = tilePixelLatitude(coordinate, y + 0.5);
  const metresPerPixel = WEB_MERCATOR_INITIAL_RESOLUTION_METRES *
    Math.cos(centreLatitude * Math.PI / 180) / 2 ** coordinate.z;
  const guardPixels = Math.max(1, LAND_ZERO_GUARD_METRES / metresPerPixel);
  const footprint = [
    [tilePixelLongitude(coordinate, x - guardPixels),
      tilePixelLatitude(coordinate, y - guardPixels)],
    [tilePixelLongitude(coordinate, x + 1 + guardPixels),
      tilePixelLatitude(coordinate, y - guardPixels)],
    [tilePixelLongitude(coordinate, x + 1 + guardPixels),
      tilePixelLatitude(coordinate, y + 1 + guardPixels)],
    [tilePixelLongitude(coordinate, x - guardPixels),
      tilePixelLatitude(coordinate, y + 1 + guardPixels)],
  ] as [number, number][];
  return footprint.every((point) => contains(area, point, candidates));
}

export function landAreaContainsGuardedTilePixel(
  area: RockdevGeoJsonArea,
  coordinate: TileCoordinate,
  x: number,
  y: number,
): boolean {
  const prepared = prepareLandArea(area);
  const tileBounds = {
    west: tilePixelLongitude(coordinate, 0),
    south: tilePixelLatitude(coordinate, 256),
    east: tilePixelLongitude(coordinate, 256),
    north: tilePixelLatitude(coordinate, 0),
  };
  const candidates = boundsIntersect(prepared.bounds, tileBounds)
    ? prepared.polygons.filter(({ outer }) => boundsIntersect(outer.bounds, tileBounds))
    : [];
  return landContainsGuardedTilePixel(prepared, candidates, coordinate, x, y);
}

export function hasNearZeroNeighbourhood(
  nearZero: Uint8Array,
  width: number,
  x: number,
  y: number,
): boolean {
  if (!Number.isSafeInteger(width) || width < 3 || nearZero.length % width !== 0) {
    throw new Error("near-zero raster dimensions are invalid");
  }
  const height = nearZero.length / width;
  if (x < 1 || x >= width - 1 || y < 1 || y >= height - 1) return false;
  for (let row = y - 1; row <= y + 1; row += 1) {
    for (let column = x - 1; column <= x + 1; column += 1) {
      if (nearZero[row * width + column] !== 1) return false;
    }
  }
  return true;
}

export function validateCompleteRectangularPyramid(
  tiles: TileCoordinate[],
  bounds: ArchiveGeographicBounds,
): void {
  const byZoom = new Map<number, TileCoordinate[]>();
  const identities = new Set<string>();
  for (const tile of tiles) {
    const identity = `${tile.z}/${tile.x}/${tile.y}`;
    if (!Number.isSafeInteger(tile.z) || !Number.isSafeInteger(tile.x) ||
        !Number.isSafeInteger(tile.y) || tile.z < bounds.minimumZoom ||
        tile.z > bounds.maximumZoom || identities.has(identity)) {
      throw new Error("DEM PMTiles coverage contains an invalid or duplicate coordinate");
    }
    identities.add(identity);
    const zoomTiles = byZoom.get(tile.z) ?? [];
    zoomTiles.push(tile);
    byZoom.set(tile.z, zoomTiles);
  }
  const geographicTolerance = 0.000_002;
  let previous: { minimumX: number; maximumX: number; minimumY: number; maximumY: number } | undefined;
  for (let zoom = bounds.minimumZoom; zoom <= bounds.maximumZoom; zoom += 1) {
    const zoomTiles = byZoom.get(zoom);
    if (!zoomTiles || zoomTiles.length < 1) {
      throw new Error(`DEM PMTiles coverage is empty at zoom ${zoom}`);
    }
    const minimumX = Math.min(...zoomTiles.map(({ x }) => x));
    const maximumX = Math.max(...zoomTiles.map(({ x }) => x));
    const minimumY = Math.min(...zoomTiles.map(({ y }) => y));
    const maximumY = Math.max(...zoomTiles.map(({ y }) => y));
    const width = maximumX - minimumX + 1;
    const height = maximumY - minimumY + 1;
    if (!Number.isSafeInteger(width * height) || width * height !== zoomTiles.length) {
      throw new Error(`DEM PMTiles coverage is not rectangular at zoom ${zoom}`);
    }
    for (let y = minimumY; y <= maximumY; y += 1) {
      for (let x = minimumX; x <= maximumX; x += 1) {
        if (!identities.has(`${zoom}/${x}/${y}`)) {
          throw new Error(`DEM PMTiles coverage is missing tile ${zoom}/${x}/${y}`);
        }
      }
    }
    const northWest = { z: zoom, x: minimumX, y: minimumY };
    const southEast = { z: zoom, x: maximumX, y: maximumY };
    const rectangle = {
      west: tilePixelLongitude(northWest, 0),
      east: tilePixelLongitude(southEast, 256),
      north: tilePixelLatitude(northWest, 0),
      south: tilePixelLatitude(southEast, 256),
    };
    const innerEdges = {
      west: tilePixelLongitude(northWest, 256),
      east: tilePixelLongitude(southEast, 0),
      north: tilePixelLatitude(northWest, 256),
      south: tilePixelLatitude(southEast, 0),
    };
    if (rectangle.west > bounds.west + geographicTolerance ||
        rectangle.east < bounds.east - geographicTolerance ||
        rectangle.south > bounds.south + geographicTolerance ||
        rectangle.north < bounds.north - geographicTolerance ||
        innerEdges.west <= bounds.west - geographicTolerance ||
        innerEdges.east >= bounds.east + geographicTolerance ||
        innerEdges.north >= bounds.north + geographicTolerance ||
        innerEdges.south <= bounds.south - geographicTolerance) {
      throw new Error(`DEM PMTiles tile rectangle does not tightly cover its bounds at zoom ${zoom}`);
    }
    if (previous && (
      minimumX < previous.minimumX * 2 || minimumX > previous.minimumX * 2 + 1 ||
      maximumX < previous.maximumX * 2 || maximumX > previous.maximumX * 2 + 1 ||
      minimumY < previous.minimumY * 2 || minimumY > previous.minimumY * 2 + 1 ||
      maximumY < previous.maximumY * 2 || maximumY > previous.maximumY * 2 + 1
    )) {
      throw new Error(`DEM PMTiles coverage is not a coherent pyramid at zoom ${zoom}`);
    }
    previous = { minimumX, maximumX, minimumY, maximumY };
  }
}

function decodeElevation(pixels: Buffer, offset: number): number {
  return pixels[offset]! * 256 + pixels[offset + 1]! + pixels[offset + 2]! / 256 - 32_768;
}

interface ZeroVoidCandidate {
  coordinate: TileCoordinate;
  longitude: number;
  latitude: number;
}

const MAXIMUM_ZERO_VOID_CANDIDATES = 100_000;
const POSITIVE_TERRAIN_GUARD_METRES = 10;

export function positiveTerrainSupportsLand(
  elevations: readonly number[],
  threshold: number,
): boolean {
  return elevations.length === 9 && elevations.every((value) =>
    Number.isFinite(value) && value > threshold);
}

function guardedTerrainSamplePoints(candidate: ZeroVoidCandidate): Array<[number, number]> {
  const latitudeOffset = POSITIVE_TERRAIN_GUARD_METRES / 111_320;
  const longitudeOffset = POSITIVE_TERRAIN_GUARD_METRES /
    (111_320 * Math.cos(candidate.latitude * Math.PI / 180));
  return [-1, 0, 1].flatMap((latitudeDirection) =>
    [-1, 0, 1].map((longitudeDirection): [number, number] => [
      candidate.longitude + longitudeDirection * longitudeOffset,
      candidate.latitude + latitudeDirection * latitudeOffset,
    ]));
}

async function boundedRegularFile(path: string, maximumBytes: number, label: string): Promise<void> {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error(`${label} path must be absolute`);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 1 || metadata.size > maximumBytes) {
      throw new Error(`${label} is not one bounded regular file`);
    }
  } finally { await handle.close(); }
}

async function samplePositiveTerrain(
  candidates: ZeroVoidCandidate[],
  rasterPath: string,
  gdalLocationInfoPath: string,
): Promise<number[][]> {
  if (candidates.length === 0) return [];
  if (candidates.length > MAXIMUM_ZERO_VOID_CANDIDATES) {
    throw new Error("DEM contains too many ambiguous zero-elevation regions");
  }
  await Promise.all([
    boundedRegularFile(rasterPath, 32 * 1_048_576, "positive-terrain raster"),
    boundedRegularFile(gdalLocationInfoPath, 128 * 1_048_576, "gdallocationinfo"),
  ]);
  const child = spawn(gdalLocationInfoPath, ["-wgs84", "-valonly", rasterPath], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  const samplePoints = candidates.flatMap(guardedTerrainSamplePoints);
  const maximumOutputBytes = samplePoints.length * 64 + 1_024;
  let stdout = "";
  let stderr = "";
  let outputOverflow = false;
  let inputError: Error | undefined;
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdout += chunk;
    if (Buffer.byteLength(stdout) > maximumOutputBytes) {
      outputOverflow = true;
      child.kill("SIGKILL");
    }
  });
  child.stderr.on("data", (chunk: string) => {
    if (Buffer.byteLength(stderr) <= 65_536) stderr += chunk;
    if (Buffer.byteLength(stderr) > 65_536) {
      outputOverflow = true;
      child.kill("SIGKILL");
    }
  });
  child.stdin.on("error", (error: Error) => { inputError = error; });
  const completion = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolveCompletion, rejectCompletion) => {
      child.once("error", rejectCompletion);
      child.once("close", (code, signal) => resolveCompletion({ code, signal }));
    },
  );
  child.stdin.end(samplePoints.map(([longitude, latitude]) =>
    `${longitude} ${latitude}\n`).join(""));
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, 120_000);
  const { code, signal } = await completion.finally(() => clearTimeout(timeout));
  if (timedOut) throw new Error("gdallocationinfo timed out while checking zero-elevation regions");
  if (inputError) throw new Error(`could not write gdallocationinfo input: ${inputError.message}`);
  if (outputOverflow) throw new Error("gdallocationinfo exceeded its bounded output");
  if (code !== 0) {
    throw new Error(`gdallocationinfo failed (${code ?? signal ?? "unknown"}): ${stderr.trim()}`);
  }
  const lines = stdout.trim().length === 0 ? [] : stdout.trim().split(/\r?\n/u);
  if (lines.length !== samplePoints.length) {
    throw new Error("gdallocationinfo did not return one value per zero-elevation region");
  }
  const values = lines.map((line) => {
    const value = Number(line.trim());
    if (!Number.isFinite(value)) throw new Error("gdallocationinfo returned a non-finite value");
    return value;
  });
  return candidates.map((_candidate, index) => values.slice(index * 9, index * 9 + 9));
}

async function validateTile(input: {
  archive: Awaited<ReturnType<typeof openLocalPmtiles>>["archive"];
  coordinate: TileCoordinate;
  land: PreparedLandArea;
  minimumElevation: number;
  maximumElevation: number;
}): Promise<ZeroVoidCandidate[]> {
  const tile = await input.archive.getZxy(input.coordinate.z, input.coordinate.x, input.coordinate.y);
  if (!tile) throw new Error(`DEM tile ${input.coordinate.z}/${input.coordinate.x}/${input.coordinate.y} is missing`);
  const decoded = await decodeCanonicalImage(Buffer.from(tile.data), 256 * 256);
  if (decoded.mimeType !== "image/png" || decoded.width !== 256 || decoded.height !== 256) {
    throw new Error(`DEM tile ${input.coordinate.z}/${input.coordinate.x}/${input.coordinate.y} is not a 256 px PNG`);
  }
  const tileBounds = {
    west: tilePixelLongitude(input.coordinate, 0),
    south: tilePixelLatitude(input.coordinate, 256),
    east: tilePixelLongitude(input.coordinate, 256),
    north: tilePixelLatitude(input.coordinate, 0),
  };
  const candidatePolygons = boundsIntersect(input.land.bounds, tileBounds)
    ? input.land.polygons.filter(({ outer }) => boundsIntersect(outer.bounds, tileBounds))
    : [];
  const nearZero = candidatePolygons.length > 0 ? new Uint8Array(256 * 256) : undefined;
  for (let pixel = 0; pixel < 256 * 256; pixel += 1) {
    const elevation = decodeElevation(decoded.pixels, pixel * 4);
    if (elevation < input.minimumElevation || elevation > input.maximumElevation ||
        Math.abs(elevation + 9_999) < 1) {
      throw new Error(`DEM tile ${input.coordinate.z}/${input.coordinate.x}/${input.coordinate.y} contains invalid elevation ${elevation}`);
    }
    if (nearZero && Math.abs(elevation) <= 1 / 256) nearZero[pixel] = 1;
  }
  // A single encoded zero is a valid crossing of the vertical datum. A 3x3
  // zero plateau safely inside physical land is instead characteristic of a
  // NoData pit, such as the former sentinel-derived extrusion defect.
  const candidates: ZeroVoidCandidate[] = [];
  if (nearZero) {
    const visited = new Uint8Array(nearZero.length);
    const queue = new Int32Array(nearZero.length);
    for (let pixel = 0; pixel < nearZero.length; pixel += 1) {
      if (nearZero[pixel] !== 1 || visited[pixel] === 1) continue;
      let head = 0;
      let tail = 1;
      queue[0] = pixel;
      visited[pixel] = 1;
      let candidate: ZeroVoidCandidate | undefined;
      while (head < tail) {
        const current = queue[head++]!;
        const x = current % 256;
        const y = Math.floor(current / 256);
        if (!candidate && hasNearZeroNeighbourhood(nearZero, 256, x, y) &&
            landContainsGuardedTilePixel(
              input.land, candidatePolygons, input.coordinate, x, y,
            )) {
          candidate = {
            coordinate: input.coordinate,
            longitude: tilePixelLongitude(input.coordinate, x + 0.5),
            latitude: tilePixelLatitude(input.coordinate, y + 0.5),
          };
        }
        const neighbours = [current - 256, current + 256, current - 1, current + 1];
        for (const neighbour of neighbours) {
          const neighbourX = neighbour % 256;
          if (neighbour < 0 || neighbour >= nearZero.length || visited[neighbour] === 1 ||
              nearZero[neighbour] !== 1 ||
              ((neighbour === current - 1 || neighbour === current + 1) &&
                Math.abs(neighbourX - x) !== 1)) continue;
          visited[neighbour] = 1;
          queue[tail++] = neighbour;
        }
      }
      if (candidate) candidates.push(candidate);
    }
  }
  return candidates;
}

export async function validateDemPmtiles(input: {
  archivePath: string;
  minimumZoom: number;
  maximumZoom: number;
  minimumElevation: number;
  maximumElevation: number;
  landAreaPath: string;
  positiveTerrainPath: string;
  positiveTerrainThreshold: number;
  gdalLocationInfoPath: string;
  concurrency?: number;
}): Promise<{ tiles: number; minimumZoom: number; maximumZoom: number }> {
  if (!Number.isFinite(input.minimumElevation) || !Number.isFinite(input.maximumElevation) ||
      input.minimumElevation > input.maximumElevation ||
      !Number.isFinite(input.positiveTerrainThreshold) || input.positiveTerrainThreshold <= 0) {
    throw new Error("DEM validation elevation bounds are invalid");
  }
  const [opened, landArea] = await Promise.all([
    openLocalPmtiles(input.archivePath),
    readLandArea(input.landAreaPath),
  ]);
  const land = prepareLandArea(landArea);
  try {
    if (opened.header.tileType !== TileType.Png || opened.header.minZoom !== input.minimumZoom ||
        opened.header.maxZoom !== input.maximumZoom) {
      throw new Error("DEM PMTiles header does not match its declared PNG zoom range");
    }
    const tiles = await enumerateArchiveTiles(opened);
    validateCompleteRectangularPyramid(tiles, {
      west: opened.header.minLon,
      south: opened.header.minLat,
      east: opened.header.maxLon,
      north: opened.header.maxLat,
      minimumZoom: input.minimumZoom,
      maximumZoom: input.maximumZoom,
    });
    let cursor = 0;
    const zeroVoidCandidates: ZeroVoidCandidate[] = [];
    const worker = async () => {
      while (cursor < tiles.length) {
        const coordinate = tiles[cursor++]!;
        const candidates = await validateTile({
          archive: opened.archive,
          coordinate,
          land,
          minimumElevation: input.minimumElevation,
          maximumElevation: input.maximumElevation,
        });
        zeroVoidCandidates.push(...candidates);
        if (zeroVoidCandidates.length > MAXIMUM_ZERO_VOID_CANDIDATES) {
          throw new Error("DEM contains too many ambiguous zero-elevation regions");
        }
      }
    };
    const concurrency = Math.min(8, Math.max(1, input.concurrency ?? 4));
    await Promise.all(Array.from({ length: concurrency }, worker));
    zeroVoidCandidates.sort((left, right) =>
      left.coordinate.z - right.coordinate.z || left.coordinate.x - right.coordinate.x ||
      left.coordinate.y - right.coordinate.y || left.latitude - right.latitude ||
      left.longitude - right.longitude);
    const positiveTerrain = await samplePositiveTerrain(
      zeroVoidCandidates, input.positiveTerrainPath, input.gdalLocationInfoPath,
    );
    for (const [index, elevations] of positiveTerrain.entries()) {
      if (positiveTerrainSupportsLand(elevations, input.positiveTerrainThreshold)) {
        const candidate = zeroVoidCandidates[index]!;
        throw new Error(
          `DEM tile ${candidate.coordinate.z}/${candidate.coordinate.x}/${candidate.coordinate.y} ` +
          `contains a physical-land zero-elevation void at ` +
          `${candidate.latitude},${candidate.longitude}`,
        );
      }
    }
    return { tiles: tiles.length, minimumZoom: opened.header.minZoom, maximumZoom: opened.header.maxZoom };
  } finally { await opened.close(); }
}

async function main(): Promise<void> {
  const values = parseArguments(process.argv.slice(2));
  const result = await validateDemPmtiles({
    archivePath: values["--archive"]!,
    minimumZoom: Number(values["--minimum-zoom"]),
    maximumZoom: Number(values["--maximum-zoom"]),
    minimumElevation: Number(values["--minimum-elevation"]),
    maximumElevation: Number(values["--maximum-elevation"]),
    landAreaPath: values["--land-aoi"]!,
    positiveTerrainPath: values["--positive-terrain"]!,
    positiveTerrainThreshold: Number(values["--positive-terrain-threshold"]),
    gdalLocationInfoPath: values["--gdal-location-info"]!,
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
