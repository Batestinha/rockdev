-- Preparation only: no Area is enabled and no work is queued by this migration.
-- Tuning evidence is separate from compact-CNN snapshots and cannot confer CNN eligibility.
ALTER TABLE rockdev.detector_generation_profiles
  ALTER COLUMN created_by DROP NOT NULL,
  ADD COLUMN created_by_service text CHECK (created_by_service ~ '^[a-z][a-z0-9._-]{0,254}$'),
  ADD CONSTRAINT detector_profile_actor_exclusive CHECK ((created_by IS NULL) <> (created_by_service IS NULL));
CREATE UNIQUE INDEX detector_profile_service_mutation
  ON rockdev.detector_generation_profiles(created_by_service, mutation_id) WHERE created_by_service IS NOT NULL;
ALTER TABLE rockdev.detector_jobs_v4
  ALTER COLUMN queued_by DROP NOT NULL,
  ADD COLUMN queued_by_service text CHECK (queued_by_service ~ '^[a-z][a-z0-9._-]{0,254}$'),
  ADD CONSTRAINT detector_job_actor_exclusive CHECK ((queued_by IS NULL) <> (queued_by_service IS NULL));
CREATE UNIQUE INDEX detector_job_service_mutation
  ON rockdev.detector_jobs_v4(queued_by_service, mutation_id) WHERE queued_by_service IS NOT NULL;
ALTER TABLE rockdev.detector_generation_activations
  ALTER COLUMN activated_by DROP NOT NULL,
  ADD COLUMN activated_by_service text CHECK (activated_by_service ~ '^[a-z][a-z0-9._-]{0,254}$'),
  ADD CONSTRAINT detector_activation_actor_exclusive CHECK ((activated_by IS NULL) <> (activated_by_service IS NULL));
CREATE UNIQUE INDEX detector_activation_service_mutation
  ON rockdev.detector_generation_activations(activated_by_service, mutation_id) WHERE activated_by_service IS NOT NULL;

CREATE TABLE rockdev.detector_tuning_policies (
  id uuid PRIMARY KEY,
  area_place_id uuid NOT NULL REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  revision bigint NOT NULL CHECK (revision > 0),
  enabled boolean NOT NULL,
  mutation_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 2000),
  actor_user_id uuid,
  actor_service text CHECK (actor_service ~ '^[a-z][a-z0-9._-]{0,254}$'),
  manual_activation_id uuid UNIQUE REFERENCES rockdev.detector_generation_activations(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (area_place_id, revision), UNIQUE (actor_user_id, mutation_id), UNIQUE (actor_service, mutation_id),
  CHECK ((actor_user_id IS NULL) <> (actor_service IS NULL)),
  CHECK (manual_activation_id IS NULL OR NOT enabled)
);
CREATE VIEW rockdev.current_detector_tuning_policy AS
  SELECT DISTINCT ON (area_place_id) * FROM rockdev.detector_tuning_policies ORDER BY area_place_id, revision DESC;

-- The source reader indexes verified LAND_AOI / valid raster coverage before
-- readiness. Missing coverage never falls back to the Area's footprint.
CREATE TABLE rockdev.detector_tuning_source_coverage (
  source_registration_id uuid PRIMARY KEY REFERENCES rockdev.detector_source_registrations_v2(id) ON DELETE RESTRICT,
  source_artifact_digests jsonb NOT NULL CHECK (jsonb_typeof(source_artifact_digests) = 'object'),
  coverage_json jsonb NOT NULL CHECK (jsonb_typeof(coverage_json) = 'object' AND pg_column_size(coverage_json) <= 8388608),
  coverage geometry(MultiPolygon,3763) NOT NULL,
  reader_image_digest text NOT NULL CHECK (reader_image_digest ~ '^sha256:[a-f0-9]{64}$'),
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object' AND pg_column_size(receipt) <= 12582912),
  receipt_sha256 text NOT NULL UNIQUE CHECK (receipt_sha256 ~ '^[a-f0-9]{64}$'),
  actor_service text NOT NULL CHECK (actor_service ~ '^[a-z][a-z0-9._-]{0,254}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (ST_IsValid(coverage) AND NOT ST_IsEmpty(coverage) AND ST_NPoints(coverage) <= 100000),
  CHECK (ST_Equals(coverage, ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(coverage_json),3763)))),
  CHECK (receipt_sha256 = encode(public.digest(convert_to(rockdev.canonical_json(receipt),'UTF8'),'sha256'),'hex'))
);

