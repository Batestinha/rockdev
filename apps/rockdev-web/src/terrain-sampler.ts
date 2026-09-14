import type { RockdevMapCatalog } from "@topomare/rockdev-contracts";
import { openPersistentPmtiles } from "./offline-pmtiles.js";
import { analyticalTerrainSourceForPoints, mapTerrainSourceForPoints, type TerrainDemSource } from "./terrain-selection.js";

export type TerrainSampleStatus = "COMPLETE" | "PARTIAL" | "UNAVAILABLE";
export interface TerrainPointSample {
  status: TerrainSampleStatus;
  coordinate: [number, number];
  elevationMetres?: number;
  sourceId?: string;
  nativeResolutionMetres?: number;
  verticalDatum?:string;
  surfaceModel?:boolean;
  sourceTitle?:string;
}
export interface TerrainProfileSample {
  status: TerrainSampleStatus;
  sourceId?: string;
  nativeResolutionMetres?: number;
  verticalDatum?:string;
  surfaceModel?:boolean;
  sourceTitle?:string;
  samples: Array<{ distanceMetres: number; elevationMetres?: number }>;
}

interface DecodedTile { width: number; height: number; pixels: Uint8ClampedArray }

function longitudePixel(longitude: number, zoom: number, tileSize: number): number {
  return (longitude + 180) / 360 * 2 ** zoom * tileSize;
}

function latitudePixel(latitude: number, zoom: number, tileSize: number): number {
  const sine = Math.sin(Math.max(-85.05112878, Math.min(85.05112878, latitude)) * Math.PI / 180);
  return (0.5 - Math.log((1 + sine) / (1 - sine)) / (4 * Math.PI)) * 2 ** zoom * tileSize;
}

function decodeTerrarium(pixels: Uint8ClampedArray, offset: number): number {
  return pixels[offset]! * 256 + pixels[offset + 1]! + pixels[offset + 2]! / 256 - 32_768;
}

