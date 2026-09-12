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
CREATE INDEX detector_tuning_claim_history ON rockdev.detector_tuning_job_events(claim_id,job_id,revision);
CREATE TABLE rockdev.detector_tuning_receipt_attempts (
  job_id uuid NOT NULL REFERENCES rockdev.detector_tuning_jobs(id) ON DELETE RESTRICT,
  claim_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('NO_CHANGE','CHALLENGER','FAILED')),
  canonical_receipt text NOT NULL CHECK (octet_length(canonical_receipt) <= 16777216),
  receipt_sha256 text NOT NULL CHECK (receipt_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(job_id,claim_id), UNIQUE(job_id,claim_id,receipt_sha256,outcome),
  CHECK (canonical_receipt = rockdev.canonical_json(canonical_receipt::jsonb)),
  CHECK (receipt_sha256 = encode(public.digest(convert_to(
    rockdev.canonical_json(canonical_receipt::jsonb - 'receiptSha256'),'UTF8'),'sha256'),'hex')),
  CHECK ((canonical_receipt::jsonb)->>'receiptSha256' = receipt_sha256),
  CHECK ((canonical_receipt::jsonb)->>'outcome' = outcome)
);
CREATE TABLE rockdev.detector_tuning_search_receipts (
  job_id uuid PRIMARY KEY REFERENCES rockdev.detector_tuning_jobs(id) ON DELETE RESTRICT,
  claim_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('NO_CHANGE','CHALLENGER','FAILED')),
  receipt_sha256 text NOT NULL UNIQUE CHECK (receipt_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY(job_id,claim_id,receipt_sha256,outcome)
    REFERENCES rockdev.detector_tuning_receipt_attempts(job_id,claim_id,receipt_sha256,outcome) ON DELETE RESTRICT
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

CREATE FUNCTION rockdev.validate_detector_tuning_snapshot() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog,rockdev AS $$
DECLARE expected_hierarchy jsonb; expected_artifacts jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:detector-generation-activation:'||NEW.area_place_id::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:detector-tuning-snapshot:'||NEW.id::text,0));
  WITH RECURSIVE descendants AS (
    SELECT id,parent_id FROM rockdev.development_place_containers WHERE id=NEW.area_place_id
    UNION ALL SELECT p.id,p.parent_id FROM rockdev.development_place_containers p JOIN descendants d ON p.parent_id=d.id
  ), ancestors AS (
    SELECT id,parent_id FROM rockdev.development_place_containers WHERE id=NEW.area_place_id
    UNION ALL SELECT p.id,p.parent_id FROM rockdev.development_place_containers p JOIN ancestors a ON p.id=a.parent_id
  ) SELECT jsonb_agg(jsonb_build_object('id',p.id,'parentId',p.parent_id,'kind',p.kind,'depth',p.depth,
      'aggregateRevision',p.aggregate_revision,'geometryRevision',p.geometry_revision,'lifecycle',p.lifecycle,
      'tombstoned',p.tombstoned_at IS NOT NULL) ORDER BY p.id)
    INTO expected_hierarchy FROM rockdev.development_place_containers p WHERE p.id IN(SELECT id FROM descendants UNION SELECT id FROM ancestors);
  SELECT jsonb_agg(jsonb_build_object('kind',a.kind::text,'fileName',a.file_name,'objectKey',a.object_key,
    'sha256',a.sha256,'byteSize',a.byte_size) ORDER BY a.kind::text COLLATE "C") INTO expected_artifacts
    FROM rockdev.detector_source_artifacts_v2 a WHERE a.source_registration_id=NEW.source_registration_id;
  IF NOT EXISTS(SELECT 1 FROM rockdev.active_client_retirements WHERE client_epoch=2)
    OR NOT EXISTS(SELECT 1 FROM rockdev.current_detector_tuning_policy WHERE id=NEW.policy_id AND enabled AND area_place_id=NEW.area_place_id)
    OR NEW.snapshot->'schemaVersion' IS DISTINCT FROM '1'::jsonb
    OR NEW.snapshot->>'contract' IS DISTINCT FROM 'topomare.rockdev.detector-tuning-snapshot.v1'
    OR NEW.snapshot->'basis' IS DISTINCT FROM NEW.basis OR NEW.snapshot->>'basisSha256' IS DISTINCT FROM NEW.basis_sha256
    OR (NEW.snapshot->>'cutoffAt')::timestamptz IS DISTINCT FROM NEW.cutoff_at
    OR NEW.snapshot->>'imageDigest' IS DISTINCT FROM NEW.image_digest
    OR NEW.snapshot->>'optimizerVersion' IS DISTINCT FROM NEW.optimizer_version
    OR NEW.basis->>'areaId' IS DISTINCT FROM NEW.area_place_id::text
    OR NEW.basis->>'policyId' IS DISTINCT FROM NEW.policy_id::text
    OR NEW.basis->>'areaBindingId' IS DISTINCT FROM NEW.area_binding_id::text
    OR NEW.basis->>'sourceRegistrationId' IS DISTINCT FROM NEW.source_registration_id::text
    OR NEW.basis->>'incumbentProfileId' IS DISTINCT FROM NEW.incumbent_profile_id::text
    OR NEW.basis->>'activationId' IS DISTINCT FROM NEW.activation_id::text
    OR NEW.basis->'hierarchy' IS DISTINCT FROM expected_hierarchy
    OR NEW.snapshot->'evidence'->'hierarchy' IS DISTINCT FROM expected_hierarchy
    OR NEW.snapshot->'evidence'->>'evidenceSha256' IS DISTINCT FROM NEW.evidence_sha256
    OR NEW.evidence_sha256 IS DISTINCT FROM encode(public.digest(convert_to(rockdev.canonical_json(
      (NEW.snapshot->'evidence')-'readiness'-'evidenceSha256'),'UTF8'),'sha256'),'hex')
    OR NEW.snapshot->'sourceWork'->'artifacts' IS DISTINCT FROM expected_artifacts
    OR NEW.snapshot->'sourceWork'->>'sourceRegistrationId' IS DISTINCT FROM NEW.source_registration_id::text
    OR NEW.snapshot->'sourceWork'->>'imageDigest' IS DISTINCT FROM NEW.image_digest
    OR NEW.snapshot->'sourceWork'->>'sourceWorkSha256' IS DISTINCT FROM encode(public.digest(convert_to(
      rockdev.canonical_json((NEW.snapshot->'sourceWork')-'sourceWorkSha256'),'UTF8'),'sha256'),'hex')
    OR NOT EXISTS(SELECT 1 FROM rockdev.detector_generation_activations a
      JOIN rockdev.detector_generation_profiles p ON p.id=a.profile_id AND p.id=NEW.incumbent_profile_id
      JOIN rockdev.detector_area_bindings b ON b.id=p.area_binding_id AND b.id=NEW.area_binding_id AND b.id=a.area_binding_id
      JOIN rockdev.development_place_containers area ON area.id=b.area_place_id AND area.geometry_revision=b.area_geometry_revision
      JOIN rockdev.detector_tuning_source_coverage coverage ON coverage.source_registration_id=p.source_registration_id
      JOIN rockdev.detector_source_registrations_v2 source ON source.id=coverage.source_registration_id AND source.area_binding_id=b.id AND source.approved_at IS NOT NULL
      WHERE a.id=NEW.activation_id AND b.area_place_id=NEW.area_place_id AND coverage.source_registration_id=NEW.source_registration_id
        AND NOT rockdev.v2_place_has_blocked_ancestor(area.id)
        AND a.activation_revision=(SELECT max(current.activation_revision) FROM rockdev.detector_generation_activations current
          JOIN rockdev.detector_area_bindings cb ON cb.id=current.area_binding_id WHERE cb.area_place_id=NEW.area_place_id)
        AND NOT EXISTS(SELECT 1 FROM rockdev.detector_source_registrations_v2 newer JOIN rockdev.detector_area_bindings nb ON nb.id=newer.area_binding_id
          WHERE nb.area_place_id=NEW.area_place_id AND newer.approved_at IS NOT NULL AND (nb.bound_at,nb.id)>(b.bound_at,b.id))
        AND p.configuration=NEW.snapshot->'incumbent' AND p.configuration_sha256=NEW.basis->>'configurationSha256'
        AND a.profile_digest=p.configuration_sha256 AND to_jsonb(a.activation_revision)=NEW.basis->'activationRevision'
        AND to_jsonb(b.area_geometry_revision)=NEW.basis->'areaGeometryRevision'
        AND b.source_release_id::text=NEW.basis->>'sourceReleaseId' AND b.source_release_id::text=NEW.snapshot->'sourceWork'->>'sourceReleaseId'
        AND coverage.source_artifact_digests=NEW.basis->'sourceArtifactDigests' AND coverage.receipt_sha256=NEW.basis->>'coverageReceiptSha256'
        AND coverage.reader_image_digest=NEW.basis->>'readerImageDigest') THEN
    RAISE EXCEPTION 'tuning snapshot must freeze the current policy, hierarchy, activation and exact source';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER detector_tuning_snapshot_valid BEFORE INSERT ON rockdev.detector_tuning_snapshots
  FOR EACH ROW EXECUTE FUNCTION rockdev.validate_detector_tuning_snapshot();

