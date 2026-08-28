import { describe, expect, it, vi } from "vitest";
import {
  DrawpileExportCommandRejectedError,
  DrawpileExportCommandUnavailableError,
} from "../src/command-agent.js";
import {
  DrawpileExportPublicationConflictError,
  DrawpileExportPublicationUnavailableError,
} from "../src/publisher.js";
import { DrawpileExportVerificationError } from "../src/verifier.js";
import { DrawpileExportWorker } from "../src/worker.js";

function workerWith(input: {
  freeze?: unknown;
  verification?: unknown;
  publication?: unknown;
  freezeResult?: unknown;
  verificationResult?: unknown;
  freezeError?: Error;
  verificationError?: Error;
  publicationError?: Error;
}) {
  const database = {
    claimFreeze: vi.fn().mockResolvedValue(input.freeze),
    recordFreeze: vi.fn().mockResolvedValue(undefined),
    claimVerification: vi.fn().mockResolvedValue(input.verification),
    completeVerification: vi.fn().mockResolvedValue("018fd3dd-7f55-7c33-b2c7-66c6f7f14d25"),
    claimPublication: vi.fn().mockResolvedValue(input.publication),
    completePublication: vi.fn().mockResolvedValue(undefined),
    fail: vi.fn().mockResolvedValue(undefined),
  };
  const commands = {
    freeze: input.freezeError
      ? vi.fn().mockRejectedValue(input.freezeError)
      : vi.fn().mockResolvedValue(input.freezeResult),
  };
  const verifier = {
    verify: input.verificationError
      ? vi.fn().mockRejectedValue(input.verificationError)
      : vi.fn().mockResolvedValue(
        input.verificationResult ?? { bundle: {}, artifacts: [] },
      ),
  };
  const publisher = {
    publish: input.publicationError
      ? vi.fn().mockRejectedValue(input.publicationError)
      : vi.fn().mockResolvedValue(undefined),
  };
  return {
    worker: new DrawpileExportWorker(
      database as never,
      commands as never,
      verifier as never,
      publisher as never,
    ),
    database,
    commands,
    verifier,
    publisher,
  };
}

