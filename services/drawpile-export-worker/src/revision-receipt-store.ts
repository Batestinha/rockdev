import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { canonicalJson, DrawingRevisionResultSchema, type DrawingRevisionRequest, type DrawingRevisionResult } from "@topomare/rockdev-contracts";
import type { DrawingRevisionReceiptStore } from "./revision-producer.js";

export class SqliteDrawingRevisionReceiptStore implements DrawingRevisionReceiptStore {
  readonly #database: DatabaseSync;

  constructor(path: string) {
    this.#database = new DatabaseSync(path, { allowExtension: false });
    this.#database.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA trusted_schema=OFF;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS drawing_revision_receipts(
        idempotency_key TEXT PRIMARY KEY,
        request_sha256 TEXT NOT NULL CHECK(length(request_sha256)=64),
        result_json TEXT NOT NULL,
        result_sha256 TEXT NOT NULL CHECK(length(result_sha256)=64),
        released INTEGER NOT NULL DEFAULT 0 CHECK(released IN (0,1)),
        created_at TEXT NOT NULL,
        released_at TEXT
      ) STRICT, WITHOUT ROWID;
    `);
  }

  async load(input: DrawingRevisionRequest): Promise<{
    result: DrawingRevisionResult;
    released: boolean;
  } | undefined> {
    const row = this.#database.prepare(`SELECT request_sha256,result_json,result_sha256,released
      FROM drawing_revision_receipts WHERE idempotency_key=?`).get(input.idempotencyKey) as {
      request_sha256?: unknown;
      result_json?: unknown;
      result_sha256?: unknown;
      released?: unknown;
    } | undefined;
    if (!row) return undefined;
    const requestSha256 = digest(canonicalJson(input));
    if (row.request_sha256 !== requestSha256 || typeof row.result_json !== "string" ||
        row.result_sha256 !== digest(row.result_json) ||
        (row.released !== 0 && row.released !== 1)) {
      throw new Error("drawing revision receipt integrity check failed");
    }
    const result = DrawingRevisionResultSchema.parse(JSON.parse(row.result_json));
    if (canonicalJson(result) !== row.result_json) throw new Error("drawing revision receipt is noncanonical");
    return { result, released: row.released === 1 };
  }

  async save(input: DrawingRevisionRequest, resultValue: DrawingRevisionResult): Promise<void> {
    const result = DrawingRevisionResultSchema.parse(resultValue);
    const requestSha256 = digest(canonicalJson(input));
    const resultJson = canonicalJson(result);
    this.#database.exec("BEGIN IMMEDIATE");
    try {
      const existing = await this.load(input);
      if (existing) {
        if (canonicalJson(existing.result) !== resultJson) throw new Error("drawing revision result conflict");
      } else {
        this.#database.prepare(`INSERT INTO drawing_revision_receipts(
          idempotency_key,request_sha256,result_json,result_sha256,created_at)
          VALUES(?,?,?,?,?)`).run(
          input.idempotencyKey,
          requestSha256,
          resultJson,
          digest(resultJson),
          new Date().toISOString(),
        );
      }
      this.#database.exec("COMMIT");
    } catch (error) {
      this.#database.exec("ROLLBACK");
      throw error;
    }
  }

  async markReleased(input: DrawingRevisionRequest): Promise<void> {
    const changed = this.#database.prepare(`UPDATE drawing_revision_receipts SET
      released=1,released_at=coalesce(released_at,?) WHERE idempotency_key=?`).run(
      new Date().toISOString(),
      input.idempotencyKey,
    );
    if (changed.changes !== 1) throw new Error("drawing revision receipt is missing");
  }

  close(): void {
    this.#database.close();
  }
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