CREATE FUNCTION rockdev.guard_detector_tuning_snapshot_child() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog,rockdev AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:detector-tuning-snapshot:'||NEW.snapshot_id::text,0));
  IF EXISTS(SELECT 1 FROM rockdev.detector_tuning_jobs WHERE snapshot_id=NEW.snapshot_id) THEN
    RAISE EXCEPTION 'claimed tuning snapshot items and exclusions are sealed';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER detector_tuning_items_sealed BEFORE INSERT ON rockdev.detector_tuning_snapshot_items
  FOR EACH ROW EXECUTE FUNCTION rockdev.guard_detector_tuning_snapshot_child();
CREATE TRIGGER detector_tuning_exclusions_sealed BEFORE INSERT ON rockdev.detector_tuning_exclusions
  FOR EACH ROW EXECUTE FUNCTION rockdev.guard_detector_tuning_snapshot_child();

CREATE FUNCTION rockdev.validate_detector_tuning_job() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog,rockdev AS $$
DECLARE area_id uuid;
BEGIN
  SELECT area_place_id INTO area_id FROM rockdev.detector_tuning_snapshots WHERE id=NEW.snapshot_id;
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:detector-generation-activation:'||area_id::text,0));
  IF EXISTS(SELECT 1 FROM rockdev.detector_tuning_jobs j JOIN rockdev.detector_tuning_snapshots s ON s.id=j.snapshot_id
    JOIN rockdev.current_detector_tuning_job_state state ON state.job_id=j.id
    WHERE s.area_place_id=area_id AND state.state IN ('RUNNING','VALIDATING')) THEN
    RAISE EXCEPTION 'an Area already has active tuning work';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER detector_tuning_job_valid BEFORE INSERT ON rockdev.detector_tuning_jobs
  FOR EACH ROW EXECUTE FUNCTION rockdev.validate_detector_tuning_job();

