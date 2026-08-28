import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  IsoDateTimeSchema,
  NonEmptyIdentifierSchema,
  ROCKDEV_MAP_CATALOG_CONTRACT,
  RockdevMapCatalogV1Schema,
  RockdevMapSourceV1Schema,
  type RockdevMapCatalogV1,
  type RockdevMapSourceV1,
} from "@topomare/rockdev-contracts";

const MAXIMUM_INPUT_BYTES = 1_048_576;

async function readBoundedJson(path: string): Promise<unknown> {
  if (!isAbsolute(path) || resolve(path) !== path) {
    throw new Error("map catalog inputs must use absolute normalized paths");
  }
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 2 || metadata.size > MAXIMUM_INPUT_BYTES) {
      throw new Error("map catalog input is not one bounded regular file");
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await handle.readFile()));
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export function assembleMapCatalog(input: {
  base: RockdevMapCatalogV1;
  additions: RockdevMapSourceV1[];
  catalogVersion: string;
  generatedAt: string;
}): RockdevMapCatalogV1 {
  const catalogVersion = NonEmptyIdentifierSchema.parse(input.catalogVersion);
  const generatedAt = IsoDateTimeSchema.parse(input.generatedAt);
  const base = RockdevMapCatalogV1Schema.parse(input.base);
  const additions = input.additions.map((source) => RockdevMapSourceV1Schema.parse(source));
  const existingIds = new Set(base.sources.map((source) => source.sourceId));
  for (const source of additions) {
    if (existingIds.has(source.sourceId)) {
      throw new Error(`map source ${source.sourceId} already exists`);
    }
    existingIds.add(source.sourceId);
  }
  return RockdevMapCatalogV1Schema.parse({
    schemaVersion: 1,
    contract: ROCKDEV_MAP_CATALOG_CONTRACT,
    catalogVersion,
    generatedAt,
    sources: [...base.sources, ...additions],
  });
}

async function main(): Promise<void> {
  const arguments_ = process.argv.slice(2);
  if (
    arguments_.length !== 10 || arguments_[0] !== "--base" ||
    arguments_[2] !== "--source" || arguments_[4] !== "--catalog-version" ||
    arguments_[6] !== "--generated-at" || arguments_[8] !== "--output"
  ) {
    throw new Error(
      "usage: assemble-map-catalog.ts --base /abs/catalog.json --source /abs/source.json " +
      "--catalog-version version --generated-at ISO_TIME --output /abs/catalog.json",
    );
  }
  const [baseDocument, sourceDocument] = await Promise.all([
    readBoundedJson(arguments_[1]!),
    readBoundedJson(arguments_[3]!),
  ]);
  const additions = Array.isArray(sourceDocument)
    ? sourceDocument.map((source) => RockdevMapSourceV1Schema.parse(source))
    : [RockdevMapSourceV1Schema.parse(sourceDocument)];
  const catalog = assembleMapCatalog({
    base: RockdevMapCatalogV1Schema.parse(baseDocument),
    additions,
    catalogVersion: arguments_[5]!,
    generatedAt: arguments_[7]!,
  });
  const outputPath = arguments_[9]!;
  if (!isAbsolute(outputPath) || resolve(outputPath) !== outputPath) {
    throw new Error("map catalog output must use an absolute normalized path");
  }
  const output = await open(
    outputPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await output.writeFile(`${JSON.stringify(catalog)}\n`);
    await output.sync();
  } finally {
    await output.close();
  }
  process.stdout.write(`assembled map catalog ${catalog.catalogVersion}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
