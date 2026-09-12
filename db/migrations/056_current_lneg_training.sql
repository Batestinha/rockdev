-- Current LNEG experiments freeze manual-Boulder positives and policy-2
-- negatives against one retained CNN baseline. Epoch-1 LNEG evidence remains
-- readable, with no writer or production activation fallback.
CREATE INDEX rockdev_lneg_contact_boundary_idx ON rockdev.lneg_context_features
USING gist (ST_Boundary(geometry)) WHERE feature_kind='LITHOLOGY';

CREATE VIEW rockdev.current_lneg_training_examples AS
SELECT item.snapshot_id, (row_number() OVER (PARTITION BY item.snapshot_id ORDER BY item.ordinal)-1)::int AS ordinal,
  item.source_kind::text, coalesce(manual.id,label.id) AS example_id,
  coalesce(manual.boulder_id,label.candidate_id) AS subject_id, manual.geometry_revision,
  item.effective_label='POSITIVE' AS truth, item.partition::text, item.feature_sha256,
  CASE WHEN manual.id IS NOT NULL THEN boulder.location ELSE label.observation_location END AS location,
  coalesce(manual.slope,feature.slope) AS slope, coalesce(manual.roughness,feature.roughness) AS roughness,
  coalesce(manual.local_relief,feature.local_relief) AS local_relief, coalesce(manual.curvature,feature.curvature) AS curvature
FROM rockdev.detector_training_snapshot_items_v2 item
LEFT JOIN rockdev.manual_boulder_feature_evidence manual ON manual.id=item.manual_boulder_evidence_id
LEFT JOIN rockdev.boulders boulder ON boulder.id=manual.boulder_id
LEFT JOIN rockdev.detector_resolved_labels_v4 label ON label.id=item.resolved_label_v4_id
LEFT JOIN rockdev.detector_candidate_features_v4 feature ON feature.candidate_id=label.candidate_id
WHERE (item.source_kind='MANUAL_BOULDER' AND item.effective_label='POSITIVE' AND manual.eligibility='INCLUDED'
    AND boulder.place_epoch=2 AND boulder.creation_origin IN ('DIRECT','MERGIN')
    AND boulder.location IS NOT NULL AND boulder.geometry_revision=manual.geometry_revision
    AND boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL
    AND NOT EXISTS (WITH RECURSIVE ancestors AS (
      SELECT id,parent_id,lifecycle,tombstoned_at FROM rockdev.development_place_containers WHERE id=boulder.parent_place_id
      UNION ALL SELECT parent.id,parent.parent_id,parent.lifecycle,parent.tombstoned_at
      FROM rockdev.development_place_containers parent JOIN ancestors child ON child.parent_id=parent.id)
      SELECT 1 FROM ancestors WHERE lifecycle IN ('BUSTED','ARCHIVED') OR tombstoned_at IS NOT NULL))
  OR (item.source_kind='CANDIDATE_LABEL' AND item.effective_label='NEGATIVE' AND label.label='NEGATIVE'
    AND label.review_policy_version=2 AND feature.candidate_id IS NOT NULL);

CREATE TABLE rockdev.lneg_training_inputs_v2 (
  id uuid PRIMARY KEY,
  prepared_by uuid NOT NULL,
  mutation_id uuid NOT NULL,
  request jsonb NOT NULL CHECK (jsonb_typeof(request)='object' AND pg_column_size(request)<=16384),
  request_sha256 text NOT NULL CHECK (request_sha256=rockdev.canonical_json_sha256(request)),
  training_receipt_id uuid NOT NULL REFERENCES rockdev.detector_training_receipts_v2(id) ON DELETE RESTRICT,
  generation_profile_id uuid NOT NULL REFERENCES rockdev.detector_generation_profiles(id) ON DELETE RESTRICT,
  candidate_run_id uuid NOT NULL REFERENCES rockdev.detector_runs_v4(id) ON DELETE RESTRICT,
  context_source_id uuid NOT NULL REFERENCES rockdev.lneg_detector_context_sources(id) ON DELETE RESTRICT,
  feature_batch_id uuid NOT NULL REFERENCES rockdev.lneg_context_feature_batches(id) ON DELETE RESTRICT,
  input jsonb NOT NULL CHECK (jsonb_typeof(input)='object' AND pg_column_size(input)<=67108864
    AND input->>'schemaVersion'='2' AND input->>'contract'='topomare.rockdev.lneg-shadow-training-request.v2'
    AND jsonb_array_length(input->'examples') BETWEEN 4 AND 10000
    AND jsonb_array_length(input->'candidates') BETWEEN 1 AND 10000),
  input_sha256 text NOT NULL CHECK (input_sha256=rockdev.canonical_json_sha256(input)),
  prepared_at timestamptz NOT NULL,
  UNIQUE (prepared_by,mutation_id),
  CHECK ((input->>'experimentId')::uuid=id AND (input->>'preparedBy')::uuid=prepared_by
    AND (input->>'preparedAt')::timestamptz=prepared_at
    AND (request->>'mutationId')::uuid=mutation_id
    AND (request->>'trainingReceiptId')::uuid=training_receipt_id
    AND (request->>'generationProfileId')::uuid=generation_profile_id
    AND (request->>'candidateRunId')::uuid=candidate_run_id
    AND (request->>'contextReleaseId')::uuid=context_source_id
    AND (request->>'featureBatchId')::uuid=feature_batch_id
    AND request->'regularization'=input->'regularization')
);