CREATE TABLE rockdev.detector_tuning_snapshots (
  id uuid PRIMARY KEY,
  area_place_id uuid NOT NULL REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  policy_id uuid NOT NULL REFERENCES rockdev.detector_tuning_policies(id) ON DELETE RESTRICT,
  area_binding_id uuid NOT NULL REFERENCES rockdev.detector_area_bindings(id) ON DELETE RESTRICT,
  source_registration_id uuid NOT NULL REFERENCES rockdev.detector_tuning_source_coverage(source_registration_id) ON DELETE RESTRICT,
  incumbent_profile_id uuid NOT NULL REFERENCES rockdev.detector_generation_profiles(id) ON DELETE RESTRICT,
  activation_id uuid NOT NULL REFERENCES rockdev.detector_generation_activations(id) ON DELETE RESTRICT,
  cutoff_at timestamptz NOT NULL,
  basis jsonb NOT NULL CHECK (jsonb_typeof(basis) = 'object'),
  basis_sha256 text NOT NULL CHECK (basis_sha256 ~ '^[a-f0-9]{64}$'),
  evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object' AND pg_column_size(snapshot) <= 16777216),
  snapshot_sha256 text NOT NULL UNIQUE CHECK (snapshot_sha256 ~ '^[a-f0-9]{64}$'),
  optimizer_version text NOT NULL CHECK (optimizer_version = 'CLIFF_TOE_NSGA2_V1'),
  image_digest text NOT NULL CHECK (image_digest ~ '^sha256:[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (cutoff_at <= created_at),
  CHECK (basis_sha256 = encode(public.digest(convert_to(rockdev.canonical_json(basis),'UTF8'),'sha256'),'hex')),
  CHECK (snapshot_sha256 = encode(public.digest(convert_to(rockdev.canonical_json(snapshot),'UTF8'),'sha256'),'hex'))
);
CREATE TABLE rockdev.detector_tuning_snapshot_items (
  snapshot_id uuid NOT NULL REFERENCES rockdev.detector_tuning_snapshots(id) ON DELETE RESTRICT,
  evidence_id text NOT NULL CHECK (length(evidence_id) BETWEEN 1 AND 200),
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 0 AND 9999),
  label text NOT NULL CHECK (label IN ('POSITIVE','NEGATIVE')),
  partition text NOT NULL CHECK (partition IN ('TRAIN','HOLDOUT')),
  point geometry(Point,3763) NOT NULL,
  spatial_block text NOT NULL CHECK (spatial_block ~ '^-?[0-9]+:-?[0-9]+$'),
  locale_id uuid NOT NULL REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  item jsonb NOT NULL CHECK (jsonb_typeof(item) = 'object'),
  window_json jsonb NOT NULL CHECK (jsonb_typeof(window_json) = 'object' AND pg_column_size(window_json) <= 1048576),
  PRIMARY KEY (snapshot_id,evidence_id), UNIQUE(snapshot_id,ordinal)
);
CREATE INDEX detector_tuning_training_page ON rockdev.detector_tuning_snapshot_items(snapshot_id,partition,ordinal);
CREATE TABLE rockdev.detector_tuning_exclusions (
  snapshot_id uuid NOT NULL REFERENCES rockdev.detector_tuning_snapshots(id) ON DELETE RESTRICT,
  evidence_id text NOT NULL CHECK (length(evidence_id) BETWEEN 1 AND 200),
  exclusion jsonb NOT NULL CHECK (jsonb_typeof(exclusion) = 'object'),
  PRIMARY KEY(snapshot_id,evidence_id)
);

