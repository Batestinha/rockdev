import {
  RockdevLegacyArchiveQuerySchema, RockdevLegacyArchivePageSchema, RockdevLegacyRetirementSchema,
  RockdevLegacyArchiveOverviewSchema, RockdevLegacyArchiveEvidenceQuerySchema, RockdevLegacyArchiveEvidencePageSchema,
  RockdevPhotoReadAuthorizationResponseSchema, UuidSchema,
  type RockdevLegacyArchiveQuery, type RockdevLegacyArchiveEvidenceQuery,
} from "@topomare/rockdev-contracts";
import type { DatabasePool } from "../database.js";
import type { RockdevMediaGateway } from "./photo-service.js";

export class RockdevLegacyArchiveError extends Error {
  constructor(readonly code: "retirement_not_found" | "invalid_cursor" | "archive_integrity_error" | "archive_photo_unavailable" | "media_gateway_unavailable") {
    super(code);
  }
}

// Only these named fields leave the evidence store. Source payloads, object
// keys, provider credentials, Drawpile tokens and worker error details do not.
const field = (label: string, expression: string) => `jsonb_build_object('label','${label}','value',${expression})`;
const fields = (...values: string[]) => `jsonb_build_array(${values.join(",")})`;
const record = (kind: string, id: string, at: string, actor: string, detail: string,
  retirement = "NULL::uuid", photo = "NULL::uuid") => `SELECT '${kind}'::text AS kind, ${id}::text AS id,
  ${at} AS occurred_at, ${actor} AS actor_user_id, ${detail} AS fields, ${retirement} AS retirement_id, ${photo} AS photo_id`;

const relations = `selected AS (
  SELECT * FROM rockdev.legacy_place_retirement_ledger WHERE ($1::uuid IS NULL OR id=$1)
), sites AS (
  SELECT DISTINCT site.id, coalesce($1,(SELECT id FROM rockdev.legacy_place_retirement_ledger WHERE legacy_site_id=site.id AND entity_kind='SITE')) AS retirement_id
  FROM rockdev.development_sites site JOIN selected ON selected.legacy_site_id=site.id
), boulders AS (
  SELECT DISTINCT boulder.id,boulder.site_id,
    coalesce($1,(SELECT id FROM rockdev.legacy_place_retirement_ledger WHERE legacy_boulder_id=boulder.id)) AS retirement_id
  FROM rockdev.boulders boulder JOIN selected ON selected.legacy_site_id=boulder.site_id
    AND (selected.entity_kind='SITE' OR selected.legacy_boulder_id=boulder.id)
  WHERE boulder.place_epoch=1
), photos AS (
  SELECT submission.id AS submission_id,photo.id,photo.blob_id,photo.deleted_at,boulders.retirement_id
  FROM rockdev.photo_submissions submission JOIN boulders ON boulders.id=submission.boulder_id
  LEFT JOIN rockdev.protected_photos photo ON photo.submission_id=submission.id
), drawings AS (
  SELECT document.id,photos.retirement_id FROM rockdev.drawing_documents document JOIN photos ON photos.id=document.photo_id
), promotions AS (
  SELECT snapshot.id,sites.retirement_id FROM rockdev.promotion_snapshots snapshot JOIN sites ON sites.id=snapshot.site_id
), candidates AS (
  SELECT candidate.id FROM rockdev.detector_candidates candidate
  WHERE EXISTS(SELECT 1 FROM rockdev.legacy_detector_epoch_retirements)
    AND ($1::uuid IS NULL OR EXISTS(SELECT 1 FROM rockdev.detector_candidate_events event JOIN sites ON sites.id=event.site_id WHERE event.candidate_id=candidate.id)
      OR EXISTS(SELECT 1 FROM rockdev.detector_field_confirmations confirmation JOIN sites ON sites.id=confirmation.site_id WHERE confirmation.candidate_id=candidate.id))
), retired_runs AS (
  SELECT run.* FROM rockdev.detector_runs run WHERE EXISTS(SELECT 1 FROM candidates candidate
    JOIN rockdev.detector_candidates original ON original.id=candidate.id WHERE original.run_id=run.id)
    OR ($1::uuid IS NULL AND EXISTS(SELECT 1 FROM rockdev.legacy_detector_epoch_retirements))
), retired_snapshots AS (
  SELECT snapshot.* FROM rockdev.detector_training_snapshots snapshot WHERE EXISTS(SELECT 1
    FROM rockdev.detector_training_snapshot_items item JOIN candidates ON candidates.id=item.candidate_id WHERE item.snapshot_id=snapshot.id)
    OR ($1::uuid IS NULL AND EXISTS(SELECT 1 FROM rockdev.legacy_detector_epoch_retirements))
), entities AS (
  SELECT id::text FROM sites UNION SELECT id::text FROM boulders UNION SELECT id::text FROM photos WHERE id IS NOT NULL
  UNION SELECT submission_id::text FROM photos UNION SELECT id::text FROM drawings UNION SELECT id::text FROM promotions
  UNION SELECT id::text FROM candidates
  UNION SELECT line.id::text FROM rockdev.topo_lines line JOIN drawings ON drawings.id=line.drawing_document_id
  UNION SELECT bundle.id::text FROM rockdev.drawing_export_bundles bundle JOIN drawings ON drawings.id=bundle.drawing_document_id
  UNION SELECT artifact.id::text FROM rockdev.drawing_export_artifacts artifact JOIN rockdev.drawing_export_bundles bundle
    ON bundle.id=artifact.bundle_id JOIN drawings ON drawings.id=bundle.drawing_document_id
  UNION SELECT job.id::text FROM rockdev.drawing_export_jobs job JOIN drawings ON drawings.id=job.drawing_document_id
  UNION SELECT action.id::text FROM rockdev.site_actions action JOIN sites ON sites.id=action.target_site_id
  UNION SELECT action.id::text FROM rockdev.boulder_actions action JOIN boulders ON boulders.id=action.target_boulder_id
  UNION SELECT id::text FROM retired_runs UNION SELECT job_id::text FROM retired_runs WHERE job_id IS NOT NULL
  UNION SELECT id::text FROM retired_snapshots
  UNION SELECT receipt.id::text FROM rockdev.detector_training_receipts receipt JOIN retired_snapshots ON retired_snapshots.id=receipt.snapshot_id
  UNION SELECT activation.id::text FROM rockdev.detector_activations activation JOIN retired_runs ON retired_runs.id=activation.shadow_run_id
  UNION SELECT label.id::text FROM rockdev.detector_resolved_labels label JOIN candidates ON candidates.id=label.candidate_id
  UNION SELECT correction.id::text FROM rockdev.detector_label_corrections correction JOIN candidates ON candidates.id=correction.candidate_id
  UNION SELECT id::text FROM rockdev.hierarchy_epoch_cutovers WHERE $1::uuid IS NULL
  UNION SELECT id::text FROM rockdev.legacy_detector_epoch_retirements WHERE $1::uuid IS NULL
  UNION SELECT id::text FROM rockdev.active_client_retirements WHERE $1::uuid IS NULL
  UNION SELECT id::text FROM rockdev.detector_candidate_reviews_v4 WHERE review_policy_version=1 AND $1::uuid IS NULL
    AND EXISTS(SELECT 1 FROM rockdev.active_client_retirements)
), references_with_batches AS (
  SELECT id FROM entities UNION SELECT event.intake_batch_id::text FROM rockdev.accepted_events event JOIN entities ON entities.id=event.entity_id::text
)`;

