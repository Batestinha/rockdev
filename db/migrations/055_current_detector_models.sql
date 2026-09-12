-- Current CNN releases are independent of generation-profile tuning and of
-- epoch-1 activations. Historical model, activation and receipt rows stay sealed.
CREATE VIEW rockdev.current_detector_cnn_releases AS
SELECT model.version, model.model_sha256, receipt.id AS training_receipt_id,
  receipt.snapshot_id, receipt.published_at, receipt.model, receipt.receipt,
  receipt.receipt_sha256, snapshot.area_binding_id
FROM rockdev.detector_models model
JOIN rockdev.detector_training_receipts_v2 receipt ON receipt.model_version=model.version
  AND receipt.model_sha256=model.model_sha256
  AND receipt.receipt_sha256=model.training_receipt_sha256
JOIN rockdev.detector_training_snapshots_v2 snapshot ON snapshot.id=receipt.snapshot_id
  AND snapshot.snapshot_sha256=model.training_snapshot_sha256
WHERE model.detector_kind='COMPACT_CNN'
  AND snapshot.candidate_label_count+snapshot.included_manual_boulder_count>=300
  AND snapshot.positive_count>=60 AND snapshot.negative_count>=60
  AND NOT EXISTS (SELECT 1 FROM rockdev.detector_training_staleness_events_v2 stale WHERE stale.snapshot_id=snapshot.id)
  AND NOT EXISTS (SELECT 1 FROM rockdev.detector_training_snapshot_items_v2 item
    LEFT JOIN rockdev.detector_resolved_labels_v4 label ON label.id=item.resolved_label_v4_id
    WHERE item.snapshot_id=snapshot.id AND (item.candidate_id IS NOT NULL OR label.review_policy_version<>2));

CREATE TABLE rockdev.detector_model_activations_v4 (
  id uuid PRIMARY KEY,
  area_binding_id uuid NOT NULL REFERENCES rockdev.detector_area_bindings(id) ON DELETE RESTRICT,
  training_receipt_id uuid NOT NULL REFERENCES rockdev.detector_training_receipts_v2(id) ON DELETE RESTRICT,
  shadow_run_id uuid NOT NULL UNIQUE REFERENCES rockdev.detector_runs_v4(id) ON DELETE RESTRICT,
  actor_service text NOT NULL CHECK (actor_service='rockdev.terrain-detector-worker'),
  activated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (area_binding_id,training_receipt_id)
);

CREATE FUNCTION rockdev.validate_current_detector_model_activation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM rockdev.detector_runs_v4 run
    JOIN rockdev.detector_jobs_v4 job ON job.id=run.job_id
    JOIN rockdev.current_detector_cnn_releases model ON model.version=job.model_version
      AND model.model_sha256=job.model_sha256 AND model.area_binding_id=job.area_binding_id
    JOIN rockdev.detector_area_bindings binding ON binding.id=job.area_binding_id
    JOIN rockdev.detector_source_registrations_v2 source ON source.id=job.source_registration_id
    JOIN rockdev.development_place_containers area ON area.id=binding.area_place_id
    WHERE run.id=NEW.shadow_run_id AND job.mode='SHADOW'
      AND job.area_binding_id=NEW.area_binding_id AND model.training_receipt_id=NEW.training_receipt_id
      AND (model.receipt->'holdout'->>'predictedPositives')::integer>=100
      AND (model.receipt->'holdout'->>'precision')::double precision>=0.75
      AND source.approved_at IS NOT NULL AND area.geometry_revision=binding.area_geometry_revision
      AND area.lifecycle NOT IN ('BUSTED','ARCHIVED') AND area.tombstoned_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM rockdev.detector_tuning_paired_validations pair
        WHERE pair.incumbent_job_id=job.id OR pair.challenger_job_id=job.id)) THEN
    RAISE EXCEPTION 'current CNN activation requires an eligible independent v4 shadow';
  END IF;
  RETURN NEW;
END $$;

-- Headless proposals are attributed to the authenticated detector service.
ALTER TABLE rockdev.development_place_containers ALTER COLUMN created_by DROP NOT NULL,
  ADD COLUMN created_by_service text CHECK (created_by_service='rockdev.terrain-detector-worker'),
  ADD COLUMN projection_actor_user_id uuid,
  ADD CONSTRAINT place_service_publication_actor CHECK ((created_by_service IS NULL)=(projection_actor_user_id IS NULL)),
  ADD CONSTRAINT place_creator_exclusive CHECK ((created_by IS NULL)<>(created_by_service IS NULL));
ALTER TABLE rockdev.place_actions ALTER COLUMN actor_user_id DROP NOT NULL,
  ADD COLUMN actor_service text CHECK (actor_service='rockdev.terrain-detector-worker'),
  ADD CONSTRAINT place_action_actor_exclusive CHECK ((actor_user_id IS NULL)<>(actor_service IS NULL));
CREATE UNIQUE INDEX place_action_service_mutation ON rockdev.place_actions(actor_service,mutation_id)
  WHERE actor_service IS NOT NULL;
