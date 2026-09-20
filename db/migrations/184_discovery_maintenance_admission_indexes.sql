-- Admission needs receipt status and evidence identities, not their large
-- immutable JSON/geometry bodies. Keep these reads bounded under storage load.
CREATE INDEX discovery_receipt_no_data_admission
  ON rockdev.discovery_receipts(job_id,created_at DESC)
  WHERE receipt->>'status'='NO_DATA';
CREATE INDEX discovery_candidate_identity_admission
  ON rockdev.discovery_candidates(id)
  INCLUDE(object_id,modality,engine,source_id,created_at,score);
CREATE INDEX discovery_candidate_scan_admission
  ON rockdev.discovery_candidates(job_id,modality,source_id)
  INCLUDE(id,object_id,engine,created_at,score);
CREATE INDEX discovery_context_identity_admission
  ON rockdev.discovery_context_assessments(candidate_id,context_epoch)
  INCLUDE(observation_id);