CREATE FUNCTION rockdev.require_complete_detector_tuning_snapshot() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog,rockdev AS $$
DECLARE items jsonb; exclusions jsonb; training jsonb; positives bigint; negatives bigint;
  train_positive bigint; train_negative bigint; hold_positive bigint; hold_negative bigint; hold_blocks bigint;
BEGIN
  SELECT coalesce(jsonb_agg(item ORDER BY evidence_id COLLATE "C"),'[]'::jsonb),count(*) FILTER(WHERE label='POSITIVE'),count(*) FILTER(WHERE label='NEGATIVE'),
    count(*) FILTER(WHERE partition='TRAIN' AND label='POSITIVE'),count(*) FILTER(WHERE partition='TRAIN' AND label='NEGATIVE'),
    count(*) FILTER(WHERE partition='HOLDOUT' AND label='POSITIVE'),count(*) FILTER(WHERE partition='HOLDOUT' AND label='NEGATIVE'),
    count(DISTINCT spatial_block) FILTER(WHERE partition='HOLDOUT')
    INTO items,positives,negatives,train_positive,train_negative,hold_positive,hold_negative,hold_blocks
    FROM rockdev.detector_tuning_snapshot_items WHERE snapshot_id=NEW.id;
  SELECT coalesce(jsonb_agg(exclusion ORDER BY evidence_id COLLATE "C"),'[]'::jsonb) INTO exclusions FROM rockdev.detector_tuning_exclusions WHERE snapshot_id=NEW.id;
  SELECT jsonb_agg(jsonb_build_object('ordinal',ordinal,'truth',jsonb_build_object('id',evidence_id,'label',label,
    'point',item->'point','localeId',locale_id,'block',spatial_block),'window',window_json) ORDER BY ordinal)
    INTO training FROM rockdev.detector_tuning_snapshot_items WHERE snapshot_id=NEW.id AND partition='TRAIN';
  IF items IS DISTINCT FROM NEW.snapshot->'evidence'->'items' OR exclusions IS DISTINCT FROM NEW.snapshot->'evidence'->'exclusions'
    OR positives+negatives<120 OR positives<30 OR negatives<30 OR train_positive<20 OR train_negative<20 OR hold_positive<10 OR hold_negative<10
    OR hold_blocks NOT BETWEEN 3 AND 2048 OR NEW.snapshot->'evidence'->'readiness'->'ready' IS DISTINCT FROM 'true'::jsonb
    OR (NEW.snapshot->>'trainingItemCount')::bigint IS DISTINCT FROM train_positive+train_negative
    OR NEW.snapshot->>'trainingSha256' IS DISTINCT FROM encode(public.digest(convert_to(rockdev.canonical_json(training),'UTF8'),'sha256'),'hex')
    OR EXISTS(SELECT 1 FROM rockdev.detector_tuning_snapshot_items i WHERE i.snapshot_id=NEW.id AND (
      i.item->>'id' IS DISTINCT FROM i.evidence_id OR i.item->>'label' IS DISTINCT FROM i.label
      OR i.item->>'partition' IS DISTINCT FROM i.partition OR i.item->>'localeId' IS DISTINCT FROM i.locale_id::text
      OR i.item->>'block' IS DISTINCT FROM i.spatial_block
      OR i.item->'point' IS DISTINCT FROM jsonb_build_array(public.ST_X(i.point),public.ST_Y(i.point))
      OR i.spatial_block IS DISTINCT FROM floor(public.ST_X(i.point)/2000)::text||':'||floor(public.ST_Y(i.point)/2000)::text
      OR (i.partition='HOLDOUT') IS DISTINCT FROM (('x'||left(encode(public.digest(convert_to(i.spatial_block,'UTF8'),'sha256'),'hex'),8))::bit(32)::bigint%3=2)
      OR (i.partition='TRAIN' AND i.ordinal>=train_positive+train_negative) OR (i.partition='HOLDOUT' AND i.ordinal<train_positive+train_negative)
      OR i.ordinal>=positives+negatives OR (i.partition='HOLDOUT' AND i.window_json<>'{}'::jsonb)
      OR (i.partition='TRAIN' AND NOT coalesce(public.ST_Equals(public.ST_SetSRID(public.ST_GeomFromGeoJSON(i.window_json),3763),
        (SELECT public.ST_Intersection(c.coverage,public.ST_MakeEnvelope(public.ST_X(i.point)-300,public.ST_Y(i.point)-300,
          public.ST_X(i.point)+300,public.ST_Y(i.point)+300,3763)) FROM rockdev.detector_tuning_source_coverage c WHERE c.source_registration_id=NEW.source_registration_id)),false))))
    OR NOT EXISTS(SELECT 1 FROM rockdev.detector_tuning_jobs j JOIN rockdev.current_detector_tuning_job_state state ON state.job_id=j.id
      WHERE j.snapshot_id=NEW.id AND state.state='RUNNING' AND state.claim_id=j.claim_mutation_id) THEN
    RAISE EXCEPTION 'tuning snapshot requires complete eligible partitions, clipped windows and an atomic claim';
  END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER detector_tuning_snapshot_complete AFTER INSERT ON rockdev.detector_tuning_snapshots
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rockdev.require_complete_detector_tuning_snapshot();