CREATE FUNCTION rockdev.protect_place_service_creator() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
  IF NEW.created_by_service IS DISTINCT FROM OLD.created_by_service OR NEW.projection_actor_user_id IS DISTINCT FROM OLD.projection_actor_user_id THEN RAISE EXCEPTION 'place creator is immutable'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.protect_place_service_creator() FROM PUBLIC;
CREATE TRIGGER place_service_creator_immutable BEFORE UPDATE ON rockdev.development_place_containers
  FOR EACH ROW EXECUTE FUNCTION rockdev.protect_place_service_creator();

CREATE TABLE rockdev.detector_candidate_model_scores_v4 (
  candidate_id uuid PRIMARY KEY REFERENCES rockdev.detector_candidates_v4(id) ON DELETE RESTRICT,
  training_receipt_id uuid NOT NULL REFERENCES rockdev.detector_training_receipts_v2(id) ON DELETE RESTRICT,
  heuristic_score double precision NOT NULL CHECK (heuristic_score BETWEEN 0 AND 1),
  model_score double precision NOT NULL CHECK (model_score BETWEEN 0 AND 1),
  ensemble_score double precision NOT NULL CHECK (ensemble_score BETWEEN 0 AND 1),
  passes_gate boolean GENERATED ALWAYS AS (heuristic_score>=0.35 AND model_score>=0.5 AND ensemble_score>=0.55) STORED,
  CHECK (abs(ensemble_score-(heuristic_score*0.45+model_score*0.55))<1e-12)
);
CREATE TABLE rockdev.detector_auto_creation_batches_v4 (
  id uuid PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES rockdev.detector_runs_v4(id) ON DELETE RESTRICT,
  mutation_id uuid NOT NULL,
  actor_user_id uuid,
  actor_service text CHECK (actor_service='rockdev.terrain-detector-worker'),
  request_sha256 text NOT NULL CHECK (request_sha256~'^[a-f0-9]{64}$'),
  response jsonb NOT NULL CHECK (jsonb_typeof(response)='object'),
  promoted_count integer NOT NULL CHECK (promoted_count BETWEEN 0 AND 100),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((actor_user_id IS NULL)<>(actor_service IS NULL)),
  UNIQUE(actor_user_id,mutation_id), UNIQUE(actor_service,mutation_id)
);
CREATE TABLE rockdev.detector_candidate_decisions_v4 (
  candidate_id uuid PRIMARY KEY REFERENCES rockdev.detector_candidates_v4(id) ON DELETE RESTRICT,
  batch_id uuid NOT NULL REFERENCES rockdev.detector_auto_creation_batches_v4(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  decision text NOT NULL CHECK (decision IN ('CREATED','SUPPRESSED_FIELD_NEGATIVE','SUPPRESSED_BUSTED','SUPPRESSED_EXISTING','SUPPRESSED_PROMOTED','OUTSIDE_AREA')),
  sector_id uuid UNIQUE REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  detail jsonb NOT NULL CHECK (jsonb_typeof(detail)='object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((decision='CREATED')=(sector_id IS NOT NULL))
);
CREATE FUNCTION rockdev.validate_detector_auto_creation_batch() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
  IF EXISTS (SELECT 1 FROM rockdev.detector_candidate_decisions_v4 decision
    JOIN rockdev.detector_candidates_v4 candidate ON candidate.id=decision.candidate_id
    JOIN rockdev.detector_auto_creation_batches_v4 batch ON batch.id=decision.batch_id
    LEFT JOIN rockdev.detector_candidate_model_scores_v4 score ON score.candidate_id=candidate.id
    JOIN rockdev.detector_runs_v4 run ON run.id=candidate.run_id
    JOIN rockdev.detector_jobs_v4 job ON job.id=run.job_id
    LEFT JOIN rockdev.detector_training_receipts_v2 receipt ON receipt.id=score.training_receipt_id
    WHERE decision.batch_id=NEW.id AND (candidate.run_id<>batch.run_id OR job.mode<>'AUTO_CREATE'
      OR NOT coalesce(score.passes_gate,false) OR receipt.model_version IS DISTINCT FROM job.model_version
      OR receipt.model_sha256 IS DISTINCT FROM job.model_sha256))
    OR NEW.promoted_count<>(SELECT count(*) FROM rockdev.detector_candidate_decisions_v4 WHERE batch_id=NEW.id AND decision='CREATED') THEN
    RAISE EXCEPTION 'automatic batch must bind current passing candidates and its exact creation count';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.validate_detector_auto_creation_batch() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER detector_auto_creation_batch_valid AFTER INSERT ON rockdev.detector_auto_creation_batches_v4
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rockdev.validate_detector_auto_creation_batch();
CREATE FUNCTION rockdev.reject_sealed_detector_batch_append() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$ BEGIN
  IF EXISTS(SELECT 1 FROM rockdev.detector_auto_creation_batches_v4 WHERE id=NEW.batch_id) THEN
    RAISE EXCEPTION 'automatic batch is sealed';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.reject_sealed_detector_batch_append() FROM PUBLIC;
CREATE TRIGGER detector_batch_append_guard BEFORE INSERT ON rockdev.detector_candidate_decisions_v4
  FOR EACH ROW EXECUTE FUNCTION rockdev.reject_sealed_detector_batch_append();
DO $$ DECLARE target text; BEGIN
  FOREACH target IN ARRAY ARRAY['detector_candidate_model_scores_v4','detector_auto_creation_batches_v4','detector_candidate_decisions_v4'] LOOP
    EXECUTE format('CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change()',target);
    EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change()',target);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
      EXECUTE format('GRANT SELECT,INSERT ON rockdev.%I TO rockdev_api',target);
    END IF;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION rockdev.validate_current_detector_model_activation() FROM PUBLIC;
CREATE TRIGGER current_detector_model_activation_valid BEFORE INSERT ON rockdev.detector_model_activations_v4
  FOR EACH ROW EXECUTE FUNCTION rockdev.validate_current_detector_model_activation();
CREATE TRIGGER current_detector_model_activation_immutable BEFORE UPDATE OR DELETE ON rockdev.detector_model_activations_v4
  FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER current_detector_model_activation_no_truncate BEFORE TRUNCATE ON rockdev.detector_model_activations_v4
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

-- Current release admission and promotion take the exclusive basis lock before
-- reading. These writers join the existing hierarchy/source/review protocol.
CREATE TRIGGER detector_model_staleness_basis_write BEFORE INSERT ON rockdev.detector_training_staleness_events_v2
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.lock_detector_tuning_basis_write();
CREATE TRIGGER detector_model_receipt_basis_write BEFORE INSERT ON rockdev.detector_training_receipts_v2
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.lock_detector_tuning_basis_write();
CREATE TRIGGER detector_model_activation_basis_write BEFORE INSERT ON rockdev.detector_model_activations_v4
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.lock_detector_tuning_basis_write();

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT ON rockdev.current_detector_cnn_releases TO rockdev_api;
    GRANT SELECT,INSERT ON rockdev.detector_model_activations_v4 TO rockdev_api;
  END IF;
END $$;

-- Service creation and field publication have separate attribution. The latter
-- retains the authenticated requester of the explicit job or eligible shadow;
-- the ordinary Mergin lease/grant checks remain authoritative at publication.
CREATE OR REPLACE FUNCTION rockdev.enqueue_container_field_projection()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  intent_id uuid := gen_random_uuid();
  snapshot jsonb;
  parent_feature_id uuid;
BEGIN
  IF current_user = 'rockdev_mergin_worker'
     AND current_setting('rockdev.suppress_field_projection', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF NEW.source_kind <> 'DIRECT' OR NEW.tombstoned_at IS NOT NULL THEN RETURN NEW; END IF;
  SELECT CASE
    WHEN parent.source_kind = 'MERGIN'
      AND parent.source_project_id = 'rockdev-field-v2'
      THEN parent.source_feature_id
    ELSE parent.id
  END INTO parent_feature_id
  FROM rockdev.development_place_containers AS parent
  WHERE parent.id = NEW.parent_id;
  snapshot := jsonb_build_object(
    'schemaVersion', 2,
    'fieldSchemaVersion', 'rockdev-field-v2',
    'projectionIntentId', intent_id,
    'sourceFeatureId', NEW.id,
    'kind', NEW.kind,
    'parentFeatureId', parent_feature_id,
    'name', NEW.name,
    'lifecycle', NEW.lifecycle,
    'aggregateRevision', NEW.aggregate_revision,
    'geometryRevision', NEW.geometry_revision,
    'notes', NULL,
    'location', ST_AsGeoJSON(NEW.label_point, 9, 0)::jsonb,
    'observedAt', NEW.updated_at
  );
  INSERT INTO rockdev.field_projection_intents (
    id, target_project_id, field_schema_version, container_place_id,
    place_kind, place_aggregate_revision, place_geometry_revision,
    source_feature_id, assigned_actor_user_id, place_snapshot, intent_sha256
  ) VALUES (
    intent_id, 'rockdev-field-v2', 'rockdev-field-v2', NEW.id,
    NEW.kind::text, NEW.aggregate_revision, NEW.geometry_revision,
    NEW.id, coalesce(NEW.created_by,NEW.projection_actor_user_id), snapshot, rockdev.canonical_json_sha256(snapshot)
  ) ON CONFLICT (target_project_id, source_feature_id, place_aggregate_revision) DO NOTHING;
  INSERT INTO rockdev.field_projection_work (intent_id)
  SELECT id FROM rockdev.field_projection_intents
  WHERE target_project_id = 'rockdev-field-v2'
    AND source_feature_id = NEW.id
    AND place_aggregate_revision = NEW.aggregate_revision
  ON CONFLICT ON CONSTRAINT field_projection_work_pkey DO NOTHING;
  RETURN NEW;
END;
$$;