const evidenceQueries: Record<RockdevLegacyArchiveEvidenceQuery["category"], string> = {
  TIMELINE: [
    `${record("SITE_STATE", "event.id", "event.occurred_at", "event.actor_user_id", fields(
      field("Site", "event.site_id"), field("From state", "event.from_state"), field("To state", "event.to_state"),
      field("Potential", "event.potential"), field("Reason", "left(event.transition_reason,2000)"), field("Version", "event.event_version::text"), field("Intake batch", "event.intake_batch_id")), "sites.retirement_id")}
      FROM rockdev.site_state_events event JOIN sites ON sites.id=event.site_id`,
    `${record("SITE_ACTION", "action.id", "action.occurred_at", "action.actor_user_id", fields(
      field("Action", "action.action_kind"), field("From state", "action.from_state"), field("To state", "action.to_state"),
      field("Potential", "action.potential"), field("Reason", "action.transition_reason"), field("Request digest", "action.request_sha256")), "sites.retirement_id")}
      FROM rockdev.site_actions action JOIN sites ON sites.id=action.target_site_id`,
    `${record("SCOUTING_VISIT", "visit.id", "visit.visited_at", "visit.visited_by", fields(
      field("Potential", "visit.potential"), field("Notes preview", "left(visit.notes,2000)"), field("Source feature", "visit.source_feature_id"), field("Source version", "visit.source_version::text")), "sites.retirement_id")}
      FROM rockdev.scouting_visits visit JOIN sites ON sites.id=visit.site_id`,
    `${record("BOULDER_ACTION", "action.id", "action.occurred_at", "action.actor_user_id", fields(
      field("Boulder", "action.target_boulder_id"), field("Action", "action.action_kind"), field("Request digest", "action.request_sha256")), "boulders.retirement_id")}
      FROM rockdev.boulder_actions action JOIN boulders ON boulders.id=action.target_boulder_id`,
  ].join(" UNION ALL "),
  MERGIN: `${record("MERGIN_EVENT", "event.id", "event.occurred_at", "event.actor_user_id", fields(
    field("Entity kind", "event.entity_type"), field("Entity", "event.entity_id"), field("Event", "event.event_type"),
    field("Event version", "event.event_version::text"), field("Payload digest", "event.payload_sha256"), field("Intake batch", "batch.id"),
    field("Project", "batch.project_id"), field("Project version", "batch.project_version::text"), field("Provenance", "batch.provenance_kind"),
    field("Manifest digest", "batch.version_manifest_sha256"), field("GeoPackage digest", "batch.source_geopackage_sha256"), field("Changeset digest", "batch.native_changeset_sha256")))}
    FROM rockdev.accepted_events event JOIN entities ON entities.id=event.entity_id::text JOIN rockdev.intake_batches batch ON batch.id=event.intake_batch_id`,
  MEDIA: `${record("PHOTO", "submission.id", "submission.captured_at", "submission.uploader_user_id", fields(
    field("Boulder", "submission.boulder_id"), field("Source kind", "submission.source_kind"), field("Source feature", "submission.source_feature_id"),
    field("Source version", "submission.source_version::text"), field("Submitted digest", "submission.submitted_sha256"), field("Photo", "photos.id"),
    field("Blob digest", "blob.sha256"), field("Bytes", "blob.byte_size::text"), field("Media type", "blob.mime_type"),
    field("Deleted at", "photos.deleted_at"), field("Purged at", "blob.purged_at")), "photos.retirement_id",
      "CASE WHEN photos.deleted_at IS NULL AND blob.purged_at IS NULL THEN photos.id ELSE NULL END")}
    FROM rockdev.photo_submissions submission JOIN photos ON photos.submission_id=submission.id LEFT JOIN rockdev.media_blobs blob ON blob.id=photos.blob_id`,
  TOPO: `${record("TOPO_LINE", "line.id", "line.created_at", "line.created_by", fields(
    field("Drawing", "line.drawing_document_id"), field("Code", "line.stable_code"), field("Label", "line.label"),
    field("Semantic layer", "line.semantic_layer_id"), field("Drawpile layer", "line.drawpile_layer_id::text"), field("State", "line.state"),
    field("Problem", "line.problem_name"), field("Grade system", "line.grade_system"), field("Grade", "line.grade_value"),
    field("Description preview", "left(line.description,2000)")), "drawings.retirement_id")}
    FROM rockdev.topo_lines line JOIN drawings ON drawings.id=line.drawing_document_id`,
  DRAWPILE: [
    `${record("DRAWING_DOCUMENT", "document.id", "document.started_at", "document.started_by", fields(
      field("Photo", "document.photo_id"), field("State", "document.state"), field("Background digest", "document.background_pixel_sha256"),
      field("Provisioned at", "document.provisioned_at"), field("Archived at", "document.archived_at")), "drawings.retirement_id")}
      FROM rockdev.drawing_documents document JOIN drawings ON drawings.id=document.id`,
    `${record("DRAWING_EXPORT_JOB", "job.id", "job.requested_at", "job.requested_by", fields(
      field("Drawing", "job.drawing_document_id"), field("State", "job.state"), field("Started at", "job.started_at"),
      field("Completed at", "job.completed_at"), field("Cut session", "job.adapter_cut_session_ulid"),
      field("Cut reset", "job.adapter_cut_reset_start_id::text"), field("Cut history position", "job.adapter_cut_history_position::text")), "drawings.retirement_id")}
      FROM rockdev.drawing_export_jobs job JOIN drawings ON drawings.id=job.drawing_document_id`,
    `${record("DRAWING_EXPORT_BUNDLE", "bundle.id", "bundle.verified_at", "NULL::uuid", fields(
      field("Drawing", "bundle.drawing_document_id"), field("Export job", "bundle.export_job_id"),
      field("Cut session", "bundle.cut_session_ulid"), field("Cut reset", "bundle.cut_reset_start_id::text"),
      field("Cut history position", "bundle.cut_history_position::text"), field("Recording seal digest", "bundle.raw_recording_seal_sha256"),
      field("Manifest digest", "bundle.manifest_sha256"), field("Bundle digest", "bundle.bundle_sha256"),
      field("Raw history digest", "bundle.raw_history_sha256"), field("Filtered history digest", "bundle.filtered_history_sha256"),
      field("Denied message audit digest", "bundle.denied_message_audit_sha256"),
      field("Replay tool digest", "bundle.replay_tool_digest_sha256"), field("Protocol digest", "bundle.protocol_digest_sha256"),
      field("ACL verified", "bundle.acl_verified"), field("Replay verified", "bundle.replay_verified")), "drawings.retirement_id")}
      FROM rockdev.drawing_export_bundles bundle JOIN drawings ON drawings.id=bundle.drawing_document_id`,
    `${record("DRAWING_EXPORT", "artifact.id", "artifact.created_at", "NULL::uuid", fields(
      field("Bundle", "artifact.bundle_id"), field("Drawing", "bundle.drawing_document_id"), field("Kind", "artifact.kind"), field("Digest", "artifact.sha256"),
      field("Bytes", "artifact.byte_size::text"), field("Media type", "artifact.mime_type")), "drawings.retirement_id")}
      FROM rockdev.drawing_export_artifacts artifact JOIN rockdev.drawing_export_bundles bundle ON bundle.id=artifact.bundle_id JOIN drawings ON drawings.id=bundle.drawing_document_id`,
    `${record("DRAWING_SOURCE_PUBLICATION", "publication.export_artifact_id", "publication.staged_at", "NULL::uuid", fields(
      field("Request digest", "publication.source_request_sha256"), field("Binding digest", "publication.source_binding_sha256"),
      field("Receipt digest", "publication.source_receipt_sha256"), field("Published at", "publication.published_at")), "drawings.retirement_id")}
      FROM rockdev.drawpile_export_source_publications publication JOIN rockdev.drawing_export_artifacts artifact ON artifact.id=publication.export_artifact_id
      JOIN rockdev.drawing_export_bundles bundle ON bundle.id=artifact.bundle_id JOIN drawings ON drawings.id=bundle.drawing_document_id`,
    `${record("DRAWPILE_COMMAND_EVENT", "event.id", "event.occurred_at", "NULL::uuid", fields(
      field("Outbox", "execution.outbox_id::text"), field("Aggregate", "execution.aggregate_id"), field("Command", "execution.command_topic"),
      field("Request digest", "execution.payload_sha256"), field("Event", "event.kind"), field("Attempt", "event.attempt"),
      field("Terminal", "event.terminal"), field("Failure code", "event.failure_code"), field("Result digest", "event.result_payload_sha256")))}
      FROM rockdev.drawpile_command_events event JOIN rockdev.adapter_command_executions execution ON execution.idempotency_key=event.idempotency_key
      JOIN entities ON entities.id=execution.aggregate_id::text`,
  ].join(" UNION ALL "),
  PROMOTION: [
    `${record("PROMOTION_SNAPSHOT", "snapshot.id", "snapshot.created_at", "snapshot.created_by", fields(
      field("Site", "snapshot.site_id"), field("Aggregate revision", "snapshot.site_aggregate_revision::text"), field("Payload digest", "snapshot.payload_sha256"), field("Visibility", "snapshot.visibility")), "promotions.retirement_id")}
      FROM rockdev.promotion_snapshots snapshot JOIN promotions ON promotions.id=snapshot.id`,
    `${record("PROMOTION_STATE", "event.id", "event.occurred_at", "event.actor_user_id", fields(
      field("Snapshot", "event.snapshot_id"), field("From state", "event.from_state"), field("To state", "event.to_state"),
      field("Catalog proposal", "event.catalog_proposal_id"), field("Reason preview", "left(event.reason,2000)")), "promotions.retirement_id")}
      FROM rockdev.promotion_state_events event JOIN promotions ON promotions.id=event.snapshot_id`,
    `${record("CATALOG_SUBMISSION", "submission.id", "submission.submitted_at", "submission.submitted_by", fields(
      field("Snapshot", "submission.snapshot_id"), field("Catalog proposal", "submission.proposal_id")), "promotions.retirement_id")}
      FROM rockdev.catalog_submissions submission JOIN promotions ON promotions.id=submission.snapshot_id`,
  ].join(" UNION ALL "),
  DETECTOR: [
    `${record("LNEG_EXPERIMENT", "experiment.id", "experiment.published_at", "NULL::uuid", fields(
      field("Snapshot", "experiment.training_snapshot_id"), field("Generation profile", "experiment.generation_profile_id"),
      field("Context source", "experiment.context_source_id"), field("Feature batch", "experiment.context_feature_batch_id"),
      field("Model digest", "experiment.model_sha256"), field("Publication digest", "experiment.publication_sha256"),
      field("Implementation digest", "experiment.implementation_digest"), field("Regularization", "experiment.regularization"),
      field("Baseline average precision", "experiment.baseline_metrics->>'averagePrecision'"),
      field("Experimental average precision", "experiment.experimental_metrics->>'averagePrecision'"),
      field("Reviewer label", "experiment.reviewer_label")))}
      FROM rockdev.lneg_shadow_experiments experiment WHERE $1::uuid IS NULL`,
    `${record("LNEG_SCORE", "concat(score.experiment_id,'-',score.candidate_id)", "experiment.published_at", "NULL::uuid", fields(
      field("Experiment", "score.experiment_id"), field("Candidate", "score.candidate_id"), field("Baseline score", "score.baseline_score"),
      field("Geology score", "score.experimental_geology_score"), field("Features digest", "score.score_features_sha256")))}
      FROM rockdev.lneg_experimental_candidate_scores score JOIN rockdev.lneg_shadow_experiments experiment ON experiment.id=score.experiment_id
      WHERE $1::uuid IS NULL`,
    `${record("LNEG_CONTEXT", "context.id", "context.derived_at", "NULL::uuid", fields(
      field("Candidate", "context.candidate_id"), field("Context source", "context.context_source_id"), field("Feature batch", "context.feature_batch_id"),
      field("Lithology", "context.lithology"), field("System", "context.geological_system"), field("Ambiguous", "context.ambiguous"),
      field("Missing", "context.missing"), field("Context digest", "context.context_feature_sha256")))}
      FROM rockdev.lneg_candidate_context context WHERE $1::uuid IS NULL`,
    `${record("LNEG_EXPOSURE", "exposure.id", "exposure.exposed_at", "exposure.reviewer_user_id", fields(
      field("Experiment", "exposure.experiment_id"), field("Candidate", "exposure.candidate_id"), field("Review", "exposure.review_id")))}
      FROM rockdev.lneg_experiment_exposure_audit exposure WHERE $1::uuid IS NULL`,
    `${record("LNEG_EVENT", "event.id", "event.created_at", "NULL::uuid", fields(
      field("Experiment", "event.experiment_id"), field("Event", "event.event_id"), field("Kind", "event.event_kind"), field("Payload digest", "event.payload_sha256")))}
      FROM rockdev.lneg_experiment_outbox event WHERE $1::uuid IS NULL`,
    `${record("DETECTOR_RUN", "run.id", "run.generated_at", "NULL::uuid", fields(
      field("Mode", "run.mode"), field("Region", "run.region_id"), field("Source release", "run.source_release_id"),
      field("Model", "run.model_version"), field("Model digest", "model.model_sha256"), field("Label set digest", "model.label_set_sha256"),
      field("Manifest digest", "run.manifest_sha256"), field("Job", "run.job_id")))}
      FROM retired_runs run LEFT JOIN rockdev.detector_models model ON model.version=run.model_version`,
    `${record("DETECTOR_CANDIDATE", "candidate.id", "candidate.recorded_at", "NULL::uuid", fields(
      field("Run", "candidate.run_id"), field("Kind", "candidate.candidate_kind"), field("Heuristic score", "candidate.heuristic_score"),
      field("Model score", "candidate.model_score"), field("Ensemble score", "candidate.ensemble_score")))}
      FROM rockdev.detector_candidates candidate JOIN candidates ON candidates.id=candidate.id`,
    `${record("DETECTOR_CANDIDATE_EVENT", "event.id", "event.recorded_at", "NULL::uuid", fields(
      field("Candidate", "event.candidate_id"), field("Decision", "event.decision"), field("Site", "event.site_id")))}
      FROM rockdev.detector_candidate_events event JOIN candidates ON candidates.id=event.candidate_id`,
    `${record("DETECTOR_REVIEW", "review.id", "review.reviewed_at", "review.actor_user_id", fields(
      field("Candidate epoch", "1"), field("Candidate", "review.candidate_id"), field("Label", "review.label"), field("Potential", "review.potential"), field("Note", "review.note")))}
      FROM rockdev.detector_candidate_reviews review JOIN candidates ON candidates.id=review.candidate_id`,
    `${record("DETECTOR_ADJUDICATION", "review.id", "review.adjudicated_at", "review.actor_user_id", fields(
      field("Candidate", "review.candidate_id"), field("Label", "review.label"), field("Reason", "review.reason")))}
      FROM rockdev.detector_candidate_adjudications review JOIN candidates ON candidates.id=review.candidate_id`,
    `${record("DETECTOR_RESOLVED_LABEL", "label.id", "label.resolved_at", "NULL::uuid", fields(
      field("Candidate", "label.candidate_id"), field("Review", "label.review_id::text"), field("Site", "label.site_id"),
      field("Label", "label.label"), field("Potential", "label.potential"), field("Evidence photo", "label.evidence_photo_id")))}
      FROM rockdev.detector_resolved_labels label JOIN candidates ON candidates.id=label.candidate_id`,
    `${record("DETECTOR_FIELD_CONFIRMATION", "confirmation.id", "confirmation.recorded_at", "NULL::uuid", fields(
      field("Candidate", "confirmation.candidate_id"), field("Resolved label", "confirmation.resolved_label_id"),
      field("Site", "confirmation.site_id"), field("Boulder", "confirmation.boulder_id"), field("Protected photo", "confirmation.protected_photo_id"),
      field("Scouting visit", "confirmation.scouting_visit_id")))}
      FROM rockdev.detector_field_confirmations confirmation JOIN candidates ON candidates.id=confirmation.candidate_id`,
    `${record("DETECTOR_NEGATIVE_SUPPRESSION", "suppression.id", "suppression.recorded_at", "NULL::uuid", fields(
      field("Candidate", "suppression.candidate_id"), field("Resolved label", "suppression.resolved_label_id"), field("Radius in metres", "suppression.radius_metres")))}
      FROM rockdev.detector_field_negative_suppressions suppression JOIN candidates ON candidates.id=suppression.candidate_id`,
    `${record("DETECTOR_CORRECTION", "correction.id", "correction.corrected_at", "correction.actor_user_id", fields(
      field("Candidate", "correction.candidate_id"), field("Resolved label", "correction.resolved_label_id"),
      field("Previous label", "correction.previous_label"), field("Corrected label", "correction.corrected_label"), field("Reason", "correction.reason")))}
      FROM rockdev.detector_label_corrections correction JOIN candidates ON candidates.id=correction.candidate_id`,
    `${record("DETECTOR_FEATURE", "feature.candidate_id", "feature.imported_at", "NULL::uuid", fields(
      field("Batch", "feature.batch_id"), field("Position", "feature.batch_position"), field("Feature digest", "feature.feature_sha256"),
      field("Batch digest", "batch.payload_sha256")))}
      FROM rockdev.detector_candidate_features feature JOIN candidates ON candidates.id=feature.candidate_id
      JOIN rockdev.detector_feature_batches batch ON batch.id=feature.batch_id`,
    `${record("DETECTOR_TRAINING_SNAPSHOT", "snapshot.id", "snapshot.created_at", "NULL::uuid", fields(
      field("Region", "snapshot.region_id"), field("Sequence", "snapshot.sequence"), field("Cutoff at", "snapshot.cutoff_at"),
      field("Labels", "snapshot.label_count"), field("Positive labels", "snapshot.positive_count"), field("Negative labels", "snapshot.negative_count"),
      field("Snapshot digest", "snapshot.snapshot_sha256")))} FROM retired_snapshots snapshot`,
    `${record("DETECTOR_TRAINING_RECEIPT", "receipt.id", "receipt.published_at", "NULL::uuid", fields(
      field("Snapshot", "receipt.snapshot_id"), field("Model", "receipt.model_version"), field("Model digest", "receipt.model_sha256"), field("Receipt digest", "receipt.receipt_sha256")))}
      FROM rockdev.detector_training_receipts receipt JOIN retired_snapshots ON retired_snapshots.id=receipt.snapshot_id`,
    `${record("DETECTOR_TRAINING_EVENT", "event.id", "event.recorded_at", "NULL::uuid", fields(
      field("Region", "event.region_id"), field("Model", "event.model_version"), field("Labels", "event.label_count"),
      field("Model digest", "event.model_sha256"), field("Label set digest", "event.label_set_sha256"), field("Holdout precision", "event.holdout_precision")))}
      FROM rockdev.detector_training_events event WHERE EXISTS(SELECT 1 FROM retired_runs run WHERE run.model_version=event.model_version)
        OR ($1::uuid IS NULL AND EXISTS(SELECT 1 FROM rockdev.legacy_detector_epoch_retirements))`,
    `${record("DETECTOR_MODEL_STATUS", "event.id", "event.occurred_at", "NULL::uuid", fields(
      field("Model", "event.model_version"), field("State", "event.state"), field("Shadow run", "event.shadow_run_id"), field("Correction", "event.correction_id")))}
      FROM rockdev.detector_model_status_events event WHERE EXISTS(SELECT 1 FROM retired_runs run WHERE run.model_version=event.model_version)
        OR EXISTS(SELECT 1 FROM rockdev.detector_training_receipts receipt JOIN retired_snapshots ON retired_snapshots.id=receipt.snapshot_id WHERE receipt.model_version=event.model_version)`,
    `${record("DETECTOR_ACTIVATION", "activation.id", "activation.activated_at", "activation.activated_by", fields(
      field("Shadow run", "activation.shadow_run_id"), field("Model", "activation.model_version"), field("Source release", "activation.source_release_id"), field("Reason", "activation.reason")))}
      FROM rockdev.detector_activations activation JOIN retired_runs ON retired_runs.id=activation.shadow_run_id`,
    `${record("DETECTOR_JOB_STATUS", "event.id", "event.occurred_at", "NULL::uuid", fields(
      field("Job", "event.job_id"), field("Job digest", "event.job_sha256"), field("State", "event.state")))}
      FROM rockdev.detector_job_status_events event WHERE EXISTS(SELECT 1 FROM retired_runs run WHERE run.job_id=event.job_id)
        OR ($1::uuid IS NULL AND EXISTS(SELECT 1 FROM rockdev.legacy_detector_epoch_retirements))`,
    `${record("DETECTOR_JOB_PUBLICATION", "publication.id", "publication.published_at", "NULL::uuid", fields(
      field("Activation", "publication.activation_id"), field("Job digest", "publication.job_sha256")))}
      FROM rockdev.detector_job_publications publication JOIN rockdev.detector_activations activation ON activation.id=publication.activation_id
      JOIN retired_runs ON retired_runs.id=activation.shadow_run_id`,
    `${record("DETECTOR_REVIEW_V4", "review.id", "review.reviewed_at", "review.actor_user_id", fields(
      field("Candidate epoch", "4"), field("Review policy", "review.review_policy_version"), field("Candidate", "review.candidate_id"),
      field("Label", "review.label"), field("Potential", "review.potential"), field("Note", "review.note"),
      field("Run", "candidate.run_id"), field("Profile", "candidate.profile_id"), field("Profile digest", "candidate.profile_digest"),
      field("Candidate digest", "candidate.candidate_evidence_sha256")))}
      FROM rockdev.detector_candidate_reviews_v4 review JOIN rockdev.detector_candidates_v4 candidate ON candidate.id=review.candidate_id
      WHERE review.review_policy_version=1 AND $1::uuid IS NULL
        AND EXISTS(SELECT 1 FROM rockdev.active_client_retirements)`,
  ].join(" UNION ALL "),
  AUDIT: `${record("AUDIT", "event.id", "event.occurred_at", "event.actor_user_id", fields(
    field("Action", "event.action"), field("Actor service", "event.actor_service"), field("Target kind", "event.target_type"), field("Target", "event.target_id")))}
    FROM rockdev.audit_events event WHERE EXISTS(SELECT 1 FROM references_with_batches entity WHERE entity.id=event.target_id)
      OR ($1::uuid IS NULL AND ((event.action='rockdev.detector.legacy_epoch.retired' AND event.target_type='rockdev.detector_candidate_epoch' AND event.target_id='1'
        AND EXISTS(SELECT 1 FROM rockdev.legacy_detector_epoch_retirements)) OR
        (event.action='rockdev.active_clients.retired' AND event.target_type='rockdev.client_epoch' AND event.target_id='2'
        AND EXISTS(SELECT 1 FROM rockdev.active_client_retirements))))`,
  OUTBOX: `${record("OUTBOX", "event.id", "event.created_at", "NULL::uuid", fields(
    field("Topic", "event.topic"), field("Aggregate", "event.aggregate_id"), field("Delivered at", "event.delivered_at"), field("Attempts", "event.attempts")))}
    FROM rockdev.outbox event JOIN references_with_batches entity ON entity.id=event.aggregate_id::text`,
};

