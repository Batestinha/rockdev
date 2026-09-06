-- One-way retirement for pre-v4 detector candidate epoch 1. The source runs,
-- features, decisions, and reviews remain immutable provenance, but retired
-- candidates are no longer operational inputs and no new epoch-1 records may
-- be appended after this boundary is activated.

CREATE TABLE rockdev.legacy_detector_epoch_retirements (
  id uuid PRIMARY KEY,
  candidate_epoch smallint NOT NULL UNIQUE CHECK (candidate_epoch = 1),
  run_count integer NOT NULL CHECK (run_count >= 0),
  candidate_count integer NOT NULL CHECK (candidate_count >= 0),
  retirement_manifest jsonb NOT NULL CHECK (
    jsonb_typeof(retirement_manifest) = 'object'
    AND retirement_manifest @> '{"candidateEpoch": 1}'::jsonb
    AND jsonb_typeof(retirement_manifest -> 'recordCounts') = 'object'
    AND jsonb_typeof(retirement_manifest -> 'runs') = 'array'
  ),
  retirement_manifest_sha256 text NOT NULL UNIQUE CHECK (
    retirement_manifest_sha256 ~ '^[a-f0-9]{64}$'
  ),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  retired_by uuid NOT NULL,
  retired_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION rockdev.retire_legacy_detector_epoch(
  p_expected_run_count integer,
  p_expected_candidate_count integer,
  p_retired_by uuid,
  p_reason text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, rockdev
AS $$
DECLARE
  retirement_id uuid := public.gen_random_uuid();
  retirement_time timestamptz := clock_timestamp();
  actual_run_count integer;
  actual_candidate_count integer;
  manifest jsonb;
  manifest_sha256 text;
  existing rockdev.legacy_detector_epoch_retirements%ROWTYPE;
BEGIN
  IF p_expected_run_count IS NULL OR p_expected_run_count < 0
     OR p_expected_candidate_count IS NULL OR p_expected_candidate_count < 0 THEN
    RAISE EXCEPTION 'legacy detector retirement expected counts are invalid';
  END IF;
  IF p_retired_by IS NULL THEN
    RAISE EXCEPTION 'legacy detector retirement requires an opaque Platform subject';
  END IF;
  IF length(btrim(p_reason)) NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'legacy detector retirement reason is invalid';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtextextended('rockdev:detector-candidate-epoch:1', 0)
  );
  LOCK TABLE
    rockdev.detector_runs,
    rockdev.detector_activations,
    rockdev.detector_candidates,
    rockdev.detector_candidate_events,
    rockdev.detector_feature_batches,
    rockdev.detector_candidate_features,
    rockdev.detector_candidate_reviews,
    rockdev.detector_candidate_adjudications,
    rockdev.detector_resolved_labels,
    rockdev.detector_field_negative_suppressions,
    rockdev.detector_field_confirmations,
    rockdev.detector_label_corrections,
    rockdev.detector_training_snapshots,
    rockdev.detector_training_snapshot_items,
    rockdev.detector_training_receipts,
    rockdev.detector_training_events,
    rockdev.detector_job_status_events,
    rockdev.detector_job_publications
  IN SHARE ROW EXCLUSIVE MODE;

  SELECT * INTO existing
  FROM rockdev.legacy_detector_epoch_retirements
  WHERE candidate_epoch = 1;
  IF FOUND THEN
    IF existing.run_count <> p_expected_run_count
       OR existing.candidate_count <> p_expected_candidate_count
       OR existing.retired_by <> p_retired_by
       OR existing.reason <> btrim(p_reason) THEN
      RAISE EXCEPTION 'legacy detector epoch 1 is already retired with different evidence';
    END IF;
    RETURN existing.id;
  END IF;

  SELECT count(*)::integer INTO actual_run_count
  FROM rockdev.detector_runs;
  SELECT count(*)::integer INTO actual_candidate_count
  FROM rockdev.detector_candidates;
  IF actual_run_count <> p_expected_run_count
     OR actual_candidate_count <> p_expected_candidate_count THEN
    RAISE EXCEPTION
      'legacy detector retirement inventory changed (expected % runs/% candidates, found %/%)',
      p_expected_run_count, p_expected_candidate_count,
      actual_run_count, actual_candidate_count;
  END IF;

  SELECT jsonb_build_object(
    'candidateEpoch', 1,
    'recordCounts', jsonb_build_object(
      'runs', actual_run_count,
      'activations', (SELECT count(*) FROM rockdev.detector_activations),
      'candidates', actual_candidate_count,
      'candidateEvents', (SELECT count(*) FROM rockdev.detector_candidate_events),
      'featureBatches', (SELECT count(*) FROM rockdev.detector_feature_batches),
      'candidateFeatures', (SELECT count(*) FROM rockdev.detector_candidate_features),
      'candidateReviews', (SELECT count(*) FROM rockdev.detector_candidate_reviews),
      'candidateAdjudications',
        (SELECT count(*) FROM rockdev.detector_candidate_adjudications),
      'resolvedLabels', (SELECT count(*) FROM rockdev.detector_resolved_labels),
      'fieldNegativeSuppressions',
        (SELECT count(*) FROM rockdev.detector_field_negative_suppressions),
      'fieldConfirmations', (SELECT count(*) FROM rockdev.detector_field_confirmations),
      'labelCorrections', (SELECT count(*) FROM rockdev.detector_label_corrections),
      'trainingSnapshots', (SELECT count(*) FROM rockdev.detector_training_snapshots),
      'trainingSnapshotItems',
        (SELECT count(*) FROM rockdev.detector_training_snapshot_items),
      'trainingReceipts', (SELECT count(*) FROM rockdev.detector_training_receipts),
      'trainingEvents', (SELECT count(*) FROM rockdev.detector_training_events),
      'jobStatusEvents', (SELECT count(*) FROM rockdev.detector_job_status_events),
      'jobPublications', (SELECT count(*) FROM rockdev.detector_job_publications)
    ),
    'candidateIdSetSha256', encode(public.digest(convert_to(coalesce((
      SELECT string_agg(candidate.id::text, ',' ORDER BY candidate.id::text)
      FROM rockdev.detector_candidates AS candidate
    ), ''), 'UTF8'), 'sha256'), 'hex'),
    'featureSetSha256', encode(public.digest(convert_to(coalesce((
      SELECT string_agg(feature.feature_sha256, ',' ORDER BY feature.candidate_id::text)
      FROM rockdev.detector_candidate_features AS feature
    ), ''), 'UTF8'), 'sha256'), 'hex'),
    'runs', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'runId', run.id,
        'mode', run.mode,
        'regionId', run.region_id,
        'sourceReleaseId', run.source_release_id,
        'mapCatalogVersion', run.map_catalog_version,
        'modelVersion', run.model_version,
        'detectorKind', run.detector_kind,
        'jobContractVersion', run.job_contract_version,
        'jobId', run.job_id,
        'manifestSha256', run.manifest_sha256,
        'generatedAt', run.generated_at,
        'importedAt', run.imported_at,
        'candidateCount', (
          SELECT count(*) FROM rockdev.detector_candidates AS candidate
          WHERE candidate.run_id = run.id
        )
      ) ORDER BY run.id::text)
      FROM rockdev.detector_runs AS run
    ), '[]'::jsonb)
  ) INTO manifest;
  manifest_sha256 := encode(public.digest(
    convert_to(rockdev.canonical_json(manifest), 'UTF8'), 'sha256'
  ), 'hex');

  INSERT INTO rockdev.legacy_detector_epoch_retirements (
    id, candidate_epoch, run_count, candidate_count,
    retirement_manifest, retirement_manifest_sha256,
    reason, retired_by, retired_at
  ) VALUES (
    retirement_id, 1, actual_run_count, actual_candidate_count,
    manifest, manifest_sha256, btrim(p_reason), p_retired_by, retirement_time
  );

  INSERT INTO rockdev.audit_events (
    actor_user_id, action, target_type, target_id, detail, occurred_at
  ) VALUES (
    p_retired_by, 'rockdev.detector.legacy_epoch.retired',
    'rockdev.detector_candidate_epoch', '1',
    jsonb_build_object(
      'retirementId', retirement_id,
      'runCount', actual_run_count,
      'candidateCount', actual_candidate_count,
      'retirementManifestSha256', manifest_sha256,
      'reason', btrim(p_reason)
    ),
    retirement_time
  );
  INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
  VALUES (
    'rockdev.detector.legacy_epoch.retired', retirement_id,
    jsonb_build_object(
      'retirementId', retirement_id,
      'candidateEpoch', 1,
      'runCount', actual_run_count,
      'candidateCount', actual_candidate_count,
      'retirementManifestSha256', manifest_sha256
    )
  );
  RETURN retirement_id;
