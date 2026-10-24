import {
  BoulderNumberingContextSchema,
  DrawpileExportFreezeContractSchema,
  DrawpileLayerIdSchema,
  DrawpileSessionUlidSchema,
  Sha256Schema,
  UuidSchema,
  RockdevLineColorSchema,
} from "@topomare/rockdev-contracts";
import type { Pool } from "pg";
import { z } from "zod";

const HistoryCounterSchema = z.string().regex(/^(?:0|[1-9][0-9]{0,9})$/u)
  .transform((value, context) => {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed > 4_294_967_295) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "history counter is invalid" });
      return z.NEVER;
    }
    return parsed;
  });
const ByteSizeSchema = z.string().regex(/^[1-9][0-9]*$/u).transform((value, context) => {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "byte size exceeds JavaScript bound" });
    return z.NEVER;
  }
  return parsed;
});

const FrozenLineSchema = z
  .object({
    lineId: UuidSchema,
    semanticLayerId: UuidSchema,
    drawpileLayerId: DrawpileLayerIdSchema,
    stableCode: z.string().regex(/^R[0-9]{3,}$/u),
    layerName: z.string().min(1).max(160),
    brushPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
    active: z.boolean().optional(),
    lineColor: RockdevLineColorSchema.optional(),
  })
  .strict();

const FrozenContributionSchema = z
  .object({
    contributionId: UuidSchema,
    lineId: UuidSchema,
    actorUserId: UuidSchema,
    recordingSha256: Sha256Schema,
    layerName: z.string().min(1).max(160),
    drawpileLayerId: DrawpileLayerIdSchema,
    replayPolicy: z.literal("ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1"),
  })
  .strict();

const FreezeClaimRowSchema = z
  .object({
    claim_token: UuidSchema,
    export_job_id: UuidSchema,
    drawing_document_id: UuidSchema,
    drawpile_session_ulid: DrawpileSessionUlidSchema,
    idempotency_key: z.string(),
    payload_sha256: Sha256Schema,
    freeze_contract: DrawpileExportFreezeContractSchema,
  })
  .strict();

const VerificationClaimRowSchema = z
  .object({
    numbering:BoulderNumberingContextSchema.optional(),
    claim_token: UuidSchema,
    export_job_id: UuidSchema,
    drawing_export_bundle_id: UuidSchema,
    drawing_document_id: UuidSchema,
    cut_session_ulid: DrawpileSessionUlidSchema,
    cut_reset_start_id: HistoryCounterSchema,
    cut_first_history_position: HistoryCounterSchema,
    cut_history_position: HistoryCounterSchema,
    cut_export_nonce: Sha256Schema,
    cut_recording_file_name: z.string().min(1).max(255),
    cut_recording_byte_size: ByteSizeSchema,
    cut_recording_sha256: Sha256Schema,
    cut_policy_binding_sha256: Sha256Schema,
    cut_sealed_at: z.string().datetime({ offset: true }),
    background_blob_sha256: Sha256Schema,
    background_pixel_sha256: Sha256Schema,
    photo_drawpile_layer_id: z.string().regex(/^[1-9][0-9]*$/u)
      .transform((value) => DrawpileLayerIdSchema.parse(Number(value))),
    expected_admin_description_sha256: Sha256Schema,
    line_set: z.array(FrozenLineSchema).min(1).max(256),
    contribution_set: z.array(FrozenContributionSchema).max(4_096),
  })
  .strict();

const PublicationClaimRowSchema = z
  .object({
    claim_token: UuidSchema,
    export_job_id: UuidSchema,
    export_artifact_id: UuidSchema,
    object_key: z.string().regex(/^sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u),
    sha256: Sha256Schema,
    byte_size: ByteSizeSchema,
  })
  .strict();

export type DrawpileExportFreezeClaim = z.infer<typeof FreezeClaimRowSchema>;
export type DrawpileExportVerificationClaim = z.infer<typeof VerificationClaimRowSchema>;
export type DrawpileExportPublicationClaim = z.infer<typeof PublicationClaimRowSchema>;

export class DrawpileExportDatabase {
  constructor(
    private readonly pool: Pool,
    private readonly workerInstanceId: string,
    private readonly leaseSeconds: number,
  ) {}

