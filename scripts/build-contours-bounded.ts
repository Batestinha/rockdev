import { execFile, spawn } from "node:child_process";
import { constants } from "node:fs";
import { open, rename } from "node:fs/promises";
import { promisify } from "node:util";
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const MAXIMUM_GDAL_INFO_BYTES = 8 * 1_048_576;

interface ContourWindow {
  yOffset: number;
  rowCount: number;
}

export function contourWindows(
  rasterHeight: number,
  chunkRows: number,
): ContourWindow[] {
  if (!Number.isSafeInteger(rasterHeight) || rasterHeight < 2 || rasterHeight > 1_000_000) {
    throw new Error("contour raster height is invalid");
  }
  if (!Number.isSafeInteger(chunkRows) || chunkRows < 256 || chunkRows > 4_096) {
    throw new Error("contour chunk height is invalid");
  }
  const windows: ContourWindow[] = [];
  // Adjacent windows share exactly one raster row. The earlier window emits
  // cells through yOffset + chunkRows - 1; the next starts with the shared row
  // and emits the following cells. This covers every raster cell once without
  // duplicating or omitting contour segments at a seam.
  for (let yOffset = 0; yOffset < rasterHeight - 1; yOffset += chunkRows) {
    windows.push({
      yOffset,
      rowCount: Math.min(chunkRows + 1, rasterHeight - yOffset),
    });
  }
  return windows;
}

function normalizedAbsolutePath(path: string, label: string): string {
  if (!isAbsolute(path) || resolve(path) !== path || path === "/") {
    throw new Error(`${label} must be an absolute, normalized, scoped path`);
  }
  return path;
}

async function regularFile(path: string): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!(await handle.stat()).isFile()) throw new Error(`${path} is not a regular file`);
  } finally {
    await handle.close();
  }
}

async function run(command: string, arguments_: string[]): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(command, arguments_, { shell: false, stdio: "inherit" });
    child.once("error", reject);
    child.once("exit", (status, signal) => {
      if (status === 0) resolvePromise();
      else reject(new Error(`${basename(command)} failed (${status ?? signal ?? "unknown"})`));
    });
  });
}

async function rasterSize(gdalInfo: string, source: string): Promise<[number, number]> {
  const result = await execFileAsync(gdalInfo, ["-json", source], {
    encoding: "utf8",
    maxBuffer: MAXIMUM_GDAL_INFO_BYTES,
  });
  const document = JSON.parse(result.stdout) as { size?: unknown };
  if (!Array.isArray(document.size) || document.size.length !== 2 ||
      !document.size.every((value) => Number.isSafeInteger(value) && value >= 2 && value <= 1_000_000)) {
    throw new Error("gdalinfo returned an invalid contour raster size");
  }
  return document.size as [number, number];
}

async function appendFile(
  destination: Awaited<ReturnType<typeof open>>,
  sourcePath: string,
): Promise<number> {
  const source = await open(sourcePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await source.stat();
    if (!metadata.isFile() || metadata.size > 16 * 1_073_741_824) {
      throw new Error(`${sourcePath} is not one bounded contour chunk`);
    }
    for await (const value of source.createReadStream({ autoClose: false })) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
      let offset = 0;
      while (offset < chunk.length) {
        const { bytesWritten } = await destination.write(
          chunk,
          offset,
          chunk.length - offset,
          null,
        );
        if (bytesWritten < 1) throw new Error("contour output write made no progress");
        offset += bytesWritten;
      }
    }
    return metadata.size;
  } finally {
    await source.close();
  }
}

interface Options {
  source: string;
  output: string;
  gdalInfo: string;
  gdalTranslate: string;
  gdalContour: string;
  interval: number;
  noData: number;
  chunkRows: number;
}

function options(values: string[]): Options {
  const keys = [
    "--source", "--output", "--gdal-info", "--gdal-translate",
    "--gdal-contour", "--interval", "--nodata", "--chunk-rows",
  ];
  if (values.length !== 17 || values[16] !== "--apply" ||
      keys.some((key, index) => values[index * 2] !== key)) {
    throw new Error(
      "usage: build-contours-bounded.ts --source /absolute/input.vrt " +
      "--output /absolute/output.geojsonseq --gdal-info /absolute/gdalinfo " +
      "--gdal-translate /absolute/gdal_translate --gdal-contour /absolute/gdal_contour " +
      "--interval 2 --nodata NUMBER --chunk-rows 2048 --apply",
    );
  }
  const interval = Number(values[11]);
  const noData = Number(values[13]);
  const chunkRows = Number(values[15]);
  if (interval !== 2 || !Number.isFinite(noData) || chunkRows !== 2_048) {
    throw new Error("bounded contour parameters do not match the reviewed build contract");
  }
  return {
    source: normalizedAbsolutePath(values[1]!, "contour source"),
    output: normalizedAbsolutePath(values[3]!, "contour output"),
    gdalInfo: normalizedAbsolutePath(values[5]!, "gdalinfo"),
    gdalTranslate: normalizedAbsolutePath(values[7]!, "gdal_translate"),
    gdalContour: normalizedAbsolutePath(values[9]!, "gdal_contour"),
    interval,
    noData,
    chunkRows,
  };
}

export async function buildContoursBounded(input: Options): Promise<void> {
  await Promise.all([
    regularFile(input.source),
    regularFile(input.gdalInfo),
    regularFile(input.gdalTranslate),
    regularFile(input.gdalContour),
  ]);
  const outputParent = await open(
    dirname(input.output),
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    if (!(await outputParent.stat()).isDirectory()) {
      throw new Error("contour output parent is not a regular directory");
    }
  } finally {
    await outputParent.close();
  }

  const [width, height] = await rasterSize(input.gdalInfo, input.source);
  const windows = contourWindows(height, input.chunkRows);
  const partialOutput = `${input.output}.partial`;
  const output = await open(
    partialOutput,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  let outputClosed = false;
  let outputBytes = 0;
  try {
    for (const [index, window] of windows.entries()) {
      const suffix = String(index).padStart(4, "0");
      const windowVrt = `${input.output}.chunk-${suffix}.vrt`;
      const windowContours = `${input.output}.chunk-${suffix}.geojsonseq`;
      await run(input.gdalTranslate, [
        "-of", "VRT", "-srcwin", "0", String(window.yOffset), String(width),
        String(window.rowCount), input.source, windowVrt,
      ]);
      await run(input.gdalContour, [
        "-i", String(input.interval), "-a", "elevation", "-f", "GeoJSONSeq",
        "-snodata", String(input.noData), windowVrt, windowContours,
      ]);
      outputBytes += await appendFile(output, windowContours);
      process.stdout.write(
        `bounded contour window ${index + 1}/${windows.length} rows ` +
        `${window.yOffset}-${window.yOffset + window.rowCount - 1}\n`,
      );
    }
    if (outputBytes < 1) throw new Error("bounded contour build produced no features");
    await output.sync();
    await output.close();
    outputClosed = true;
    await rename(partialOutput, input.output);
    const parent = await open(
      dirname(input.output),
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try { await parent.sync(); }
    finally { await parent.close(); }
  } finally {
    if (!outputClosed) await output.close().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  await buildContoursBounded(options(process.argv.slice(2)));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
