-- Portable detection: plans, cells, receipts and priorities.
--
-- A plan binds one detector to one immutable dataset edition under one regional grid, detector version, model and
-- settings. Its cells are the region's stable processing cells that the edition has data in. A cell is processed
-- once per plan; a new edition makes a new plan, and cells whose own input did not change carry their finished
-- result over instead of being processed again. Receipts are immutable. Priorities reorder waiting cells; they never
-- create work, repeat finished work or lift an administrator's limits.
--
-- The existing national scanner keeps its own tables and stays the only writer of its jobs; a plan for a provider
-- dataset only names it (runner LEGACY_SCANNER) so that both appear in one place.

CREATE TABLE rockdev.detection_plans (
  id uuid PRIMARY KEY,
  region_id text NOT NULL CHECK(length(region_id) BETWEEN 1 AND 64),
  region_revision text NOT NULL,
  region_title text NOT NULL,
  dataset_id uuid NOT NULL,
  dataset_key text NOT NULL,
  dataset_title text NOT NULL,
  dataset_kind text NOT NULL,
  edition_id uuid NOT NULL,
  detector_key text NOT NULL,
  detector_version text NOT NULL,
  model jsonb,
  settings jsonb NOT NULL DEFAULT '{}',
  grid jsonb NOT NULL,
  coordinate_systems jsonb NOT NULL DEFAULT '[]',
  resolution_metres double precision,
  -- Everything above that decides what a cell's result is.
  binding_sha256 text NOT NULL UNIQUE CHECK(binding_sha256 ~ '^[a-f0-9]{64}$'),
  extent text NOT NULL CHECK(extent IN ('CELL','EDITION')),
  runner text NOT NULL CHECK(runner IN ('BUILT_IN','LEGACY_SCANNER','UNAVAILABLE')),
  state text NOT NULL CHECK(state IN ('ACTIVE','PAUSED','SUPERSEDED','CANCELLED')),
  -- Who stopped it: the schedule itself (its dataset or detector is no longer in use) or an administrator.
  stopped_by text CHECK(stopped_by IS NULL OR stopped_by IN ('SCHEDULE','ADMINISTRATOR')),
  supersedes uuid REFERENCES rockdev.detection_plans(id),
  -- Cells are listed a page at a time; this is how far the listing has come.
  cells_listed integer NOT NULL DEFAULT 0 CHECK(cells_listed>=0),
  cells_total integer CHECK(cells_total IS NULL OR cells_total>=0),
  listed boolean NOT NULL DEFAULT false,
  listing_failure text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX detection_plans_one_in_use ON rockdev.detection_plans(dataset_id,detector_key) WHERE state IN ('ACTIVE','PAUSED');
CREATE INDEX detection_plans_region ON rockdev.detection_plans(region_id,state);

CREATE TABLE rockdev.detection_cells (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  plan_id uuid NOT NULL REFERENCES rockdev.detection_plans(id),
  -- The cell's position on the regional grid ("x_y"), or EDITION for work done once on a whole edition.
  cell_key text NOT NULL CHECK(cell_key ~ '^(-?[0-9]{1,9}_-?[0-9]{1,9}|EDITION)$'),
  -- The identity of what a job for this cell reads.
  input_sha256 text NOT NULL,
  footprint public.geometry(Polygon,4326),
  state text NOT NULL CHECK(state IN ('WAITING','RUNNING','COMPLETED','FAILED','SUPERSEDED','CANCELLED')),
  priority integer NOT NULL DEFAULT 0 CHECK(priority BETWEEN 0 AND 1000000),
  priority_request_id uuid,
  attempts integer NOT NULL DEFAULT 0,
  generation integer NOT NULL DEFAULT 1,
  leased_by text,
  leased_until timestamptz,
  -- Where interrupted work continues from.
  progress jsonb,
  -- The finished cell of the plan before this one whose result still stands, because its input is the same.
  carried_from bigint REFERENCES rockdev.detection_cells(id),
  failure text CHECK(failure IS NULL OR length(failure)<=400),
  receipt_id uuid,
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  started_at timestamptz,
  finished_at timestamptz,
  UNIQUE(plan_id,cell_key)
);
CREATE INDEX detection_cells_queue ON rockdev.detection_cells(priority DESC,id) WHERE state='WAITING';
CREATE INDEX detection_cells_running ON rockdev.detection_cells(leased_until) WHERE state='RUNNING';
CREATE INDEX detection_cells_footprint ON rockdev.detection_cells USING gist(footprint);
CREATE INDEX detection_cells_finished ON rockdev.detection_cells(finished_at) WHERE finished_at IS NOT NULL;

CREATE TABLE rockdev.detection_receipts (
  id uuid PRIMARY KEY,
  cell_id bigint NOT NULL REFERENCES rockdev.detection_cells(id),
  plan_id uuid NOT NULL REFERENCES rockdev.detection_plans(id),
  binding_sha256 text NOT NULL,
  cell_key text NOT NULL,
  input_sha256 text NOT NULL,
  generation integer NOT NULL,
  outcome text NOT NULL CHECK(outcome IN ('COMPLETED','EMPTY','NO_DATA')),
  statistics jsonb NOT NULL DEFAULT '{}',
  evidence_ids uuid[] NOT NULL DEFAULT '{}',
  lead_ids uuid[] NOT NULL DEFAULT '{}',
  worker text NOT NULL,
  started_at timestamptz NOT NULL,
  finished_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(cell_id,generation)
);
CREATE TRIGGER detection_receipts_immutable BEFORE UPDATE OR DELETE ON rockdev.detection_receipts
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER detection_receipts_no_truncate BEFORE TRUNCATE ON rockdev.detection_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();

CREATE TABLE rockdev.detection_priority_requests (
  id uuid PRIMARY KEY,
  mutation_id uuid NOT NULL UNIQUE,
  request_sha256 text NOT NULL,
  actor_id text NOT NULL,
  geometry public.geometry(MultiPolygon,4326) NOT NULL CHECK(ST_IsValid(geometry)),
  note text CHECK(note IS NULL OR length(note)<=500),
  response jsonb NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER detection_priority_requests_immutable BEFORE UPDATE OR DELETE ON rockdev.detection_priority_requests
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();

-- What administrators set for the whole schedule. One row.
CREATE TABLE rockdev.detection_controls (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  paused boolean NOT NULL DEFAULT false,
  cells_per_hour integer NOT NULL DEFAULT 240 CHECK(cells_per_hour BETWEEN 1 AND 100000),
  attempts integer NOT NULL DEFAULT 3 CHECK(attempts BETWEEN 1 AND 20),
  revision integer NOT NULL DEFAULT 1,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO rockdev.detection_controls DEFAULT VALUES;

-- Every decision an administrator or the schedule takes about a plan. Append-only.
CREATE TABLE rockdev.detection_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL CHECK(kind IN ('PLAN_CREATED','PLAN_SUPERSEDED','PLAN_STOPPED','PLAN_RESUMED','PLAN_PAUSED','PLAN_CANCELLED','PLAN_REPROCESS','CONTROLS_CHANGED','PRIORITY_RAISED')),
  plan_id uuid REFERENCES rockdev.detection_plans(id),
  actor_id text NOT NULL,
  mutation_id uuid UNIQUE,
  detail jsonb NOT NULL DEFAULT '{}',
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER detection_events_immutable BEFORE UPDATE OR DELETE ON rockdev.detection_events
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();

-- Evidence a detector wrote for a cell, found again when the cell is processed under a later plan.
CREATE INDEX lead_evidence_detection_cell ON rockdev.lead_evidence((binding->>'regionId'),(binding->>'cellKey'),source) WHERE binding ? 'cellKey';

DO $$ DECLARE role text; BEGIN
  FOREACH role IN ARRAY ARRAY['rockdev_api','rockdev_operator'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role) THEN
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON rockdev.detection_plans,rockdev.detection_cells,rockdev.detection_controls TO %I',role);
      EXECUTE format('GRANT SELECT,INSERT ON rockdev.detection_receipts,rockdev.detection_priority_requests,rockdev.detection_events TO %I',role);
    END IF;
  END LOOP;
END $$;