CREATE FUNCTION rockdev.validate_detector_tuning_event() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog,rockdev AS $$
DECLARE previous rockdev.detector_tuning_job_events;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:detector-tuning-claim:' || NEW.claim_id::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:detector-tuning-job:' || NEW.job_id::text,0));
  SELECT * INTO previous FROM rockdev.current_detector_tuning_job_state WHERE job_id=NEW.job_id;
  IF NEW.previous_event_id IS DISTINCT FROM previous.id OR NEW.revision <> coalesce(previous.revision,0)+1
    OR (previous.id IS NULL AND NEW.state <> 'RUNNING')
    OR previous.state IN ('NO_CHANGE','ACTIVATED','REJECTED','STALE','FAILED')
    OR (previous.state='VALIDATING' AND NEW.state='RUNNING')
    OR (previous.claim_id IS DISTINCT FROM NEW.claim_id AND previous.lease_until>clock_timestamp())
    OR NEW.lease_until<NEW.recorded_at OR NEW.lease_until>NEW.recorded_at+interval '5 minutes'
    OR EXISTS(SELECT 1 FROM rockdev.detector_tuning_job_events WHERE claim_id=NEW.claim_id AND job_id<>NEW.job_id) THEN
    RAISE EXCEPTION 'tuning job transition or lease predecessor is stale';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER detector_tuning_event_valid BEFORE INSERT ON rockdev.detector_tuning_job_events
  FOR EACH ROW EXECUTE FUNCTION rockdev.validate_detector_tuning_event();