CREATE FUNCTION rockdev.validate_current_lneg_input() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
  IF NOT (NEW.input ?& ARRAY['schemaVersion','contract','experimentId','preparedBy','preparedAt','basis','regularization','examples','candidates'])
    OR NOT (NEW.request ?& ARRAY['mutationId','trainingReceiptId','generationProfileId','candidateRunId','contextReleaseId','featureBatchId','regularization'])
  THEN RAISE EXCEPTION 'current LNEG input is missing required fields'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM rockdev.current_detector_cnn_releases model
    JOIN rockdev.detector_training_snapshots_v2 snapshot ON snapshot.id=model.snapshot_id
    JOIN rockdev.detector_generation_profiles profile ON profile.id=NEW.generation_profile_id
      AND profile.area_binding_id=model.area_binding_id AND profile.source_registration_id=snapshot.source_registration_id
    JOIN rockdev.detector_runs_v4 run ON run.id=NEW.candidate_run_id AND run.profile_id=profile.id
    JOIN rockdev.detector_area_bindings binding ON binding.id=model.area_binding_id
    JOIN rockdev.development_place_containers area ON area.id=binding.area_place_id
      AND area.geometry_revision=binding.area_geometry_revision AND area.lifecycle NOT IN ('BUSTED','ARCHIVED') AND area.tombstoned_at IS NULL
    JOIN rockdev.lneg_context_feature_batches batch ON batch.id=NEW.feature_batch_id AND batch.context_source_id=NEW.context_source_id
    JOIN rockdev.lneg_detector_context_sources source ON source.id=batch.context_source_id
    WHERE model.training_receipt_id=NEW.training_receipt_id AND NEW.input->'basis'=jsonb_build_object(
      'trainingSnapshotId',snapshot.id,'trainingSnapshotSha256',snapshot.snapshot_sha256,
      'trainingReceiptId',model.training_receipt_id,'trainingReceiptSha256',model.receipt_sha256,
      'baselineModelVersion',model.version,'baselineModelSha256',model.model_sha256,
      'areaBindingId',binding.id,'sourceRegistrationId',snapshot.source_registration_id,'sourceReleaseId',binding.source_release_id,
      'generationProfileId',profile.id,'generationProfileDigest',profile.configuration_sha256,'candidateRunId',run.id,
      'contextReleaseId',source.id,'featureBatchId',batch.id,'featureBatchSha256',batch.feature_batch_sha256,'sourceReviewSha256',source.source_review_sha256)
      AND jsonb_array_length(NEW.input->'examples')=(SELECT count(*) FROM rockdev.current_lneg_training_examples item WHERE item.snapshot_id=snapshot.id)
      AND jsonb_array_length(NEW.input->'candidates')=run.candidate_count
  ) THEN RAISE EXCEPTION 'current LNEG inputs lack exact snapshot, model, profile, run or source bindings'; END IF;
  IF (SELECT count(DISTINCT example->>'exampleId') FROM jsonb_array_elements(NEW.input->'examples') example) <> jsonb_array_length(NEW.input->'examples')
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.input->'examples') example
      LEFT JOIN rockdev.current_lneg_training_examples item ON item.snapshot_id=(NEW.input->'basis'->>'trainingSnapshotId')::uuid
        AND item.example_id=(example->>'exampleId')::uuid
      WHERE item.example_id IS NULL OR jsonb_build_object('ordinal',item.ordinal,'exampleId',item.example_id,'subjectId',item.subject_id,
        'sourceKind',item.source_kind,'geometryRevision',item.geometry_revision,'truth',item.truth,'partition',item.partition,
        'featureSha256',item.feature_sha256,'location',public.ST_AsGeoJSON(item.location,15)::jsonb)
        IS DISTINCT FROM example - ARRAY['baselineScore','geology'])
    OR (SELECT count(DISTINCT candidate->>'candidateId') FROM jsonb_array_elements(NEW.input->'candidates') candidate) <> jsonb_array_length(NEW.input->'candidates')
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.input->'candidates') frozen
      LEFT JOIN rockdev.detector_candidates_v4 candidate ON candidate.id=(frozen->>'candidateId')::uuid AND candidate.run_id=NEW.candidate_run_id
      LEFT JOIN rockdev.detector_candidate_features_v4 feature ON feature.candidate_id=candidate.id
      WHERE candidate.id IS NULL OR jsonb_build_object('candidateId',candidate.id,'featureSha256',feature.feature_sha256,'location',public.ST_AsGeoJSON(candidate.location,15)::jsonb)
        IS DISTINCT FROM frozen - ARRAY['baselineScore','geology'])
  THEN RAISE EXCEPTION 'current LNEG examples differ from their eligible immutable evidence'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER current_lneg_input_binding BEFORE INSERT ON rockdev.lneg_training_inputs_v2
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_current_lneg_input();