const retirementProjection = `jsonb_build_object('retirementId',ledger.id,'cutoverId',ledger.cutover_id,'kind',ledger.entity_kind,
  'siteId',ledger.legacy_site_id,'boulderId',ledger.legacy_boulder_id,'aggregateSha256',ledger.aggregate_sha256,'retiredAt',ledger.retired_at,
  'snapshot',jsonb_build_object('name',ledger.aggregate_snapshot->>'name','location',ledger.aggregate_snapshot->'location',
    'state',ledger.aggregate_snapshot->>'current_state','potential',ledger.aggregate_snapshot->'current_potential',
    'aggregateRevision',ledger.aggregate_snapshot->'aggregate_revision',
    'archivedAt',ledger.aggregate_snapshot->>'archived_at','sourceKind',ledger.aggregate_snapshot->>'source_kind',
    'sourceProjectId',ledger.aggregate_snapshot->>'source_project_id','sourceFeatureId',ledger.aggregate_snapshot->>'source_feature_id',
    'sourceVersion',ledger.aggregate_snapshot->'current_source_version','createdBy',ledger.aggregate_snapshot->>'created_by','createdAt',ledger.aggregate_snapshot->>'created_at'))`;

export class RockdevLegacyArchiveService {
  constructor(private readonly pool: DatabasePool, private readonly gateway?: RockdevMediaGateway) {}