CREATE FUNCTION rockdev.validate_detector_tuning_receipt_row() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog,rockdev AS $$
DECLARE frozen rockdev.detector_tuning_snapshots; current_state rockdev.detector_tuning_job_events; receipt jsonb;
BEGIN
  SELECT s.* INTO frozen FROM rockdev.detector_tuning_jobs j JOIN rockdev.detector_tuning_snapshots s ON s.id=j.snapshot_id WHERE j.id=NEW.job_id;
  IF TG_TABLE_NAME IN ('detector_tuning_receipt_attempts','detector_tuning_search_receipts') THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:detector-tuning-claim:'||NEW.claim_id::text,0));
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:detector-generation-activation:'||frozen.area_place_id::text,0));
  SELECT * INTO current_state FROM rockdev.current_detector_tuning_job_state WHERE job_id=NEW.job_id;
  IF TG_TABLE_NAME='detector_tuning_receipt_attempts' THEN
    receipt:=NEW.canonical_receipt::jsonb;
    IF NOT EXISTS(SELECT 1 FROM rockdev.detector_tuning_job_events WHERE job_id=NEW.job_id AND claim_id=NEW.claim_id)
      OR receipt->'schemaVersion' IS DISTINCT FROM '1'::jsonb
      OR receipt->>'contract' IS DISTINCT FROM 'topomare.rockdev.detector-tuning-search.v1'
      OR receipt->>'snapshotSha256' IS DISTINCT FROM frozen.snapshot_sha256
      OR receipt->>'imageDigest' IS DISTINCT FROM frozen.image_digest
      OR receipt->>'optimizerVersion' IS DISTINCT FROM frozen.optimizer_version
      OR receipt->>'seed' IS DISTINCT FROM encode(public.digest(convert_to(rockdev.canonical_json(jsonb_build_object(
        'optimizerVersion',frozen.optimizer_version,'snapshotSha256',frozen.snapshot_sha256)),'UTF8'),'sha256'),'hex')
      OR jsonb_typeof(receipt->'trials') IS DISTINCT FROM 'array'
      OR jsonb_array_length(receipt->'trials')>64
      OR (NEW.outcome<>'FAILED' AND jsonb_array_length(receipt->'trials')<>64) THEN
      RAISE EXCEPTION 'tuning receipt must bind an issued claim and its frozen search';
    END IF;
  ELSIF TG_TABLE_NAME='detector_tuning_search_receipts' THEN
    IF NEW.claim_id IS DISTINCT FROM current_state.claim_id
      OR NOT ((current_state.state='RUNNING' AND current_state.lease_until>clock_timestamp()) OR current_state.state IN ('STALE','FAILED','REJECTED')) THEN
      RAISE EXCEPTION 'tuning accepted receipt requires the current live claim or its terminal evidence';
    END IF;
  ELSE
    SELECT a.canonical_receipt::jsonb INTO receipt FROM rockdev.detector_tuning_search_receipts r
      JOIN rockdev.detector_tuning_receipt_attempts a ON a.job_id=r.job_id AND a.claim_id=r.claim_id WHERE r.job_id=NEW.job_id;
    IF TG_TABLE_NAME='detector_tuning_trial_receipts' THEN
      IF NEW.trial IS DISTINCT FROM receipt->'trials'->NEW.trial_index
        OR NEW.trial->>'configurationSha256' IS DISTINCT FROM NEW.configuration_sha256 THEN
        RAISE EXCEPTION 'tuning trial must equal the accepted receipt entry';
      END IF;
    ELSIF receipt->>'outcome'='FAILED' OR NEW.trial_index IS DISTINCT FROM (receipt->>'selectedIndex')::integer
      OR NEW.configuration_sha256 IS DISTINCT FROM receipt->'trials'->NEW.trial_index->>'configurationSha256' THEN
      RAISE EXCEPTION 'tuning selection must bind the accepted trial index and configuration';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER detector_tuning_attempt_valid BEFORE INSERT ON rockdev.detector_tuning_receipt_attempts
  FOR EACH ROW EXECUTE FUNCTION rockdev.validate_detector_tuning_receipt_row();