CREATE TABLE rockdev.detector_tuning_jobs (
  id uuid PRIMARY KEY,
  snapshot_id uuid NOT NULL UNIQUE REFERENCES rockdev.detector_tuning_snapshots(id) ON DELETE RESTRICT,
  claim_mutation_id uuid NOT NULL UNIQUE,
  actor_service text NOT NULL CHECK (actor_service = 'rockdev.detector-tuning'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.detector_tuning_job_events (
  id uuid PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES rockdev.detector_tuning_jobs(id) ON DELETE RESTRICT,
  revision bigint NOT NULL CHECK (revision > 0),
  previous_event_id uuid REFERENCES rockdev.detector_tuning_job_events(id) ON DELETE RESTRICT,
  state text NOT NULL CHECK (state IN ('RUNNING','VALIDATING','NO_CHANGE','ACTIVATED','REJECTED','STALE','FAILED')),
  claim_id uuid NOT NULL,
  lease_until timestamptz NOT NULL,
  detail jsonb NOT NULL CHECK (jsonb_typeof(detail) = 'object' AND pg_column_size(detail) <= 16384),
  actor_service text NOT NULL CHECK (actor_service = 'rockdev.detector-tuning'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(job_id,revision), CHECK ((previous_event_id IS NULL) = (revision = 1))
);
CREATE VIEW rockdev.current_detector_tuning_job_state AS
  SELECT DISTINCT ON (job_id) * FROM rockdev.detector_tuning_job_events ORDER BY job_id,revision DESC;
CREATE TABLE rockdev.detector_tuning_search_receipts (
  job_id uuid PRIMARY KEY REFERENCES rockdev.detector_tuning_jobs(id) ON DELETE RESTRICT,
  outcome text NOT NULL CHECK (outcome IN ('NO_CHANGE','CHALLENGER','FAILED')),
  canonical_receipt text NOT NULL CHECK (octet_length(canonical_receipt) <= 16777216),
  receipt_sha256 text NOT NULL UNIQUE CHECK (receipt_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (canonical_receipt = rockdev.canonical_json(canonical_receipt::jsonb)),
  CHECK (receipt_sha256 = encode(public.digest(convert_to(
    rockdev.canonical_json(canonical_receipt::jsonb - 'receiptSha256'),'UTF8'),'sha256'),'hex')),
  CHECK ((canonical_receipt::jsonb)->>'receiptSha256' = receipt_sha256),
  CHECK ((canonical_receipt::jsonb)->>'outcome' = outcome)
);
CREATE TABLE rockdev.detector_tuning_trial_receipts (
  job_id uuid NOT NULL REFERENCES rockdev.detector_tuning_search_receipts(job_id) ON DELETE RESTRICT,
  trial_index integer NOT NULL CHECK (trial_index BETWEEN 0 AND 63),
  configuration_sha256 text NOT NULL CHECK (configuration_sha256 ~ '^[a-f0-9]{64}$'),
  trial jsonb NOT NULL CHECK (jsonb_typeof(trial) = 'object'),
  PRIMARY KEY(job_id,trial_index), UNIQUE(job_id,configuration_sha256),
  CHECK (rockdev.detector_generation_configuration_valid(trial->'configuration')),
  CHECK (configuration_sha256 = encode(public.digest(convert_to(rockdev.canonical_json(trial->'configuration'),'UTF8'),'sha256'),'hex'))
);
CREATE TABLE rockdev.detector_tuning_selected_configurations (
  job_id uuid PRIMARY KEY REFERENCES rockdev.detector_tuning_jobs(id) ON DELETE RESTRICT,
  trial_index integer NOT NULL,
  configuration_sha256 text NOT NULL CHECK (configuration_sha256 ~ '^[a-f0-9]{64}$'),
  FOREIGN KEY(job_id,trial_index) REFERENCES rockdev.detector_tuning_trial_receipts(job_id,trial_index) ON DELETE RESTRICT,
  FOREIGN KEY(job_id,configuration_sha256) REFERENCES rockdev.detector_tuning_trial_receipts(job_id,configuration_sha256) ON DELETE RESTRICT
);
CREATE TABLE rockdev.detector_tuning_profile_associations (
  job_id uuid PRIMARY KEY REFERENCES rockdev.detector_tuning_selected_configurations(job_id) ON DELETE RESTRICT,
  profile_id uuid NOT NULL REFERENCES rockdev.detector_generation_profiles(id) ON DELETE RESTRICT,
  reused boolean NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.detector_tuning_paired_validations (
  id uuid PRIMARY KEY,
  job_id uuid NOT NULL UNIQUE REFERENCES rockdev.detector_tuning_profile_associations(job_id) ON DELETE RESTRICT,
  incumbent_job_id uuid NOT NULL UNIQUE REFERENCES rockdev.detector_jobs_v4(id) ON DELETE RESTRICT,
  challenger_job_id uuid NOT NULL UNIQUE REFERENCES rockdev.detector_jobs_v4(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (incumbent_job_id <> challenger_job_id)
);
CREATE TABLE rockdev.detector_tuning_validation_receipts (
  paired_validation_id uuid PRIMARY KEY REFERENCES rockdev.detector_tuning_paired_validations(id) ON DELETE RESTRICT,
  incumbent_run_id uuid REFERENCES rockdev.detector_runs_v4(id) ON DELETE RESTRICT,
  challenger_run_id uuid REFERENCES rockdev.detector_runs_v4(id) ON DELETE RESTRICT,
  passed boolean NOT NULL,
  validation jsonb NOT NULL CHECK (jsonb_typeof(validation) = 'object' AND pg_column_size(validation) <= 16777216),
  validation_sha256 text NOT NULL UNIQUE CHECK (validation_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (NOT passed OR (incumbent_run_id IS NOT NULL AND challenger_run_id IS NOT NULL)),
  CHECK (validation_sha256 = encode(public.digest(convert_to(rockdev.canonical_json(validation),'UTF8'),'sha256'),'hex')),
  CHECK (validation->'passed' = to_jsonb(passed))
);
CREATE TABLE rockdev.detector_tuning_decisions (
  id uuid PRIMARY KEY,
  job_id uuid NOT NULL UNIQUE REFERENCES rockdev.detector_tuning_jobs(id) ON DELETE RESTRICT,
  outcome text NOT NULL CHECK (outcome IN ('NO_CHANGE','ACTIVATED','REJECTED','STALE','FAILED')),
  paired_validation_id uuid REFERENCES rockdev.detector_tuning_validation_receipts(paired_validation_id) ON DELETE RESTRICT,
  activation_id uuid UNIQUE REFERENCES rockdev.detector_generation_activations(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  detail jsonb NOT NULL CHECK (jsonb_typeof(detail) = 'object' AND pg_column_size(detail) <= 65536),
  actor_service text NOT NULL CHECK (actor_service = 'rockdev.detector-tuning'),
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((outcome = 'ACTIVATED') = (activation_id IS NOT NULL)),
  CHECK (outcome <> 'ACTIVATED' OR paired_validation_id IS NOT NULL)
);
ALTER TABLE rockdev.detector_generation_activations ADD COLUMN tuning_decision_id uuid UNIQUE
  REFERENCES rockdev.detector_tuning_decisions(id) ON DELETE RESTRICT;
ALTER TABLE rockdev.detector_generation_activations ADD CONSTRAINT detector_tuning_activation_shape CHECK (
  (activated_by_service IS NULL AND tuning_decision_id IS NULL) OR
  (activated_by_service = 'rockdev.detector-tuning' AND tuning_decision_id IS NOT NULL
    AND shadow_comparison_id IS NOT NULL AND NOT acknowledged_no_shadow_comparison)
);
CREATE TABLE rockdev.detector_tuning_audit (
  id uuid PRIMARY KEY,
  actor_user_id uuid,
  actor_service text CHECK (actor_service ~ '^[a-z][a-z0-9._-]{0,254}$'),
  action text NOT NULL CHECK (action ~ '^detector\.tuning\.[a-z0-9._-]+$'),
  target_id uuid NOT NULL,
  detail jsonb NOT NULL CHECK (jsonb_typeof(detail) = 'object' AND pg_column_size(detail) <= 65536),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((actor_user_id IS NULL) <> (actor_service IS NULL))
);
CREATE TABLE rockdev.detector_tuning_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE REFERENCES rockdev.detector_tuning_audit(id) ON DELETE RESTRICT,
  aggregate_id uuid NOT NULL,
  event_kind text NOT NULL CHECK (event_kind ~ '^detector\.tuning\.[a-z0-9._-]+$'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND pg_column_size(payload) <= 65536),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION rockdev.validate_detector_tuning_policy() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,rockdev AS $$
DECLARE current_revision bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:detector-generation-activation:' || NEW.area_place_id::text,0));
  SELECT revision INTO current_revision FROM rockdev.current_detector_tuning_policy WHERE area_place_id=NEW.area_place_id;
  IF NEW.revision <> coalesce(current_revision,0)+1 THEN RAISE EXCEPTION 'tuning policy revision is stale'; END IF;
  IF NOT EXISTS (SELECT 1 FROM rockdev.development_place_containers WHERE id=NEW.area_place_id AND kind='AREA') THEN
    RAISE EXCEPTION 'tuning policy requires an Area';
  END IF;
  IF NEW.enabled AND (NOT EXISTS (SELECT 1 FROM rockdev.active_client_retirements WHERE client_epoch=2)
    OR rockdev.v2_place_has_blocked_ancestor(NEW.area_place_id)) THEN
    RAISE EXCEPTION 'tuning enablement requires the completed cutoff and current Area ancestry';
  END IF;
  IF NEW.manual_activation_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM rockdev.detector_generation_activations a JOIN rockdev.detector_area_bindings b ON b.id=a.area_binding_id
    WHERE a.id=NEW.manual_activation_id AND b.area_place_id=NEW.area_place_id AND a.activated_by=NEW.actor_user_id
  ) THEN RAISE EXCEPTION 'tuning pause must bind its manual activation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER detector_tuning_policy_valid BEFORE INSERT ON rockdev.detector_tuning_policies
  FOR EACH ROW EXECUTE FUNCTION rockdev.validate_detector_tuning_policy();

CREATE FUNCTION rockdev.validate_detector_tuning_coverage() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog,rockdev AS $$
DECLARE expected_artifacts jsonb; artifact_count integer; expected_work jsonb;
BEGIN
  SELECT jsonb_object_agg(kind::text,sha256),count(*) INTO expected_artifacts,artifact_count
    FROM rockdev.detector_source_artifacts_v2 WHERE source_registration_id=NEW.source_registration_id;
  SELECT jsonb_build_object('sourceRegistrationId',r.id,'sourceReleaseId',b.source_release_id,
    'imageDigest',NEW.reader_image_digest,'artifacts',(SELECT jsonb_agg(jsonb_build_object(
      'kind',a.kind::text,'fileName',a.file_name,'objectKey',a.object_key,'sha256',a.sha256,'byteSize',a.byte_size)
      ORDER BY a.kind::text COLLATE "C") FROM rockdev.detector_source_artifacts_v2 a WHERE a.source_registration_id=r.id))
    INTO expected_work FROM rockdev.detector_source_registrations_v2 r
    JOIN rockdev.detector_area_bindings b ON b.id=r.area_binding_id WHERE r.id=NEW.source_registration_id;
  IF artifact_count<>4 OR NEW.source_artifact_digests IS DISTINCT FROM expected_artifacts
    OR NEW.receipt->>'sourceRegistrationId' IS DISTINCT FROM NEW.source_registration_id::text
    OR NEW.receipt->'sourceArtifactDigests' IS DISTINCT FROM expected_artifacts
    OR NEW.receipt->'coverage' IS DISTINCT FROM NEW.coverage_json
    OR NEW.receipt->>'readerImageDigest' IS DISTINCT FROM NEW.reader_image_digest
    OR NEW.receipt->>'contract' IS DISTINCT FROM 'topomare.rockdev.detector-tuning-coverage.v1'
    OR NEW.receipt->'schemaVersion' IS DISTINCT FROM '1'::jsonb
    OR NEW.receipt->>'sourceWorkSha256' IS DISTINCT FROM
      encode(public.digest(convert_to(rockdev.canonical_json(expected_work),'UTF8'),'sha256'),'hex')
    OR (NEW.receipt - ARRAY['schemaVersion','contract','sourceRegistrationId','sourceArtifactDigests',
      'sourceWorkSha256','coverage','readerImageDigest']) <> '{}'::jsonb
    OR NOT EXISTS(SELECT 1 FROM rockdev.detector_source_registrations_v2 WHERE id=NEW.source_registration_id AND approved_at IS NOT NULL) THEN
    RAISE EXCEPTION 'tuning coverage must bind the exact approved artifacts and reader receipt';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER detector_tuning_coverage_valid BEFORE INSERT ON rockdev.detector_tuning_source_coverage
  FOR EACH ROW EXECUTE FUNCTION rockdev.validate_detector_tuning_coverage();

CREATE FUNCTION rockdev.validate_detector_tuning_event() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog,rockdev AS $$
DECLARE previous rockdev.detector_tuning_job_events;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:detector-tuning-job:' || NEW.job_id::text,0));
  SELECT * INTO previous FROM rockdev.current_detector_tuning_job_state WHERE job_id=NEW.job_id;
  IF NEW.previous_event_id IS DISTINCT FROM previous.id OR NEW.revision <> coalesce(previous.revision,0)+1
    OR (previous.id IS NULL AND NEW.state <> 'RUNNING')
    OR previous.state IN ('NO_CHANGE','ACTIVATED','REJECTED','STALE','FAILED')
    OR (previous.state='VALIDATING' AND NEW.state='RUNNING')
    OR (previous.claim_id IS DISTINCT FROM NEW.claim_id AND previous.lease_until>clock_timestamp()) THEN
    RAISE EXCEPTION 'tuning job transition or lease predecessor is stale';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER detector_tuning_event_valid BEFORE INSERT ON rockdev.detector_tuning_job_events
  FOR EACH ROW EXECUTE FUNCTION rockdev.validate_detector_tuning_event();

CREATE FUNCTION rockdev.guard_detector_tuning_activation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,rockdev AS $$
DECLARE area_id uuid; current_revision bigint; policy rockdev.detector_tuning_policies; binding record;
BEGIN
  SELECT area_place_id INTO area_id FROM rockdev.detector_area_bindings WHERE id=NEW.area_binding_id;
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:detector-generation-activation:' || area_id::text,0));
  SELECT max(a.activation_revision) INTO current_revision FROM rockdev.detector_generation_activations a
    JOIN rockdev.detector_area_bindings b ON b.id=a.area_binding_id WHERE b.area_place_id=area_id;
  IF NEW.activation_revision <> coalesce(current_revision,0)+1 THEN RAISE EXCEPTION 'generation activation CAS is stale'; END IF;
  IF NEW.activated_by_service IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO policy FROM rockdev.current_detector_tuning_policy WHERE area_place_id=area_id;
  SELECT s.policy_id,s.incumbent_profile_id,s.area_binding_id,s.source_registration_id,s.activation_id,
    association.profile_id,v.passed,d.activation_id AS decision_activation_id,d.outcome,pair.challenger_job_id,
    v.challenger_run_id,validation
    INTO binding FROM rockdev.detector_tuning_decisions d
    JOIN rockdev.detector_tuning_jobs j ON j.id=d.job_id
    JOIN rockdev.detector_tuning_snapshots s ON s.id=j.snapshot_id
    JOIN rockdev.detector_tuning_profile_associations association ON association.job_id=j.id
    JOIN rockdev.detector_tuning_paired_validations pair ON pair.job_id=j.id AND pair.id=d.paired_validation_id
    JOIN rockdev.detector_tuning_validation_receipts v ON v.paired_validation_id=pair.id
    WHERE d.id=NEW.tuning_decision_id;
  IF NOT FOUND OR NOT coalesce(policy.enabled,false) OR binding.policy_id<>policy.id OR NOT binding.passed
    OR binding.outcome<>'ACTIVATED' OR binding.decision_activation_id<>NEW.id
    OR binding.profile_id<>NEW.profile_id OR binding.area_binding_id<>NEW.area_binding_id
    OR NEW.previous_profile_id IS DISTINCT FROM binding.incumbent_profile_id
    OR NOT EXISTS (SELECT 1 FROM rockdev.detector_generation_activations
      WHERE id=binding.activation_id AND activation_revision=coalesce(current_revision,0))
    OR NOT EXISTS (SELECT 1 FROM rockdev.detector_generation_shadow_comparisons
      WHERE id=NEW.shadow_comparison_id AND profile_id=NEW.profile_id AND shadow_run_id=binding.challenger_run_id)
    OR NOT EXISTS (SELECT 1 FROM rockdev.detector_generation_profiles
      WHERE id=NEW.profile_id AND configuration_sha256=NEW.profile_digest
        AND source_registration_id=binding.source_registration_id)
    OR rockdev.v2_place_has_blocked_ancestor(area_id)
    OR NOT EXISTS (SELECT 1 FROM rockdev.detector_area_bindings b JOIN rockdev.development_place_containers area ON area.id=b.area_place_id
      WHERE b.id=NEW.area_binding_id AND b.area_geometry_revision=area.geometry_revision)
    OR (binding.validation#>>'{metrics,confidence,lowerBound95}')::double precision IS NULL
    OR (binding.validation#>>'{metrics,confidence,lowerBound95}')::double precision<=0 THEN
    RAISE EXCEPTION 'automatic tuning activation requires the current paired validation and policy';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER detector_tuning_activation_guard BEFORE INSERT ON rockdev.detector_generation_activations
  FOR EACH ROW EXECUTE FUNCTION rockdev.guard_detector_tuning_activation();

CREATE FUNCTION rockdev.pause_detector_tuning_after_manual_activation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,rockdev AS $$
DECLARE area_id uuid; current_revision bigint; policy_id uuid; event_id uuid; detail jsonb;
BEGIN
  IF NEW.activated_by IS NULL THEN RETURN NEW; END IF;
  SELECT area_place_id INTO area_id FROM rockdev.detector_area_bindings WHERE id=NEW.area_binding_id;
  SELECT revision INTO current_revision FROM rockdev.current_detector_tuning_policy WHERE area_place_id=area_id;
  policy_id:=gen_random_uuid(); event_id:=gen_random_uuid();
  detail:=jsonb_build_object('activationId',NEW.id,'policyId',policy_id,'areaPlaceId',area_id,'revision',coalesce(current_revision,0)+1);
  INSERT INTO rockdev.detector_tuning_policies(id,area_place_id,revision,enabled,mutation_id,request_sha256,reason,actor_user_id,manual_activation_id)
    VALUES(policy_id,area_id,coalesce(current_revision,0)+1,false,NEW.id,
      encode(public.digest(convert_to(rockdev.canonical_json(detail),'UTF8'),'sha256'),'hex'),
      'Manual generation profile activation',NEW.activated_by,NEW.id);
  INSERT INTO rockdev.detector_tuning_audit(id,actor_user_id,action,target_id,detail)
    VALUES(event_id,NEW.activated_by,'detector.tuning.manual_activation_paused',area_id,detail);
  INSERT INTO rockdev.detector_tuning_outbox(event_id,aggregate_id,event_kind,payload)
    VALUES(event_id,area_id,'detector.tuning.manual_activation_paused',detail);
  RETURN NEW;
END $$;
CREATE TRIGGER detector_tuning_manual_pause AFTER INSERT ON rockdev.detector_generation_activations
  FOR EACH ROW EXECUTE FUNCTION rockdev.pause_detector_tuning_after_manual_activation();

REVOKE ALL ON FUNCTION rockdev.validate_detector_tuning_policy(),rockdev.validate_detector_tuning_event(),
  rockdev.validate_detector_tuning_coverage(),rockdev.guard_detector_tuning_activation(),rockdev.pause_detector_tuning_after_manual_activation() FROM PUBLIC;
DO $immutable$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['detector_tuning_policies','detector_tuning_source_coverage',
    'detector_tuning_snapshots','detector_tuning_snapshot_items','detector_tuning_exclusions','detector_tuning_jobs',
    'detector_tuning_job_events','detector_tuning_search_receipts','detector_tuning_trial_receipts',
    'detector_tuning_selected_configurations','detector_tuning_profile_associations','detector_tuning_paired_validations',
    'detector_tuning_validation_receipts','detector_tuning_decisions','detector_tuning_audit','detector_tuning_outbox'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change()',table_name||'_immutable',table_name);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change()',table_name||'_reject_truncate',table_name);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
      EXECUTE format('GRANT SELECT,INSERT ON rockdev.%I TO rockdev_api',table_name);
    END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT ON rockdev.current_detector_tuning_policy,rockdev.current_detector_tuning_job_state TO rockdev_api;
    GRANT USAGE,SELECT ON SEQUENCE rockdev.detector_tuning_outbox_id_seq TO rockdev_api;
  END IF;
END $immutable$;
-- No database role, password or grants are created for the HTTP-only tuner.