  async overview() {
    const result = await this.pool.query<{ value: unknown }>(`SELECT jsonb_build_object(
      'cutover',(SELECT jsonb_build_object('id',cutover.id,'activatedAt',cutover.activated_at,'activatedBy',cutover.activated_by,
        'protectedBackupSha256',cutover.protected_backup_sha256,'drainedOfflineSha256',cutover.drained_legacy_offline_evidence_sha256,
        'drainedMerginSha256',cutover.drained_mergin_evidence_sha256,
        'siteCount',(SELECT count(*) FROM rockdev.legacy_place_retirement_ledger WHERE entity_kind='SITE'),
        'boulderCount',(SELECT count(*) FROM rockdev.legacy_place_retirement_ledger WHERE entity_kind='BOULDER')) FROM rockdev.hierarchy_epoch_cutovers cutover),
      'detectorRetirement',(SELECT jsonb_build_object('id',retirement.id,'retiredAt',retirement.retired_at,'retiredBy',retirement.retired_by,
        'manifestSha256',retirement.retirement_manifest_sha256,'runCount',retirement.run_count,'candidateCount',retirement.candidate_count,
        'candidateIdsSha256',retirement.retirement_manifest->>'candidateIdSetSha256','featuresSha256',retirement.retirement_manifest->>'featureSetSha256')
        FROM rockdev.legacy_detector_epoch_retirements retirement),
      'clientRetirement',(SELECT jsonb_build_object('id',retirement.id,'activatedAt',retirement.activated_at,'activatedBy',retirement.activated_by,
        'hierarchyCutoverId',retirement.hierarchy_cutover_id,'detectorRetirementId',retirement.detector_retirement_id,'evidenceSha256',retirement.evidence_sha256)
        FROM rockdev.active_client_retirements retirement)) AS value`);
    return RockdevLegacyArchiveOverviewSchema.parse(result.rows[0]?.value);
  }

