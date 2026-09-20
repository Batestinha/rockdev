CREATE TABLE rockdev.scanning_plan_revisions (
  revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,request_id uuid NOT NULL UNIQUE,
  request_sha256 text NOT NULL,expected_revision bigint NOT NULL,plan jsonb NOT NULL,inputs jsonb NOT NULL,
  actor_user_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.scanning_plan_grid (
  revision bigint NOT NULL REFERENCES rockdev.scanning_plan_revisions(revision),cell_x integer NOT NULL,cell_y integer NOT NULL,
  facts jsonb NOT NULL DEFAULT '{}',PRIMARY KEY(revision,cell_x,cell_y)
);
CREATE TABLE rockdev.scanning_plan_points (
  revision bigint NOT NULL REFERENCES rockdev.scanning_plan_revisions(revision),id uuid NOT NULL,
  location public.geometry(Point,4326) NOT NULL,PRIMARY KEY(revision,id)
);
CREATE INDEX scanning_plan_points_geometry ON rockdev.scanning_plan_points USING gist(location);
CREATE TABLE rockdev.scanning_plan_builds (
  revision bigint PRIMARY KEY REFERENCES rockdev.scanning_plan_revisions(revision),
  state text NOT NULL DEFAULT 'BUILDING' CHECK(state IN ('BUILDING','READY','FAILED')),
  cursor_x integer,cursor_y integer,total integer NOT NULL,evaluated integer NOT NULL DEFAULT 0,
  assigned integer NOT NULL DEFAULT 0,overlap_count integer NOT NULL DEFAULT 0,unresolved integer NOT NULL DEFAULT 0,
  partial integer NOT NULL DEFAULT 0,fully_excluded integer NOT NULL DEFAULT 0,excluded_square_metres float NOT NULL DEFAULT 0,
  sha256 text,failure text,updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.scanning_plan_stages (
  revision bigint NOT NULL REFERENCES rockdev.scanning_plan_revisions(revision),id uuid NOT NULL,
  parent_id uuid,name text NOT NULL,kind text NOT NULL CHECK(kind IN ('GROUP','STAGE')),ordinal integer NOT NULL,
  enabled boolean NOT NULL,pause_after_completion boolean NOT NULL,outward boolean NOT NULL,
  ancestors uuid[] NOT NULL,selector jsonb,rules jsonb NOT NULL,PRIMARY KEY(revision,id),
  FOREIGN KEY(revision,parent_id) REFERENCES rockdev.scanning_plan_stages(revision,id) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE rockdev.scanning_plan_cells (
  revision bigint NOT NULL REFERENCES rockdev.scanning_plan_revisions(revision),cell_x integer NOT NULL,cell_y integer NOT NULL,
  stage_id uuid,band integer NOT NULL,distance_metres float NOT NULL,score integer NOT NULL,
  matches uuid[] NOT NULL,unknown_conditions jsonb NOT NULL,decision jsonb NOT NULL,mask jsonb NOT NULL,
  PRIMARY KEY(revision,cell_x,cell_y),FOREIGN KEY(revision,stage_id) REFERENCES rockdev.scanning_plan_stages(revision,id)
);
CREATE INDEX scanning_plan_cell_order ON rockdev.scanning_plan_cells(revision,stage_id,band,score DESC,distance_metres,cell_x,cell_y);
CREATE TABLE rockdev.scanning_executions (
  id uuid PRIMARY KEY,revision bigint NOT NULL UNIQUE REFERENCES rockdev.scanning_plan_revisions(revision),
  applied_by uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.scanning_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),execution_id uuid REFERENCES rockdev.scanning_executions(id),
  revision bigint NOT NULL DEFAULT 0,paused boolean NOT NULL DEFAULT false,pause_generation bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO rockdev.scanning_control(singleton) VALUES(true);
CREATE TABLE rockdev.scanning_stage_progress (
  execution_id uuid NOT NULL REFERENCES rockdev.scanning_executions(id),stage_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'WAITING' CHECK(state IN ('WAITING','ACTIVE','COMPLETED')),
  total integer NOT NULL DEFAULT 0,resolved integer NOT NULL DEFAULT 0,scanned integer NOT NULL DEFAULT 0,
  skipped integer NOT NULL DEFAULT 0,unavailable integer NOT NULL DEFAULT 0,blocked integer NOT NULL DEFAULT 0,
  partial integer NOT NULL DEFAULT 0,excluded_square_metres float NOT NULL DEFAULT 0,completed_at timestamptz,
  PRIMARY KEY(execution_id,stage_id),CHECK(resolved<=total)
);
CREATE TABLE rockdev.scanning_cell_progress (
  execution_id uuid NOT NULL REFERENCES rockdev.scanning_executions(id),cell_x integer NOT NULL,cell_y integer NOT NULL,
  stage_id uuid NOT NULL,state text NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','SCANNED','SKIPPED','UNAVAILABLE','BLOCKED')),
  reason text,detail jsonb NOT NULL DEFAULT '{}',updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(execution_id,cell_x,cell_y),FOREIGN KEY(execution_id,stage_id) REFERENCES rockdev.scanning_stage_progress(execution_id,stage_id)
);
CREATE INDEX scanning_cell_unresolved ON rockdev.scanning_cell_progress(execution_id,stage_id,cell_x,cell_y) WHERE state IN ('PENDING','BLOCKED');
CREATE TABLE rockdev.scanning_dirty_cells (
  cell_x integer NOT NULL,cell_y integer NOT NULL,changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(cell_x,cell_y)
);
CREATE TABLE rockdev.scanning_manual_batches (
  id uuid PRIMARY KEY,actor_user_id uuid NOT NULL,request_sha256 text NOT NULL,pause_after_completion boolean NOT NULL DEFAULT true,
  inputs jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.scanning_manual_cells (
  request_id uuid NOT NULL REFERENCES rockdev.scanning_manual_batches(id),cell_x integer NOT NULL,cell_y integer NOT NULL,
  mask jsonb NOT NULL,state text NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','SCANNED','SKIPPED','UNAVAILABLE','BLOCKED')),
  reason text,detail jsonb NOT NULL DEFAULT '{}',PRIMARY KEY(request_id,cell_x,cell_y)
);
CREATE INDEX scanning_manual_pending ON rockdev.scanning_manual_cells(cell_x,cell_y,request_id) WHERE state IN ('PENDING','BLOCKED');
CREATE TABLE rockdev.scanning_manual_progress (
  request_id uuid PRIMARY KEY REFERENCES rockdev.scanning_manual_batches(id),completed_at timestamptz
);
CREATE TABLE rockdev.scanning_commands (
  id uuid PRIMARY KEY,kind text NOT NULL,actor_user_id uuid NOT NULL,request_sha256 text NOT NULL,response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.scanning_administrative_skips (
  request_id uuid NOT NULL REFERENCES rockdev.scanning_commands(id),execution_id uuid NOT NULL REFERENCES rockdev.scanning_executions(id),
  cell_x integer NOT NULL,cell_y integer NOT NULL,reason text NOT NULL,PRIMARY KEY(request_id,cell_x,cell_y)
);
CREATE INDEX scanning_administrative_skips_cell ON rockdev.scanning_administrative_skips(execution_id,cell_x,cell_y);
CREATE TABLE rockdev.scanning_completion_events (
  sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,id uuid PRIMARY KEY,
  execution_id uuid REFERENCES rockdev.scanning_executions(id),stage_id uuid,
  manual_request_id uuid REFERENCES rockdev.scanning_manual_batches(id),name text NOT NULL,
  counts jsonb NOT NULL,paused boolean NOT NULL,pause_generation bigint NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK((execution_id IS NOT NULL AND stage_id IS NOT NULL AND manual_request_id IS NULL)
    OR (execution_id IS NULL AND stage_id IS NULL AND manual_request_id IS NOT NULL))
);
CREATE UNIQUE INDEX scanning_stage_completion_once ON rockdev.scanning_completion_events(execution_id,stage_id) WHERE execution_id IS NOT NULL;
CREATE UNIQUE INDEX scanning_manual_completion_once ON rockdev.scanning_completion_events(manual_request_id) WHERE manual_request_id IS NOT NULL;
CREATE TABLE rockdev.scanning_notification_reads (
  actor_user_id uuid NOT NULL,event_id uuid NOT NULL REFERENCES rockdev.scanning_completion_events(id),
  read_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(actor_user_id,event_id)
);
CREATE TABLE rockdev.scanning_notification_watermarks (
  actor_user_id uuid PRIMARY KEY,sequence bigint NOT NULL DEFAULT 0,read_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
-- Immutable source/job decisions are retained independently of current scheduling.
CREATE TABLE rockdev.scanning_job_decisions (
  job_id uuid PRIMARY KEY REFERENCES rockdev.discovery_jobs(id),execution_id uuid REFERENCES rockdev.scanning_executions(id),
  stage_id uuid,manual_request_ids uuid[] NOT NULL,decision jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.scanning_registration_passes (
  execution_id uuid NOT NULL REFERENCES rockdev.scanning_executions(id),stage_id uuid NOT NULL,source_sha256 text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(execution_id,stage_id,source_sha256)
);

CREATE FUNCTION rockdev.scanning_cell_progress_count() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE old_state text:=CASE WHEN TG_OP='UPDATE' THEN OLD.state ELSE 'PENDING' END;
BEGIN
  IF NEW.state=old_state THEN RETURN NEW;END IF;
  UPDATE rockdev.scanning_stage_progress p SET
    resolved=resolved+(NEW.state IN ('SCANNED','SKIPPED','UNAVAILABLE'))::int-(old_state IN ('SCANNED','SKIPPED','UNAVAILABLE'))::int,
    scanned=scanned+(NEW.state='SCANNED')::int-(old_state='SCANNED')::int,
    skipped=skipped+(NEW.state='SKIPPED')::int-(old_state='SKIPPED')::int,
    unavailable=unavailable+(NEW.state='UNAVAILABLE')::int-(old_state='UNAVAILABLE')::int,
    blocked=blocked+(NEW.state='BLOCKED')::int-(old_state='BLOCKED')::int
  FROM rockdev.scanning_executions e JOIN rockdev.scanning_plan_stages s ON s.revision=e.revision AND s.id=NEW.stage_id
  WHERE p.execution_id=NEW.execution_id AND e.id=NEW.execution_id AND (p.stage_id=NEW.stage_id OR p.stage_id=ANY(s.ancestors));
  RETURN NEW;
END $fn$;
CREATE TRIGGER scanning_cell_progress_count AFTER INSERT OR UPDATE OF state ON rockdev.scanning_cell_progress
  FOR EACH ROW EXECUTE FUNCTION rockdev.scanning_cell_progress_count();

CREATE FUNCTION rockdev.scanning_job_dirty() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE preparation jsonb;bounds jsonb;
BEGIN
  preparation:=CASE WHEN NEW.kind='PUBLISH_MAP_LAYERS' THEN NEW.payload->'preparation' ELSE coalesce(NEW.payload->'terrain',NEW.payload->'imagery') END;
  IF preparation->'source'->>'nativeCrs'='EPSG:3763' THEN
    bounds:=preparation->'cell'->'bounds';
    INSERT INTO rockdev.scanning_dirty_cells(cell_x,cell_y) VALUES(floor((bounds->>0)::float/512),floor((bounds->>1)::float/512))
      ON CONFLICT(cell_x,cell_y) DO UPDATE SET changed_at=clock_timestamp();
  END IF;RETURN NEW;
END $fn$;
CREATE TRIGGER scanning_job_dirty AFTER INSERT OR UPDATE OF state,checkpoint,failure_code ON rockdev.discovery_jobs
  FOR EACH ROW EXECUTE FUNCTION rockdev.scanning_job_dirty();

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['scanning_plan_grid','scanning_plan_points','scanning_plan_revisions','scanning_plan_stages','scanning_plan_cells','scanning_executions','scanning_manual_batches',
    'scanning_commands','scanning_administrative_skips','scanning_completion_events','scanning_job_decisions','scanning_registration_passes'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_immutable',t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_no_truncate',t);
    EXECUTE format('REVOKE ALL ON rockdev.%I FROM PUBLIC',t);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN EXECUTE format('GRANT SELECT,INSERT ON rockdev.%I TO rockdev_api',t);END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT,UPDATE,DELETE ON rockdev.scanning_dirty_cells TO rockdev_api;
    GRANT SELECT,INSERT,UPDATE ON rockdev.scanning_plan_builds,rockdev.scanning_control,rockdev.scanning_stage_progress,
      rockdev.scanning_cell_progress,rockdev.scanning_manual_cells,rockdev.scanning_manual_progress,rockdev.scanning_notification_reads,
      rockdev.scanning_notification_watermarks TO rockdev_api;
    GRANT USAGE,SELECT ON SEQUENCE rockdev.scanning_plan_revisions_revision_seq,rockdev.scanning_completion_events_sequence_seq TO rockdev_api;
  END IF;
END $$;
