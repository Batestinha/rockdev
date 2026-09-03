import { createHash } from "node:crypto";
import { canonicalJson } from "@topomare/rockdev-contracts";
import { describe, expect, it, vi } from "vitest";
import {
  RockdevDgtAcquisitionError,
  RockdevDgtAcquisitionService,
} from "../src/rockdev/dgt-acquisition-service.js";

const validationId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01";
const actorId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02";
const checkedAt = "2026-09-03T10:00:00.000Z";

function digest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function evidence() {
  const unsigned = {
    validationId,
    credentialVersion: 7,
    result: "VALID" as const,
    checkedAt,
  };
  return { ...unsigned, evidenceSha256: digest(unsigned), replayed: false };
}

describe("DGT credential validation evidence", () => {
  it("reads completion by immutable validation request ID", async () => {
    const pool = {
      query: vi.fn().mockImplementation((sql: string) => {
        expect(sql).toContain("evidence.mutation_id = request.id");
        return Promise.resolve({ rows: [{
          id: validationId,
          requested_at: new Date("2026-09-03T09:59:00.000Z"),
          credential_version: "7",
          result: "VALID",
          checked_at: new Date(checkedAt),
          evidence_sha256: evidence().evidenceSha256,
        }] });
      }),
    };
    await expect(new RockdevDgtAcquisitionService(pool as never)
      .credentialValidation(actorId, validationId)).resolves.toEqual({
        validationId,
        state: "COMPLETED",
        requestedAt: "2026-09-03T09:59:00.000Z",
        credentialVersion: 7,
        result: "VALID",
        checkedAt,
        evidenceSha256: evidence().evidenceSha256,
      });
  });

  it("validates the canonical digest and reports an idempotent replay", async () => {
    const pool = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [{ actor_user_id: actorId }] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [{
          credential_version: "7",
          result: "VALID",
          checked_at: new Date(checkedAt),
          evidence_sha256: evidence().evidenceSha256,
        }] }),
    };
    await expect(new RockdevDgtAcquisitionService(pool as never)
      .completeCredentialValidation(evidence())).resolves.toMatchObject({ replayed: true });
  });

  it("rejects validation evidence whose digest does not bind its fields", async () => {
    const pool = { query: vi.fn() };
    await expect(new RockdevDgtAcquisitionService(pool as never)
      .completeCredentialValidation({ ...evidence(), evidenceSha256: "0".repeat(64) }))
      .rejects.toMatchObject<RockdevDgtAcquisitionError>({ code: "agent_submission_mismatch" });
    expect(pool.query).not.toHaveBeenCalled();
  });
});