  async list(input: RockdevLegacyArchiveQuery) {
    const query = RockdevLegacyArchiveQuerySchema.parse(input);
    const result = await this.pool.query<{ value: unknown; cursor_valid: boolean; integrity_valid: boolean }>(`WITH filtered AS (
      SELECT * FROM rockdev.legacy_place_retirement_ledger ledger WHERE ($1='ALL' OR ledger.entity_kind=$1)
        AND ($2::uuid IS NULL OR ledger.legacy_site_id=$2)
        AND ($3='' OR strpos(lower(ledger.aggregate_snapshot->>'name'),lower($3))>0 OR ledger.id::text=$3
          OR ledger.legacy_site_id::text=$3 OR ledger.legacy_boulder_id::text=$3)
    ), page AS (SELECT * FROM filtered WHERE ($4::uuid IS NULL OR (retired_at,id)<(SELECT retired_at,id FROM filtered WHERE id=$4))
      ORDER BY retired_at DESC,id DESC LIMIT $5)
    SELECT ($4::uuid IS NULL OR EXISTS(SELECT 1 FROM filtered WHERE id=$4)) AS cursor_valid,
      coalesce((SELECT bool_and(aggregate_sha256=rockdev.canonical_json_sha256(aggregate_snapshot)) FROM page),true) AS integrity_valid,
      coalesce((SELECT jsonb_agg(${retirementProjection} ORDER BY ledger.retired_at DESC,ledger.id DESC) FROM page ledger),'[]'::jsonb) AS value`,
    [query.kind,query.siteId ?? null,query.q,query.beforeRetirementId ?? null,query.limit+1]);
    const row = result.rows[0]!;
    if (!row.cursor_valid) throw new RockdevLegacyArchiveError("invalid_cursor");
    if (!row.integrity_valid) throw new RockdevLegacyArchiveError("archive_integrity_error");
    const records = (row.value as unknown[]).map(value=>RockdevLegacyRetirementSchema.parse(value));
    return RockdevLegacyArchivePageSchema.parse({retirements:records.slice(0,query.limit),nextRetirementId:records.length>query.limit?records[query.limit-1]!.retirementId:null});
  }