CREATE TRIGGER detector_tuning_receipt_valid BEFORE INSERT ON rockdev.detector_tuning_search_receipts
  FOR EACH ROW EXECUTE FUNCTION rockdev.validate_detector_tuning_receipt_row();
CREATE TRIGGER detector_tuning_trial_valid BEFORE INSERT ON rockdev.detector_tuning_trial_receipts
  FOR EACH ROW EXECUTE FUNCTION rockdev.validate_detector_tuning_receipt_row();
CREATE TRIGGER detector_tuning_selection_valid BEFORE INSERT ON rockdev.detector_tuning_selected_configurations
  FOR EACH ROW EXECUTE FUNCTION rockdev.validate_detector_tuning_receipt_row();

CREATE FUNCTION rockdev.require_complete_detector_tuning_receipt() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog,rockdev AS $$
DECLARE receipt jsonb; current_state text; selection rockdev.detector_tuning_selected_configurations;
BEGIN
  SELECT a.canonical_receipt::jsonb INTO receipt FROM rockdev.detector_tuning_receipt_attempts a WHERE a.job_id=NEW.job_id AND a.claim_id=NEW.claim_id;
  SELECT state INTO current_state FROM rockdev.current_detector_tuning_job_state WHERE job_id=NEW.job_id;
  SELECT * INTO selection FROM rockdev.detector_tuning_selected_configurations WHERE job_id=NEW.job_id;
  IF (SELECT count(*) FROM rockdev.detector_tuning_trial_receipts WHERE job_id=NEW.job_id)<>jsonb_array_length(receipt->'trials')
    OR (NEW.outcome='FAILED') IS DISTINCT FROM (selection.job_id IS NULL)
    OR current_state='RUNNING'
    OR (current_state='VALIDATING' AND (NEW.outcome<>'CHALLENGER'
      OR NOT EXISTS(SELECT 1 FROM rockdev.detector_tuning_paired_validations WHERE job_id=NEW.job_id)))
    OR (current_state<>'VALIDATING' AND NOT EXISTS(SELECT 1 FROM rockdev.detector_tuning_decisions WHERE job_id=NEW.job_id AND outcome=current_state)) THEN
    RAISE EXCEPTION 'tuning receipt requires all reported trials, its exact selection and an atomic cycle transition';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER detector_tuning_receipt_complete AFTER INSERT ON rockdev.detector_tuning_search_receipts
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rockdev.require_complete_detector_tuning_receipt();