  async claimFreeze(): Promise<DrawpileExportFreezeClaim | undefined> {
    const result = await this.pool.query(
      `SELECT claim.claim_token, claim.export_job_id, claim.drawing_document_id,
              claim.drawpile_session_ulid, claim.idempotency_key, claim.payload_sha256,
              jsonb_set(
                claim.freeze_contract,
                '{contributionMappings}',
                rockdev.drawpile_export_contribution_snapshot(claim.export_job_id),
                true
              ) AS freeze_contract
       FROM rockdev.claim_next_drawpile_export_freeze($1, $2) AS claim`,
      [this.workerInstanceId, this.leaseSeconds],
    );
    return result.rows[0] ? FreezeClaimRowSchema.parse(result.rows[0]) : undefined;
  }

  async recordFreeze(
    claimToken: string,
    input: {
      sessionUlid: string;
      exportNonce: string;
      recordingFileName: string;
      recordingByteSize: number;
      recordingSha256: string;
      policyBindingSha256: string;
      resetStartId: number;
      firstHistoryPosition: number;
      historyPosition: number;
      sealedAt: string;
    },
  ): Promise<void> {
    await this.pool.query(
      `SELECT rockdev.record_drawpile_export_freeze(
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11
       )`,
      [
        claimToken,
        input.sessionUlid,
        input.exportNonce,
        input.recordingFileName,
        input.recordingByteSize,
        input.recordingSha256,
        input.policyBindingSha256,
        input.resetStartId,
        input.firstHistoryPosition,
        input.historyPosition,
        input.sealedAt,
      ],
    );
  }

  async claimVerification(): Promise<DrawpileExportVerificationClaim | undefined> {
    const result = await this.pool.query(
      `SELECT claim.*,
              rockdev.drawpile_export_contribution_snapshot(claim.export_job_id)
                AS contribution_set
       FROM rockdev.claim_next_drawpile_export_verification($1, $2) AS claim`,
      [this.workerInstanceId, this.leaseSeconds],
    );
    return result.rows[0] ? VerificationClaimRowSchema.parse(result.rows[0]) : undefined;
  }

  async completeVerification(claimToken: string, bundle: unknown, artifacts: unknown): Promise<string> {
    const result = await this.pool.query<{ bundle_id: string }>(
      `SELECT rockdev.complete_drawpile_export_verification(
         $1::uuid, $2::jsonb, $3::jsonb
       ) AS bundle_id`,
      [claimToken, JSON.stringify(bundle), JSON.stringify(artifacts)],
    );
    return UuidSchema.parse(result.rows[0]?.bundle_id);
  }

  async fail(claimToken: string, failureCode: string): Promise<void> {
    await this.pool.query(
      `SELECT rockdev.fail_drawpile_export_claim($1::uuid, $2::text)`,
      [claimToken, failureCode],
    );
  }

  async claimPublication(): Promise<DrawpileExportPublicationClaim | undefined> {
    const result = await this.pool.query(
      `SELECT * FROM rockdev.claim_next_drawpile_export_publication($1, $2)`,
      [this.workerInstanceId, this.leaseSeconds],
    );
    return result.rows[0] ? PublicationClaimRowSchema.parse(result.rows[0]) : undefined;
  }

  async completePublication(claimToken: string): Promise<void> {
    await this.pool.query(
      `SELECT rockdev.complete_drawpile_export_publication($1::uuid)`,
      [claimToken],
    );
  }

  async assertAccessBoundary(): Promise<void> {
    const result = await this.pool.query<{
      role_name: string;
      can_create_schema: boolean;
      unexpected_table_privilege: boolean;
    }>(
      `SELECT
         current_user AS role_name,
         has_schema_privilege(current_user, 'rockdev', 'CREATE') AS can_create_schema,
         EXISTS (
           SELECT 1
           FROM pg_catalog.pg_class AS relation
           JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
           WHERE namespace.nspname = 'rockdev'
             AND relation.relkind IN ('r', 'p')
             AND has_table_privilege(current_user, relation.oid, 'INSERT,UPDATE,DELETE,TRUNCATE')
         ) AS unexpected_table_privilege`,
    );
    const row = result.rows[0];
    if (
      !row || row.role_name !== "rockdev_drawpile_export_worker" ||
      row.can_create_schema || row.unexpected_table_privilege
    ) {
      throw new Error("Drawpile export worker database privileges do not match the contract");
    }
  }
}