  async retirement(id: string) {
    UuidSchema.parse(id);
    const result = await this.pool.query<{ value: unknown; integrity_valid: boolean }>(`SELECT ${retirementProjection} AS value,
      ledger.aggregate_sha256=rockdev.canonical_json_sha256(ledger.aggregate_snapshot) AS integrity_valid
      FROM rockdev.legacy_place_retirement_ledger ledger WHERE ledger.id=$1`,[id]);
    const row=result.rows[0]; if(!row) throw new RockdevLegacyArchiveError("retirement_not_found");
    if(!row.integrity_valid) throw new RockdevLegacyArchiveError("archive_integrity_error");
    return RockdevLegacyRetirementSchema.parse(row.value);
  }

  async evidence(input: RockdevLegacyArchiveEvidenceQuery) {
    const query=RockdevLegacyArchiveEvidenceQuerySchema.parse(input);
    if(query.retirementId) await this.retirement(query.retirementId);
    const result=await this.pool.query<{ value: unknown[]; cursor_valid: boolean }>(`WITH ${relations}, raw AS (
      ${evidenceQueries[query.category]}
    ), records AS (SELECT *,kind||':'||id AS key FROM raw), page AS (
      SELECT * FROM records WHERE ($2::text IS NULL OR (occurred_at,key)<(SELECT occurred_at,key FROM records WHERE key=$2))
      ORDER BY occurred_at DESC,key DESC LIMIT $3)
    SELECT ($2::text IS NULL OR EXISTS(SELECT 1 FROM records WHERE key=$2)) AS cursor_valid,
      coalesce((SELECT jsonb_agg(jsonb_build_object('key',key,'kind',kind,'id',id,'occurredAt',occurred_at,'actorUserId',actor_user_id,
        'fields',fields,'retirementId',retirement_id,'photoId',photo_id) ORDER BY occurred_at DESC,key DESC) FROM page),'[]'::jsonb) AS value`,
    [query.retirementId ?? null,query.beforeKey ?? null,query.limit+1]);
    const row=result.rows[0]!; if(!row.cursor_valid) throw new RockdevLegacyArchiveError("invalid_cursor");
    return RockdevLegacyArchiveEvidencePageSchema.parse({category:query.category,retirementId:query.retirementId ?? null,
      records:row.value.slice(0,query.limit),nextKey:row.value.length>query.limit?(row.value[query.limit-1] as {key:string}).key:null});
  }