CREATE TABLE rockdev.lneg_shadow_experiments_v2 (
  id uuid PRIMARY KEY REFERENCES rockdev.lneg_training_inputs_v2(id) ON DELETE RESTRICT,
  publication jsonb NOT NULL CHECK (jsonb_typeof(publication)='object' AND pg_column_size(publication)<=67108864
    AND publication->'experiment'->>'schemaVersion'='2'
    AND publication->'experiment'->>'contract'='topomare.rockdev.lneg-shadow-experiment.v2'
    AND publication->'experiment'->'productionInfluence'='false'::jsonb
    AND publication->'experiment'->>'reviewerLabel'='Experimental · 1:1,000,000 · not used for place creation.'),
  publication_sha256 text NOT NULL UNIQUE CHECK (publication_sha256=rockdev.canonical_json_sha256(publication)),
  model_sha256 text NOT NULL CHECK (model_sha256=rockdev.canonical_json_sha256(publication->'model')
    AND model_sha256=publication->'experiment'->>'modelSha256'),
  published_by uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((publication->'experiment'->>'experimentId')::uuid=id)
);

CREATE TABLE rockdev.lneg_experimental_scores_v2 (
  experiment_id uuid NOT NULL REFERENCES rockdev.lneg_shadow_experiments_v2(id) ON DELETE RESTRICT,
  candidate_id uuid NOT NULL REFERENCES rockdev.detector_candidates_v4(id) ON DELETE RESTRICT,
  baseline_score double precision NOT NULL CHECK (baseline_score BETWEEN 0 AND 1),
  experimental_geology_score double precision NOT NULL CHECK (experimental_geology_score BETWEEN 0 AND 1),
  score_features_sha256 text NOT NULL CHECK (score_features_sha256 ~ '^[a-f0-9]{64}$'),
  geology jsonb NOT NULL CHECK (jsonb_typeof(geology)='object' AND pg_column_size(geology)<=16384),
  PRIMARY KEY (experiment_id,candidate_id)
);
CREATE INDEX current_lneg_candidate_score_idx ON rockdev.lneg_experimental_scores_v2(candidate_id,experiment_id);

CREATE FUNCTION rockdev.validate_current_lneg_publication() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE experiment rockdev.lneg_shadow_experiments_v2%ROWTYPE; frozen rockdev.lneg_training_inputs_v2%ROWTYPE;
  score_array jsonb; expected_id uuid;
