import {
  DrawpileExportCommandClient,
  DrawpileExportCommandRejectedError,
  DrawpileExportCommandUnavailableError,
} from "./command-agent.js";
import { DrawpileExportDatabase } from "./database.js";
import {
  DrawpileExportPublicationConflictError,
  DrawpileExportPublicationUnavailableError,
  DrawpileExportPublisher,
} from "./publisher.js";
import {
  DrawpileExportVerificationError,
  NativeDrawpileExportVerifier,
} from "./verifier.js";

export class DrawpileExportWorker {
  constructor(
    private readonly database: DrawpileExportDatabase,
    private readonly commands: DrawpileExportCommandClient,
    private readonly verifier: NativeDrawpileExportVerifier,
    private readonly publisher: DrawpileExportPublisher,
  ) {}

  async runOnce(): Promise<boolean> {
    const freeze = await this.database.claimFreeze();
    if (freeze) {
      try {
        const result = await this.commands.freeze(freeze);
        await this.database.recordFreeze(freeze.claim_token, {
          sessionUlid: result.drawpileSessionUlid,
          exportNonce: result.exportNonce,
          recordingFileName: result.recordingFileName,
          recordingByteSize: result.recordingByteSize,
          recordingSha256: result.recordingSha256,
          policyBindingSha256: result.policyBindingSha256,
          resetStartId: result.resetStartId,
          firstHistoryPosition: result.firstHistoryPosition,
          historyPosition: result.historyPosition,
          sealedAt: result.sealedAt,
        });
      } catch (error) {
        if (error instanceof DrawpileExportCommandRejectedError) {
          await this.database.fail(freeze.claim_token, `freeze_${error.code}`);
        } else if (!(error instanceof DrawpileExportCommandUnavailableError)) {
          throw error;
        }
        // An unavailable/ambiguous command remains claimed until expiry. The same
        // immutable key is replayed against the command-agent's durable receipt.
      }
      return true;
    }

    const verification = await this.database.claimVerification();
    if (verification) {
      try {
        const stored = await this.verifier.verify(verification);
        await this.database.completeVerification(
          verification.claim_token,
          stored.bundle,
          stored.artifacts,
        );
      } catch (error) {
        if (error instanceof DrawpileExportVerificationError) {
          await this.database.fail(verification.claim_token, error.failureCode);
        } else {
          throw error;
        }
      }
      return true;
    }

    const publication = await this.database.claimPublication();
    if (publication) {
      try {
        await this.publisher.publish(publication);
        await this.database.completePublication(publication.claim_token);
      } catch (error) {
        if (error instanceof DrawpileExportPublicationConflictError) {
          await this.database.fail(publication.claim_token, "source_publication_conflict");
        } else if (!(error instanceof DrawpileExportPublicationUnavailableError)) {
          throw error;
        }
        // Response loss is recovered by replaying the same artifact bytes after
        // the claim lease expires; the API reconciles the retained CAS receipt.
      }
      return true;
    }
    return false;
  }
}