  async authorizePhotoRead(actorUserId: string, retirementId: string, photoId: string) {
    UuidSchema.parse(actorUserId); UuidSchema.parse(photoId);
    await this.retirement(retirementId);
    if(!this.gateway) throw new RockdevLegacyArchiveError("media_gateway_unavailable");
    const client=await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result=await client.query<{object_key:string;sha256:string}>(`SELECT blob.object_key,blob.sha256
        FROM rockdev.legacy_place_retirement_ledger ledger JOIN rockdev.boulders boulder
          ON boulder.site_id=ledger.legacy_site_id AND (ledger.entity_kind='SITE' OR boulder.id=ledger.legacy_boulder_id)
        JOIN rockdev.photo_submissions submission ON submission.boulder_id=boulder.id
        JOIN rockdev.protected_photos photo ON photo.submission_id=submission.id
        JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id
        WHERE ledger.id=$1 AND photo.id=$2 AND boulder.place_epoch=1 AND photo.deleted_at IS NULL AND blob.purged_at IS NULL
        FOR SHARE OF photo,blob,submission,boulder`,[retirementId,photoId]);
      const row=result.rows[0]; if(!row) throw new RockdevLegacyArchiveError("archive_photo_unavailable");
      let response;
      try { response=await this.gateway.authorizeRead({photoId,objectKey:row.object_key,sha256:row.sha256}); }
      catch { throw new RockdevLegacyArchiveError("media_gateway_unavailable"); }
      const authorization=RockdevPhotoReadAuthorizationResponseSchema.parse({...response,sha256:row.sha256});
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES ($1,'rockdev.legacy_archive.photo_read_authorized','protected_photo',$2,
          jsonb_build_object('retirementId',$3::text,'sha256',$4::text,'expiresAt',$5::text))`,
      [actorUserId,photoId,retirementId,row.sha256,authorization.expiresAt]);
      await client.query("COMMIT"); return authorization;
    } catch(error) { await client.query("ROLLBACK").catch(()=>undefined); throw error; }
    finally {client.release();}
  }
}
