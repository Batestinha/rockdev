import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import {
  RockdevMapCatalogV1Schema,
  type RockdevMapCatalogV1,
} from "@topomare/rockdev-contracts";

const MAXIMUM_CATALOG_BYTES = 1_048_576;

export class RockdevMapCatalogService {
  constructor(readonly catalog: RockdevMapCatalogV1) {}

  read(): RockdevMapCatalogV1 {
    return this.catalog;
  }
}

export async function loadRockdevMapCatalog(path: string): Promise<RockdevMapCatalogV1> {
  if (!isAbsolute(path) || resolve(path) !== path) {
    throw new Error("RockDev map catalog path must be absolute and normalized");
  }
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 2 || stat.size > MAXIMUM_CATALOG_BYTES) {
      throw new Error("invalid map catalog file metadata");
    }
    const bytes = await handle.readFile();
    const document = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return RockdevMapCatalogV1Schema.parse(JSON.parse(document));
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown catalog error";
    throw new Error(`RockDev map catalog could not be loaded: ${detail}`);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