describe("Drawpile export worker crash boundaries", () => {
  it("records the exact durable freeze cut before verification can be claimed", async () => {
    const freeze = { claim_token: "claim" };
    const fixture = workerWith({
      freeze,
      freezeResult: {
        drawpileSessionUlid: "01j5a7b8c9d0e1f2g3h4jkmnpq",
        exportNonce: "a".repeat(64),
        recordingFileName:
          `.topomare-export-01j5a7b8c9d0e1f2g3h4jkmnpq-${"a".repeat(64)}.dprec`,
        recordingByteSize: 4_096,
        recordingSha256: "b".repeat(64),
        policyBindingSha256: "c".repeat(64),
        resetStartId: 7,
        firstHistoryPosition: 4,
        historyPosition: 19,
        sealedAt: "2026-08-25T12:00:00.000Z",
      },
    });
    await expect(fixture.worker.runOnce()).resolves.toBe(true);
    expect(fixture.database.recordFreeze).toHaveBeenCalledWith("claim", {
      sessionUlid: "01j5a7b8c9d0e1f2g3h4jkmnpq",
      exportNonce: "a".repeat(64),
      recordingFileName:
        `.topomare-export-01j5a7b8c9d0e1f2g3h4jkmnpq-${"a".repeat(64)}.dprec`,
      recordingByteSize: 4_096,
      recordingSha256: "b".repeat(64),
      policyBindingSha256: "c".repeat(64),
      resetStartId: 7,
      firstHistoryPosition: 4,
      historyPosition: 19,
      sealedAt: "2026-08-25T12:00:00.000Z",
    });
    expect(fixture.database.claimVerification).not.toHaveBeenCalled();
  });

  it("leaves ambiguous command and publication response loss for immutable replay", async () => {
    const command = workerWith({
      freeze: { claim_token: "freeze-claim" },
      freezeError: new DrawpileExportCommandUnavailableError(),
    });
    await expect(command.worker.runOnce()).resolves.toBe(true);
    expect(command.database.fail).not.toHaveBeenCalled();

    const publication = workerWith({
      publication: { claim_token: "publication-claim" },
      publicationError: new DrawpileExportPublicationUnavailableError(),
    });
    await expect(publication.worker.runOnce()).resolves.toBe(true);
    expect(publication.database.completePublication).not.toHaveBeenCalled();
    expect(publication.database.fail).not.toHaveBeenCalled();
  });

  it("retains only a stable verifier failure code and never reopens editing", async () => {
    const fixture = workerWith({
      verification: { claim_token: "verification-claim" },
      verificationError: new DrawpileExportVerificationError("acl_violation"),
    });
    await expect(fixture.worker.runOnce()).resolves.toBe(true);
    expect(fixture.database.fail).toHaveBeenCalledWith("verification-claim", "acl_violation");
  });

  it("records stable native rejection and publication conflict codes as terminal", async () => {
    const rejected = workerWith({
      freeze: { claim_token: "freeze-claim" },
      freezeError: new DrawpileExportCommandRejectedError("history_cut_conflict"),
    });
    await expect(rejected.worker.runOnce()).resolves.toBe(true);
    expect(rejected.database.fail).toHaveBeenCalledWith(
      "freeze-claim",
      "freeze_history_cut_conflict",
    );
    expect(rejected.database.recordFreeze).not.toHaveBeenCalled();

    const conflict = workerWith({
      publication: { claim_token: "publication-claim" },
      publicationError: new DrawpileExportPublicationConflictError(),
    });
    await expect(conflict.worker.runOnce()).resolves.toBe(true);
    expect(conflict.database.fail).toHaveBeenCalledWith(
      "publication-claim",
      "source_publication_conflict",
    );
    expect(conflict.database.completePublication).not.toHaveBeenCalled();
  });

  it("durably completes verification before publication can be claimed", async () => {
    const verification = { claim_token: "verification-claim" };
    const stored = {
      bundle: { id: "bundle" },
      artifacts: [{ id: "artifact" }],
    };
    const fixture = workerWith({ verification, verificationResult: stored });
    await expect(fixture.worker.runOnce()).resolves.toBe(true);
    expect(fixture.verifier.verify).toHaveBeenCalledWith(verification);
    expect(fixture.database.completeVerification).toHaveBeenCalledWith(
      "verification-claim",
      stored.bundle,
      stored.artifacts,
    );
    expect(fixture.database.claimPublication).not.toHaveBeenCalled();
  });

  it("completes an exact publication claim and reports an idle cycle", async () => {
    const publication = { claim_token: "publication-claim" };
    const completed = workerWith({ publication });
    await expect(completed.worker.runOnce()).resolves.toBe(true);
    expect(completed.publisher.publish).toHaveBeenCalledWith(publication);
    expect(completed.database.completePublication).toHaveBeenCalledWith("publication-claim");

    const idle = workerWith({});
    await expect(idle.worker.runOnce()).resolves.toBe(false);
    expect(idle.commands.freeze).not.toHaveBeenCalled();
    expect(idle.verifier.verify).not.toHaveBeenCalled();
    expect(idle.publisher.publish).not.toHaveBeenCalled();
  });

  it("crashes the cycle on unknown side effects so no false terminal state is recorded", async () => {
    const unexpected = new Error("database connection lost after native return");
    const fixture = workerWith({
      freeze: { claim_token: "freeze-claim" },
      freezeError: unexpected,
    });
    await expect(fixture.worker.runOnce()).rejects.toBe(unexpected);
    expect(fixture.database.fail).not.toHaveBeenCalled();
    expect(fixture.database.recordFreeze).not.toHaveBeenCalled();
  });
});
