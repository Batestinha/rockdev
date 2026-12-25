-- Regional learning: what a detector's findings teach it, region by region. A model calibrates one detector
-- version in one region; it is trained, held out and judged on separate ground and takes over only through an
-- evaluation that passed. Everything here is kept: snapshots, models, evaluation receipts and every activation.
SET LOCAL lock_timeout='5s';

-- The examples one training run was made from, frozen.
CREATE TABLE rockdev.regional_learning_snapshots (
  id uuid PRIMARY KEY,
  region_id text NOT NULL CHECK(length(region_id) BETWEEN 1 AND 64),
  detector text NOT NULL CHECK(length(detector) BETWEEN 3 AND 120),
  snapshot_sha256 text NOT NULL CHECK(snapshot_sha256 ~ '^[a-f0-9]{64}$'),
  examples jsonb NOT NULL,
  counts jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(region_id,detector,snapshot_sha256)
);
CREATE TABLE rockdev.regional_learning_models (
  model_sha256 text PRIMARY KEY CHECK(model_sha256 ~ '^[a-f0-9]{64}$'),
  region_id text NOT NULL,
  detector text NOT NULL,
  snapshot_id uuid NOT NULL REFERENCES rockdev.regional_learning_snapshots(id),
  model jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- One model judged on test ground against what was in use then (another model, or the detector's own rules).
CREATE TABLE rockdev.regional_learning_evaluations (
  id uuid PRIMARY KEY,
  region_id text NOT NULL,
  detector text NOT NULL,
  model_sha256 text NOT NULL REFERENCES rockdev.regional_learning_models(model_sha256),
  snapshot_id uuid NOT NULL REFERENCES rockdev.regional_learning_snapshots(id),
  baseline_model_sha256 text REFERENCES rockdev.regional_learning_models(model_sha256),
  metrics jsonb NOT NULL,
  gate_passed boolean NOT NULL,
  reason_codes text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(gate_passed=(cardinality(reason_codes)=0))
);
CREATE INDEX regional_learning_evaluations_scope ON rockdev.regional_learning_evaluations(region_id,detector,created_at DESC);
-- What is in use for a region's detector is the newest row. No model means the detector's own rules.
CREATE TABLE rockdev.regional_learning_activations (
  id uuid PRIMARY KEY,
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  region_id text NOT NULL,
  detector text NOT NULL,
  model_sha256 text REFERENCES rockdev.regional_learning_models(model_sha256),
  evaluation_id uuid REFERENCES rockdev.regional_learning_evaluations(id),
  actor_id text,
  reason text NOT NULL CHECK(reason IN ('AUTOMATIC_QUALITY_GATE_PASSED','HUMAN_ROLLBACK')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(reason<>'AUTOMATIC_QUALITY_GATE_PASSED' OR (model_sha256 IS NOT NULL AND evaluation_id IS NOT NULL AND actor_id IS NULL)),
  CHECK(reason<>'HUMAN_ROLLBACK' OR actor_id IS NOT NULL)
);
CREATE INDEX regional_learning_activations_scope ON rockdev.regional_learning_activations(region_id,detector,seq DESC);
-- A model takes over only through its own passed evaluation in its own region, or by going back to one that
-- had been in use there. Held by the database, whatever the caller.
CREATE FUNCTION rockdev.regional_learning_activation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path TO pg_catalog AS $$
BEGIN
  IF NEW.reason='AUTOMATIC_QUALITY_GATE_PASSED' THEN
    IF NOT EXISTS(SELECT 1 FROM rockdev.regional_learning_evaluations e WHERE e.id=NEW.evaluation_id AND e.gate_passed
        AND e.model_sha256=NEW.model_sha256 AND e.region_id=NEW.region_id AND e.detector=NEW.detector) THEN
      RAISE EXCEPTION 'a model is activated only by its own passed evaluation in its region' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.model_sha256 IS NOT NULL THEN
    IF NOT EXISTS(SELECT 1 FROM rockdev.regional_learning_activations a WHERE a.region_id=NEW.region_id AND a.detector=NEW.detector
        AND a.model_sha256=NEW.model_sha256 AND a.reason='AUTOMATIC_QUALITY_GATE_PASSED') THEN
      RAISE EXCEPTION 'a rollback returns to a model that had been in use in this region' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER regional_learning_activation_guard BEFORE INSERT ON rockdev.regional_learning_activations
  FOR EACH ROW EXECUTE FUNCTION rockdev.regional_learning_activation_guard();
CREATE TABLE rockdev.regional_learning_controls (
  region_id text NOT NULL,
  detector text NOT NULL,
  paused boolean NOT NULL DEFAULT false,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(region_id,detector)
);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['regional_learning_snapshots','regional_learning_models','regional_learning_evaluations','regional_learning_activations'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_immutable',t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_no_truncate',t);
  END LOOP;
END $$;

-- Known places on analysed ground are found through the cells' footprints.
CREATE INDEX lead_known_places_location ON rockdev.lead_known_places USING gist(location);

DO $$ DECLARE role text; BEGIN
  FOREACH role IN ARRAY ARRAY['rockdev_api','rockdev_operator'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role) THEN
      EXECUTE format('GRANT SELECT ON rockdev.regional_learning_snapshots,rockdev.regional_learning_models,rockdev.regional_learning_evaluations,rockdev.regional_learning_activations,rockdev.regional_learning_controls TO %I',role);
    END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT INSERT ON rockdev.regional_learning_snapshots,rockdev.regional_learning_models,rockdev.regional_learning_evaluations,rockdev.regional_learning_activations TO rockdev_api;
    GRANT INSERT,UPDATE ON rockdev.regional_learning_controls TO rockdev_api;
  END IF;
END $$;
