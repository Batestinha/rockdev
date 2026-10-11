import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import {
  RockdevNationalMapCatalogSchema,
  type RockdevNationalMapCatalog,
} from "@topomare/rockdev-contracts";

// The current catalog deliberately repeats exact reviewed AOI geometry at each source
// boundary. Keep this aligned with the bounded geospatial deployment manifest
// reader so the API can consume the catalog that the publisher has already
// validated without making catalog reads unbounded.
export const MAXIMUM_MAP_CATALOG_BYTES = 8 * 1024 * 1024;

export class RockdevMapCatalogService {
  constructor(readonly catalog: RockdevNationalMapCatalog) {}

  read(): RockdevNationalMapCatalog {
    return this.catalog;
  }
}

export async function loadRockdevMapCatalog(path: string): Promise<RockdevNationalMapCatalog> {
  if (!isAbsolute(path) || resolve(path) !== path) {
    throw new Error("RockDev map data path must be absolute and normalized");
  }
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 2 || stat.size > MAXIMUM_MAP_CATALOG_BYTES) {
      throw new Error("invalid map data file metadata");
    }
    const bytes = await handle.readFile();
    const document = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parsed: unknown = JSON.parse(document);
    return RockdevNationalMapCatalogSchema.parse(parsed);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown map data error";
    throw new Error(`RockDev map data could not be loaded: ${detail}`);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