CREATE FUNCTION rockdev.validate_detector_tuning_shadow_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog,rockdev AS $$
DECLARE frozen rockdev.detector_tuning_snapshots; selected jsonb; profile rockdev.detector_generation_profiles;
  incumbent rockdev.detector_jobs_v4; challenger rockdev.detector_jobs_v4; item rockdev.detector_jobs_v4; expected_job jsonb;
BEGIN
  SELECT s.* INTO frozen FROM rockdev.detector_tuning_jobs j JOIN rockdev.detector_tuning_snapshots s ON s.id=j.snapshot_id WHERE j.id=NEW.job_id;
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:detector-generation-activation:'||frozen.area_place_id::text,0));
  SELECT trial.trial INTO selected FROM rockdev.detector_tuning_selected_configurations selection
    JOIN rockdev.detector_tuning_trial_receipts trial ON trial.job_id=selection.job_id AND trial.trial_index=selection.trial_index
    JOIN rockdev.detector_tuning_search_receipts receipt ON receipt.job_id=selection.job_id AND receipt.outcome='CHALLENGER'
    WHERE selection.job_id=NEW.job_id;
  IF selected IS NULL OR NOT EXISTS(SELECT 1 FROM rockdev.current_detector_tuning_job_state
      WHERE job_id=NEW.job_id AND state='RUNNING' AND lease_until>clock_timestamp())
    OR NOT EXISTS(SELECT 1 FROM rockdev.current_detector_tuning_policy WHERE id=frozen.policy_id AND enabled) THEN
    RAISE EXCEPTION 'tuning shadows require a live accepted challenger and current policy';
  END IF;
  IF TG_TABLE_NAME='detector_tuning_profile_associations' THEN
    SELECT * INTO profile FROM rockdev.detector_generation_profiles WHERE id=NEW.profile_id;
    IF profile.area_binding_id IS DISTINCT FROM frozen.area_binding_id OR profile.source_registration_id IS DISTINCT FROM frozen.source_registration_id
      OR profile.configuration IS DISTINCT FROM selected->'configuration'
      OR profile.configuration_sha256 IS DISTINCT FROM selected->>'configurationSha256'
      OR (NOT NEW.reused AND (profile.base_profile_id IS DISTINCT FROM frozen.incumbent_profile_id
        OR profile.mutation_id IS DISTINCT FROM NEW.job_id OR profile.created_by_service IS DISTINCT FROM 'rockdev.detector-tuning')) THEN
      RAISE EXCEPTION 'tuning profile association must bind the selected configuration and exact Area source';
    END IF;
  ELSE
    SELECT p.* INTO profile FROM rockdev.detector_tuning_profile_associations a JOIN rockdev.detector_generation_profiles p ON p.id=a.profile_id WHERE a.job_id=NEW.job_id;
    SELECT * INTO incumbent FROM rockdev.detector_jobs_v4 WHERE id=NEW.incumbent_job_id;
    SELECT * INTO challenger FROM rockdev.detector_jobs_v4 WHERE id=NEW.challenger_job_id;
    IF incumbent.profile_id IS DISTINCT FROM frozen.incumbent_profile_id OR challenger.profile_id IS DISTINCT FROM profile.id
      OR incumbent.model_version IS DISTINCT FROM challenger.model_version OR incumbent.model_sha256 IS DISTINCT FROM challenger.model_sha256 THEN
      RAISE EXCEPTION 'tuning paired shadows must bind incumbent, selected profile and identical models';
    END IF;
    FOR item IN SELECT * FROM rockdev.detector_jobs_v4 WHERE id IN (NEW.incumbent_job_id,NEW.challenger_job_id) LOOP
      expected_job:=jsonb_build_object('schemaVersion',4,'contract','topomare.rockdev.terrain-detector-job.v4',
        'jobId',item.id,'mode','SHADOW','queuedAt',item.job->'queuedAt','binding',jsonb_build_object(
        'areaPlaceId',frozen.area_place_id,'areaGeometryRevision',frozen.basis->'areaGeometryRevision',
        'sourceReleaseId',frozen.basis->'sourceReleaseId','sourceArtifactDigests',frozen.basis->'sourceArtifactDigests',
        'profileId',item.profile_id,'profileDigest',item.profile_digest,'algorithm','CLIFF_TOE_APRON_V1',
        'modelVersion',item.model_version,'modelSha256',item.model_sha256));
      IF item.mode<>'SHADOW' OR item.queued_by_service IS DISTINCT FROM 'rockdev.detector-tuning'
        OR item.area_binding_id IS DISTINCT FROM frozen.area_binding_id OR item.source_registration_id IS DISTINCT FROM frozen.source_registration_id
        OR item.source_artifact_digests IS DISTINCT FROM frozen.basis->'sourceArtifactDigests'
        OR item.profile_digest IS DISTINCT FROM (SELECT configuration_sha256 FROM rockdev.detector_generation_profiles WHERE id=item.profile_id)
        OR item.job IS DISTINCT FROM expected_job OR (item.job->>'queuedAt')::timestamptz IS DISTINCT FROM item.queued_at
        OR item.job_sha256 IS DISTINCT FROM encode(public.digest(convert_to(rockdev.canonical_json(item.job),'UTF8'),'sha256'),'hex') THEN
        RAISE EXCEPTION 'tuning paired shadow job must preserve the exact frozen native binding';
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER detector_tuning_association_valid BEFORE INSERT ON rockdev.detector_tuning_profile_associations
  FOR EACH ROW EXECUTE FUNCTION rockdev.validate_detector_tuning_shadow_binding();
CREATE TRIGGER detector_tuning_pair_valid BEFORE INSERT ON rockdev.detector_tuning_paired_validations
  FOR EACH ROW EXECUTE FUNCTION rockdev.validate_detector_tuning_shadow_binding();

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
  rockdev.validate_detector_tuning_snapshot(),rockdev.guard_detector_tuning_snapshot_child(),rockdev.validate_detector_tuning_job(),
  rockdev.require_complete_detector_tuning_snapshot(),
  rockdev.validate_detector_tuning_receipt_row(),rockdev.require_complete_detector_tuning_receipt(),rockdev.validate_detector_tuning_shadow_binding(),
  rockdev.validate_detector_tuning_coverage(),rockdev.guard_detector_tuning_activation(),rockdev.pause_detector_tuning_after_manual_activation() FROM PUBLIC;
DO $immutable$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['detector_tuning_policies','detector_tuning_source_coverage',
    'detector_tuning_snapshots','detector_tuning_snapshot_items','detector_tuning_exclusions','detector_tuning_jobs',
    'detector_tuning_job_events','detector_tuning_receipt_attempts','detector_tuning_search_receipts','detector_tuning_trial_receipts',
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
