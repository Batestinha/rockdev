import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { z } from "zod";
import type { DatabasePool } from "../services/api/src/database.js";
import { candidatePipelineSettings, importCandidateSnapshot, publishCandidateImport, updateCandidatePipeline } from "../services/api/src/rockdev/candidate-import-service.js";
import { ESPELEO_PT_KML_URL, ESPELEO_PT_MAX_BYTES, parseEspeleoPtKml } from "../services/api/src/rockdev/espeleopt-import.js";
import { osmCandidateRecordStream } from "../services/api/src/rockdev/osm-candidate-import.js";
import { readTextLines } from "./lib/read-text-lines.js";
import { useActiveGeographyProfile } from "../services/api/src/rockdev/geography-profile.js";

const usage = `Usage:
  import-candidate-pipeline status
  import-candidate-pipeline enable|disable ESPELEO_PT|OSM_FEATURES --actor <uuid>
  import-candidate-pipeline espeleopt [--file caves.kml] [--actor <uuid>]
  import-candidate-pipeline osm --features candidates.geojsonl --receipt receipt.json [--actor <uuid>]`;
const OsmReceipt = z.object({ contract: z.literal("topomare.rockdev.osm-candidate-extraction.v1"), sourceUrl: z.string().url(),
  snapshotAt: z.string().datetime(), featureSha256: z.string().regex(/^[a-f0-9]{64}$/u) }).passthrough();

async function readBounded(url: string, limit: number) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000), headers: { "user-agent": "Topomare-Rockdev candidate import" } });
  if (!response.ok || !response.body) throw new Error(`Source returned HTTP ${response.status}`);
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength; if (size > limit) throw new Error("Source exceeds its import bound");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const option = (flag: string) => { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : undefined; };
  const actor = option("--actor") ?? null;
  const connectionString = process.env.ROCKDEV_CANDIDATE_IMPORT_DATABASE_URL;
  if (!command) throw new Error(usage);
  if (!connectionString) throw new Error("Set ROCKDEV_CANDIDATE_IMPORT_DATABASE_URL for the owned Rockdev database");
  const pool = new pg.Pool({ connectionString, max: 1, statement_timeout: 900_000 }) as unknown as DatabasePool;
  try {
    await useActiveGeographyProfile(pool);
    if (command === "status") return console.info(JSON.stringify(await candidatePipelineSettings(pool), null, 2));
    if (command === "enable" || command === "disable") {
      const key = z.enum(["ESPELEO_PT", "OSM_FEATURES"]).parse(args[0]);
      if (!actor) throw new Error("Pipeline changes are audited; pass --actor <uuid>");
      const current = (await candidatePipelineSettings(pool)).pipelines.find(pipeline => pipeline.key === key)!;
      return console.info(JSON.stringify(await updateCandidatePipeline(pool, actor, { key, expectedRevision: current.revision, enabled: command === "enable" }), null, 2));
    }
    if (command === "espeleopt") {
      const file = option("--file");
      const bytes = file ? await readFile(resolve(file)) : await readBounded(ESPELEO_PT_KML_URL, ESPELEO_PT_MAX_BYTES);
      if (bytes.byteLength > ESPELEO_PT_MAX_BYTES) throw new Error("espeleoPT export exceeds its import bound");
      const { records, skipped } = parseEspeleoPtKml(bytes.toString("utf8"));
      const result = await publishCandidateImport(pool, { contract: "topomare.rockdev.candidate-import.v1", pipeline: "ESPELEO_PT",
        sourceSha256: createHash("sha256").update(bytes).digest("hex"), sourceUrl: ESPELEO_PT_KML_URL, fetchedAt: new Date().toISOString(), records }, actor);
      return console.info(JSON.stringify({ ...result, skipped, geometrySkipped: result.skipped, geometrySkippedRecords: result.skippedRecords }));
    }
    if (command === "osm") {
      const featuresPath = option("--features"), receiptPath = option("--receipt");
      if (!featuresPath || !receiptPath) throw new Error(usage);
      const receipt = OsmReceipt.parse(JSON.parse(await readFile(resolve(receiptPath), "utf8")));
      // Two streaming passes keep memory flat: verify and count, then stage. The file is not held in memory.
      // Pull each line. Readline's async iterator buffers 1024 lines, and the failed pass
      // committed 32,270 of 33,294 records before that short read.
      const lines = () => readTextLines(resolve(featuresPath));
      const digest = createHash("sha256"), counted = osmCandidateRecordStream((async function* () {
        for await (const line of lines()) { digest.update(`${line}\n`); yield line; }
      })());
      let recordCount = 0;
      for await (const _ of counted.records) recordCount++;
      if (digest.digest("hex") !== receipt.featureSha256) throw new Error("OSM candidate features do not match their extraction receipt");
      const { records, skipped } = osmCandidateRecordStream(lines());
      const result = await importCandidateSnapshot(pool, { contract: "topomare.rockdev.candidate-import.v1", pipeline: "OSM_FEATURES",
        sourceSha256: receipt.featureSha256, sourceUrl: receipt.sourceUrl, fetchedAt: receipt.snapshotAt, recordCount }, records, actor,
        { onProgress: (done, total) => { if (done % 2000 === 0 || done === total) console.error(`staged ${done}/${total}`); } });
      return console.info(JSON.stringify({ ...result, skipped, geometrySkipped: result.skipped, geometrySkippedRecords: result.skippedRecords }));
    }
    throw new Error(usage);
  } finally { await (pool as unknown as pg.Pool).end(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  void main().catch(error => { console.error(error instanceof Error ? error.message : "Candidate import failed"); process.exitCode = 1; });
