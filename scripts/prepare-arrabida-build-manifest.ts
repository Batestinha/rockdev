import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DgtCddReceiptSchema,
  RockdevGeospatialBuildManifestSchema,
} from "./build-geospatial-artifacts.js";

interface BoundedJson {
  value: unknown;
  byteSize: number;
  sha256: string;
}

async function readBoundedJson(path: string, maximumBytes: number): Promise<BoundedJson> {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error("input path must be absolute");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 2 || metadata.size > maximumBytes) {
      throw new Error(`${path} is not one bounded regular JSON file`);
    }
    const bytes = await handle.readFile();
    return {
      value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      byteSize: metadata.size,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  } finally { await handle.close(); }
}

export async function prepareArrabidaBuildManifest(input: {
  templatePath: string;
  receiptPath: string;
  outputPath: string;
}): Promise<void> {
  if (!isAbsolute(input.outputPath) || resolve(input.outputPath) !== input.outputPath ||
      input.outputPath === "/") {
    throw new Error("output path must be absolute, normalized, and scoped");
  }
  const outputParent = await open(
    dirname(input.outputPath),
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    if (!(await outputParent.stat()).isDirectory()) throw new Error("output parent is not a directory");
  } finally { await outputParent.close(); }

  const [templateDocument, receiptDocument] = await Promise.all([
    readBoundedJson(input.templatePath, 1_048_576),
    readBoundedJson(input.receiptPath, 4 * 1_048_576),
  ]);
  const template = RockdevGeospatialBuildManifestSchema.parse(templateDocument.value);
  if (template.schemaVersion !== 2) throw new Error("Arrábida preparation requires build manifest v2");
  const receipt = DgtCddReceiptSchema.parse(receiptDocument.value);
  if (template.sourceEvidence.cddReceipt.byteSize !== receiptDocument.byteSize ||
      template.sourceEvidence.cddReceipt.sha256 !== receiptDocument.sha256) {
    throw new Error("CDD receipt does not match the reviewed template binding");
  }
  const cddRoot = "/input/dgt-cdd";
  const pathFor = (collection: string, fileName: string) =>
    join(cddRoot, "files", collection, fileName);
  const filePaths = (collection: "MDT-50cm" | "ORTOS-2025") => receipt.files
    .filter((file) => file.collection === collection)
    .map((file) => pathFor(file.collection, file.fileName))
    .sort();
  const prepared = RockdevGeospatialBuildManifestSchema.parse({
    ...template,
    imagery: { ...template.imagery, geoTiffFiles: filePaths("ORTOS-2025") },
    terrain: { ...template.terrain, lidarDtmGeoTiffFiles: filePaths("MDT-50cm") },
  });
  const output = await open(
    input.outputPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await output.writeFile(`${JSON.stringify(prepared)}\n`);
    await output.sync();
  } finally { await output.close(); }
}

async function main(): Promise<void> {
  const values = process.argv.slice(2);
  if (values.length !== 6 || values[0] !== "--template" || values[2] !== "--receipt" ||
      values[4] !== "--output") {
    throw new Error(
      "usage: prepare-arrabida-build-manifest.ts --template /absolute/template.json " +
      "--receipt /absolute/receipt.json --output /absolute/build.json",
    );
  }
  await prepareArrabidaBuildManifest({
    templatePath: values[1]!,
    receiptPath: values[3]!,
    outputPath: values[5]!,
  });
  process.stdout.write(`prepared immutable Arrábida build manifest at ${values[5]}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