function haversineMetres(from: [number, number], to: [number, number]): number {
  const radians = (value: number) => value * Math.PI / 180;
  const latitudeDelta = radians(to[1] - from[1]);
  const longitudeDelta = radians(to[0] - from[0]);
  const fromLatitude = radians(from[1]);
  const toLatitude = radians(to[1]);
  const a = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(fromLatitude) * Math.cos(toLatitude) * Math.sin(longitudeDelta / 2) ** 2;
  return 6_371_008.8 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export class AnalyticalTerrainSampler {
  readonly #cache = new Map<string, Promise<DecodedTile | undefined>>();

  constructor(private readonly catalog: RockdevMapCatalog,private readonly purpose:"ANALYSIS"|"MAP_MEASUREMENT"="ANALYSIS") {}
  private source(points:readonly [number,number][]) {
    return this.purpose==="ANALYSIS"?analyticalTerrainSourceForPoints(this.catalog,points):mapTerrainSourceForPoints(this.catalog,points);
  }
  private metadata(source:TerrainDemSource) {
    return {sourceTitle:source.title,surfaceModel:"terrainModel" in source&&source.terrainModel==="DSM",
      ...("verticalDatum" in source&&source.verticalDatum?{verticalDatum:source.verticalDatum}:{})};
  }

  async point(coordinate: [number, number]): Promise<TerrainPointSample> {
    const source = this.source([coordinate]);
    if (!source) return { status: "UNAVAILABLE", coordinate };
    const sampled = await this.#bilinear(source, coordinate);
    return {
      status: sampled.status,
      coordinate,
      ...(sampled.elevationMetres === undefined ? {} : { elevationMetres: sampled.elevationMetres }),
      sourceId: source.sourceId,
      nativeResolutionMetres: source.nativeResolutionMetres,
      ...this.metadata(source),
    };
  }

  async profile(from: [number, number], to: [number, number]): Promise<TerrainProfileSample> {
    const coordinates = Array.from({ length: 64 }, (_, index): [number, number] => {
      const progress = index / 63;
      return [from[0] + (to[0] - from[0]) * progress, from[1] + (to[1] - from[1]) * progress];
    });
    const source = this.source(coordinates);
    if (!source) {
      return { status: "UNAVAILABLE", samples: coordinates.map((coordinate) => ({
        distanceMetres: haversineMetres(from, coordinate),
      })) };
    }
    const values = await Promise.all(coordinates.map((coordinate) => this.#bilinear(source, coordinate)));
    const complete = values.filter((sample) => sample.status === "COMPLETE").length;
    return {
      status: complete === values.length ? "COMPLETE" : complete === 0 ? "UNAVAILABLE" : "PARTIAL",
      sourceId: source.sourceId,
      nativeResolutionMetres: source.nativeResolutionMetres,
      ...this.metadata(source),
      samples: coordinates.map((coordinate, index) => ({
        distanceMetres: haversineMetres(from, coordinate),
        ...(values[index]!.elevationMetres === undefined ? {} : {
          elevationMetres: values[index]!.elevationMetres,
        }),
      })),
    };
  }

  async #bilinear(source: TerrainDemSource, coordinate: [number, number]): Promise<{
    status: TerrainSampleStatus; elevationMetres?: number;
  }> {
    const zoom = source.maximumZoom;
    const tileSize = source.tileSize;
    const pixelX = longitudePixel(coordinate[0], zoom, tileSize) - 0.5;
    const pixelY = latitudePixel(coordinate[1], zoom, tileSize) - 0.5;
    const x0 = Math.floor(pixelX); const y0 = Math.floor(pixelY);
    const fractionX = pixelX - x0; const fractionY = pixelY - y0;
    const samples = await Promise.all([
      this.#pixel(source, zoom, x0, y0), this.#pixel(source, zoom, x0 + 1, y0),
      this.#pixel(source, zoom, x0, y0 + 1), this.#pixel(source, zoom, x0 + 1, y0 + 1),
    ]);
    const present = samples.filter((sample): sample is number => sample !== undefined);
    if (present.length !== 4) return { status: present.length === 0 ? "UNAVAILABLE" : "PARTIAL" };
    const top = samples[0]! * (1 - fractionX) + samples[1]! * fractionX;
    const bottom = samples[2]! * (1 - fractionX) + samples[3]! * fractionX;
    return { status: "COMPLETE", elevationMetres: top * (1 - fractionY) + bottom * fractionY };
  }

  async #pixel(source: TerrainDemSource, zoom: number, globalX: number, globalY: number) {
    const tileSize = source.tileSize;
    const count = 2 ** zoom;
    const tileX = ((Math.floor(globalX / tileSize) % count) + count) % count;
    const tileY = Math.floor(globalY / tileSize);
    if (tileY < 0 || tileY >= count) return undefined;
    const localX = ((globalX % tileSize) + tileSize) % tileSize;
    const localY = ((globalY % tileSize) + tileSize) % tileSize;
    const tile = await this.#tile(source, zoom, tileX, tileY);
    if (!tile || localX >= tile.width || localY >= tile.height) return undefined;
    const offset = (localY * tile.width + localX) * 4;
    if (tile.pixels[offset + 3] === 0) return undefined;
    return decodeTerrarium(tile.pixels, offset);
  }

  async #tile(source: TerrainDemSource, zoom: number, x: number, y: number) {
    const key = `${source.sourceVersion}:${zoom}:${x}:${y}`;
    let pending = this.#cache.get(key);
    if (!pending) {
      pending = this.#decode(source, zoom, x, y);
      this.#cache.set(key, pending);
      while (this.#cache.size > 32) this.#cache.delete(this.#cache.keys().next().value!);
    } else {
      this.#cache.delete(key); this.#cache.set(key, pending);
    }
    return pending;
  }

  async #decode(source: TerrainDemSource, zoom: number, x: number, y: number): Promise<DecodedTile | undefined> {
    try {
      const tile = await openPersistentPmtiles(source.archiveUrl, source.sourceVersion).getZxy(zoom, x, y);
      if (!tile || tile.data.byteLength < 8 || tile.data.byteLength > 8 * 1_048_576) return undefined;
      const bitmap = await createImageBitmap(new Blob([tile.data], { type: "image/png" }));
      try {
        const canvas = document.createElement("canvas");
        canvas.width = bitmap.width; canvas.height = bitmap.height;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) return undefined;
        context.drawImage(bitmap, 0, 0);
        const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
        return { width: bitmap.width, height: bitmap.height,
          pixels: new Uint8ClampedArray(pixels) };
      } finally { bitmap.close(); }
    } catch { return undefined; }
  }
}