END;
$$;

CREATE FUNCTION rockdev.reject_legacy_detector_write_after_retirement()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM rockdev.legacy_detector_epoch_retirements
    WHERE candidate_epoch = 1
  ) THEN
    RAISE EXCEPTION 'legacy detector candidate epoch 1 is retired and read-only';
  END IF;
  RETURN NEW;
END;
$$;

DO $legacy_write_guards$
DECLARE
  table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'detector_runs', 'detector_activations', 'detector_candidates',
    'detector_candidate_events', 'detector_feature_batches',
    'detector_candidate_features', 'detector_candidate_reviews',
    'detector_candidate_adjudications', 'detector_resolved_labels',
    'detector_field_negative_suppressions', 'detector_field_confirmations',
    'detector_label_corrections', 'detector_training_snapshots',
    'detector_training_snapshot_items', 'detector_training_receipts',
    'detector_training_events', 'detector_job_status_events',
    'detector_job_publications'
  ]
  LOOP
    EXECUTE format(
      'CREATE TRIGGER rockdev_%s_epoch_guard BEFORE INSERT ON rockdev.%I '
      || 'FOR EACH ROW EXECUTE FUNCTION rockdev.reject_legacy_detector_write_after_retirement()',
      table_name, table_name
    );
  END LOOP;
END;
$legacy_write_guards$;

CREATE TRIGGER rockdev_legacy_detector_epoch_retirements_immutable
BEFORE UPDATE OR DELETE ON rockdev.legacy_detector_epoch_retirements
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER rockdev_legacy_detector_epoch_retirements_reject_truncate
BEFORE TRUNCATE ON rockdev.legacy_detector_epoch_retirements
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

REVOKE ALL ON FUNCTION
  rockdev.retire_legacy_detector_epoch(integer, integer, uuid, text),
  rockdev.reject_legacy_detector_write_after_retirement()
FROM PUBLIC;

DO $conditional_grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_operator') THEN
    GRANT SELECT ON TABLE rockdev.legacy_detector_epoch_retirements TO rockdev_operator;
    GRANT EXECUTE ON FUNCTION
      rockdev.retire_legacy_detector_epoch(integer, integer, uuid, text)
    TO rockdev_operator;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'rockdev_api') THEN
    GRANT SELECT ON TABLE rockdev.legacy_detector_epoch_retirements TO rockdev_api;
  END IF;
END;
$conditional_grants$;