BEGIN
  expected_id := NEW.id;
  SELECT * INTO STRICT experiment FROM rockdev.lneg_shadow_experiments_v2 WHERE id=expected_id;
  SELECT * INTO STRICT frozen FROM rockdev.lneg_training_inputs_v2 WHERE id=expected_id;
  IF NOT (experiment.publication ?& ARRAY['experiment','model','scores'])
    OR NOT (experiment.publication->'experiment' ?& ARRAY['schemaVersion','contract','experimentId','inputSha256','basis',
      'trainingCount','holdoutCount','candidateCount','algorithm','baseline','experimental','deltas','warnings','modelSha256','preparedBy','preparedAt','productionInfluence','reviewerLabel'])
  THEN RAISE EXCEPTION 'current LNEG publication is missing required fields'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('candidateId',candidate_id,'baselineScore',baseline_score,
    'experimentalGeologyScore',experimental_geology_score,'scoreFeaturesSha256',score_features_sha256) ORDER BY candidate_id),'[]')
    INTO score_array FROM rockdev.lneg_experimental_scores_v2 WHERE experiment_id=expected_id;
  IF experiment.publication->'scores' IS DISTINCT FROM score_array
    OR experiment.publication->'experiment'->>'inputSha256' IS DISTINCT FROM frozen.input_sha256
    OR experiment.publication->'experiment'->'basis' IS DISTINCT FROM frozen.input->'basis'
    OR (experiment.publication->'experiment'->>'candidateCount')::int <> jsonb_array_length(frozen.input->'candidates')
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(frozen.input->'candidates') candidate
      LEFT JOIN rockdev.lneg_experimental_scores_v2 score ON score.experiment_id=expected_id AND score.candidate_id=(candidate->>'candidateId')::uuid
      WHERE score.candidate_id IS NULL OR score.geology IS DISTINCT FROM candidate->'geology'
        OR score.baseline_score IS DISTINCT FROM (candidate->>'baselineScore')::double precision
        OR score.score_features_sha256 IS DISTINCT FROM rockdev.canonical_json_sha256(
          jsonb_build_object('inputSha256',frozen.input_sha256,'candidate',candidate)))
  THEN RAISE EXCEPTION 'current LNEG publication lacks its complete frozen score and context evidence'; END IF;
  RETURN NEW;
END $$;
CREATE CONSTRAINT TRIGGER current_lneg_publication_complete AFTER INSERT ON rockdev.lneg_shadow_experiments_v2
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rockdev.validate_current_lneg_publication();

CREATE FUNCTION rockdev.validate_current_lneg_score_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
  IF EXISTS (WITH expected AS (
      SELECT experiment.id AS experiment_id,value AS score FROM rockdev.lneg_shadow_experiments_v2 experiment
      JOIN (SELECT DISTINCT experiment_id FROM inserted_scores) changed ON changed.experiment_id=experiment.id
      CROSS JOIN LATERAL jsonb_array_elements(experiment.publication->'scores'))
    SELECT 1 FROM inserted_scores score LEFT JOIN expected ON expected.experiment_id=score.experiment_id
      AND expected.score->>'candidateId'=score.candidate_id::text
    WHERE expected.score IS DISTINCT FROM jsonb_build_object('candidateId',score.candidate_id,'baselineScore',score.baseline_score,
      'experimentalGeologyScore',score.experimental_geology_score,'scoreFeaturesSha256',score.score_features_sha256))
  THEN RAISE EXCEPTION 'current LNEG score differs from the sealed publication'; END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER current_lneg_scores_bound AFTER INSERT ON rockdev.lneg_experimental_scores_v2
REFERENCING NEW TABLE AS inserted_scores FOR EACH STATEMENT EXECUTE FUNCTION rockdev.validate_current_lneg_score_insert();

CREATE TABLE rockdev.lneg_exposure_audit_v2 (
  id uuid PRIMARY KEY,
  experiment_id uuid NOT NULL,
  candidate_id uuid NOT NULL,
  reviewer_user_id uuid NOT NULL,
  review_id uuid NOT NULL UNIQUE REFERENCES rockdev.detector_candidate_reviews_v4(id) ON DELETE RESTRICT,
  exposed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (experiment_id,candidate_id) REFERENCES rockdev.lneg_experimental_scores_v2(experiment_id,candidate_id) ON DELETE RESTRICT
);
CREATE FUNCTION rockdev.validate_current_lneg_exposure() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM rockdev.detector_candidate_reviews_v4 review
    WHERE review.id=NEW.review_id AND review.candidate_id=NEW.candidate_id
      AND review.actor_user_id=NEW.reviewer_user_id AND review.review_policy_version=2)
  THEN RAISE EXCEPTION 'current LNEG exposure differs from its policy-2 reviewer and candidate'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER current_lneg_exposure_bound BEFORE INSERT ON rockdev.lneg_exposure_audit_v2
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_current_lneg_exposure();

