import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import {
  RockdevMapCatalogV3Schema,
  RockdevMapCatalogV4Schema,
  type RockdevMapCatalogV4,
  type RockdevMapCatalogV3,
} from "@topomare/rockdev-contracts";

// The current catalog deliberately repeats exact reviewed AOI geometry at each source
// boundary. Keep this aligned with the bounded geospatial deployment manifest
// reader so the API can consume the catalog that the publisher has already
// validated without making catalog reads unbounded.
export const MAXIMUM_MAP_CATALOG_BYTES = 8 * 1024 * 1024;

export class RockdevMapCatalogService {
  constructor(readonly catalog: RockdevMapCatalogV3 | RockdevMapCatalogV4) {}

  read(): RockdevMapCatalogV3 | RockdevMapCatalogV4 {
    return this.catalog;
  }
}

export async function loadRockdevMapCatalog(path: string): Promise<RockdevMapCatalogV3 | RockdevMapCatalogV4> {
  if (!isAbsolute(path) || resolve(path) !== path) {
    throw new Error("RockDev map catalog path must be absolute and normalized");
  }
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 2 || stat.size > MAXIMUM_MAP_CATALOG_BYTES) {
      throw new Error("invalid map catalog file metadata");
    }
    const bytes = await handle.readFile();
    const document = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parsed: unknown = JSON.parse(document);
    return RockdevMapCatalogV4Schema.or(RockdevMapCatalogV3Schema).parse(parsed);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown catalog error";
    throw new Error(`RockDev map catalog could not be loaded: ${detail}`);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