CREATE TABLE rockdev.lneg_experiment_outbox_v2 (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE,
  experiment_id uuid NOT NULL REFERENCES rockdev.lneg_shadow_experiments_v2(id) ON DELETE RESTRICT,
  event_kind text NOT NULL CHECK (event_kind IN ('lneg.experiment.published','lneg.experiment.exposed')),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object' AND pg_column_size(payload)<=16384),
  payload_sha256 text NOT NULL CHECK (payload_sha256=rockdev.canonical_json_sha256(payload)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE VIEW rockdev.current_lneg_candidate_scores AS
SELECT score.*,experiment.published_at,experiment.publication->'experiment'->>'reviewerLabel' AS reviewer_label
FROM rockdev.lneg_experimental_scores_v2 score JOIN rockdev.lneg_shadow_experiments_v2 experiment ON experiment.id=score.experiment_id
JOIN rockdev.lneg_training_inputs_v2 input ON input.id=experiment.id
JOIN rockdev.current_detector_cnn_releases model ON model.training_receipt_id=input.training_receipt_id
JOIN rockdev.detector_area_bindings binding ON binding.id=model.area_binding_id
JOIN rockdev.development_place_containers area ON area.id=binding.area_place_id
WHERE area.geometry_revision=binding.area_geometry_revision AND area.lifecycle NOT IN ('BUSTED','ARCHIVED') AND area.tombstoned_at IS NULL;

CREATE FUNCTION rockdev.reject_retired_lneg_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'retired LNEG evidence is read-only'; END $$;
DO $immutability$ DECLARE name text; BEGIN
  FOREACH name IN ARRAY ARRAY['lneg_training_inputs_v2','lneg_shadow_experiments_v2','lneg_experimental_scores_v2','lneg_exposure_audit_v2','lneg_experiment_outbox_v2'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change()',name||'_immutable',name);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change()',name||'_no_truncate',name);
  END LOOP;
  FOREACH name IN ARRAY ARRAY['lneg_context_derivation_batches','lneg_candidate_context','lneg_shadow_experiments','lneg_experimental_candidate_scores','lneg_experiment_exposure_audit','lneg_experiment_outbox'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.reject_retired_lneg_write()',name||'_retired',name);
  END LOOP;
END $immutability$;
REVOKE ALL ON FUNCTION rockdev.validate_current_lneg_input(),rockdev.validate_current_lneg_publication(),rockdev.reject_retired_lneg_write(),rockdev.validate_current_lneg_score_insert(),rockdev.validate_current_lneg_exposure() FROM PUBLIC;
DO $grants$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.lneg_training_inputs_v2,rockdev.lneg_shadow_experiments_v2,rockdev.lneg_experimental_scores_v2,
      rockdev.lneg_exposure_audit_v2,rockdev.lneg_experiment_outbox_v2 TO rockdev_api;
    GRANT SELECT ON rockdev.current_lneg_candidate_scores,rockdev.current_lneg_training_examples TO rockdev_api;
    GRANT USAGE,SELECT ON SEQUENCE rockdev.lneg_experiment_outbox_v2_id_seq TO rockdev_api;
    REVOKE INSERT ON rockdev.lneg_context_derivation_batches,rockdev.lneg_candidate_context,rockdev.lneg_shadow_experiments,
      rockdev.lneg_experimental_candidate_scores,rockdev.lneg_experiment_exposure_audit,rockdev.lneg_experiment_outbox FROM rockdev_api;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN
    GRANT SELECT ON rockdev.lneg_training_inputs_v2,rockdev.lneg_shadow_experiments_v2,rockdev.lneg_experimental_scores_v2,
      rockdev.lneg_exposure_audit_v2,rockdev.lneg_experiment_outbox_v2,rockdev.current_lneg_candidate_scores TO rockdev_operator;
  END IF;
END $grants$;
