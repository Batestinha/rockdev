-- Release 1 replaces automatic scanning plans with durable manual selections.
-- Dataset names are rows; adapter keys are deployment capabilities. No source
-- package (SNAC, REFLOA, or otherwise) is embedded in application logic.

CREATE TABLE rockdev.scanning_source_packages (
  id uuid PRIMARY KEY,key text NOT NULL UNIQUE,label text NOT NULL,
  adapter_key text NOT NULL,adapter_kind text NOT NULL CHECK(adapter_kind IN ('STRUCTURED_FILE','LIVE_SERVICE')),
  adapter_config jsonb NOT NULL DEFAULT '{}',refresh_days integer NOT NULL DEFAULT 30 CHECK(refresh_days BETWEEN 1 AND 3650),
  enabled boolean NOT NULL DEFAULT true,revision bigint NOT NULL DEFAULT 1 CHECK(revision>0),
  active_snapshot_id uuid,last_complete_at timestamptz,next_refresh_at timestamptz,
  created_by uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(key~'^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$'),CHECK(length(label) BETWEEN 1 AND 200),
  CHECK(jsonb_typeof(adapter_config)='object')
);
CREATE TABLE rockdev.scanning_source_snapshots (
  id uuid PRIMARY KEY,source_id uuid NOT NULL REFERENCES rockdev.scanning_source_packages(id),
  state text NOT NULL CHECK(state IN ('PENDING','COMPLETE','FAILED')),reason text NOT NULL CHECK(reason IN ('ON_DEMAND','SCHEDULED')),
  acquired_at timestamptz NOT NULL,completed_at timestamptz,sha256 text,source_version text,feature_count bigint NOT NULL DEFAULT 0,
  failure text,requested_by uuid,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK((state='PENDING' AND completed_at IS NULL AND sha256 IS NULL AND failure IS NULL)
    OR (state='COMPLETE' AND completed_at IS NOT NULL AND sha256~'^[a-f0-9]{64}$' AND failure IS NULL)
    OR (state='FAILED' AND completed_at IS NOT NULL AND sha256 IS NULL AND length(failure)>0)),
  CHECK(feature_count>=0)
);
ALTER TABLE rockdev.scanning_source_packages ADD CONSTRAINT scanning_source_active_snapshot
  FOREIGN KEY(active_snapshot_id) REFERENCES rockdev.scanning_source_snapshots(id);
CREATE TABLE rockdev.scanning_source_features (
  snapshot_id uuid NOT NULL REFERENCES rockdev.scanning_source_snapshots(id),feature_key text NOT NULL,name text NOT NULL,
  properties jsonb NOT NULL DEFAULT '{}',geometry public.geometry(MultiPolygon,4326) NOT NULL,
  PRIMARY KEY(snapshot_id,feature_key),CHECK(length(feature_key) BETWEEN 1 AND 500),CHECK(length(name) BETWEEN 1 AND 500),
  CHECK(jsonb_typeof(properties)='object'),CHECK(NOT ST_IsEmpty(geometry))
);
CREATE INDEX scanning_source_features_geometry ON rockdev.scanning_source_features USING gist(geometry);
CREATE INDEX scanning_source_snapshots_source ON rockdev.scanning_source_snapshots(source_id,created_at DESC,id);
CREATE UNIQUE INDEX scanning_source_one_pending_refresh ON rockdev.scanning_source_snapshots(source_id) WHERE state='PENDING';

CREATE TABLE rockdev.scanning_selection_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),queue_generation bigint NOT NULL DEFAULT 0,
  paused boolean NOT NULL DEFAULT false,updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO rockdev.scanning_selection_control(singleton) VALUES(true);
CREATE TABLE rockdev.scanning_selections (
  id uuid PRIMARY KEY,actor_user_id uuid NOT NULL,name text NOT NULL,kind text NOT NULL CHECK(kind IN ('FRESH','MAINTENANCE')),
  state text NOT NULL CHECK(state IN ('DRAFT','QUEUED','PAUSED','CANCELLED','COMPLETED')),
  geology_filter boolean NOT NULL DEFAULT true,settlement_filter boolean NOT NULL DEFAULT true,
  pause_after_completion boolean NOT NULL DEFAULT false,revision bigint NOT NULL DEFAULT 1 CHECK(revision>0),queue_position bigint,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),completed_at timestamptz,
  CHECK(length(name) BETWEEN 1 AND 200),
  CHECK((state IN ('QUEUED','PAUSED') AND queue_position IS NOT NULL) OR state NOT IN ('QUEUED','PAUSED')),
  CHECK((state='COMPLETED')=(completed_at IS NOT NULL))
);
CREATE INDEX scanning_selections_queue ON rockdev.scanning_selections(
  (CASE kind WHEN 'FRESH' THEN 0 ELSE 1 END),queue_position,id) WHERE state='QUEUED';
CREATE TABLE rockdev.scanning_selection_cells (
  selection_id uuid NOT NULL REFERENCES rockdev.scanning_selections(id),cell_x integer NOT NULL,cell_y integer NOT NULL,
  origin text NOT NULL CHECK(origin IN ('FREE','GEOMETRY','SOURCE','MIGRATED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(selection_id,cell_x,cell_y)
);
CREATE INDEX scanning_selection_cells_cell ON rockdev.scanning_selection_cells(cell_x,cell_y,selection_id);
CREATE TABLE rockdev.scanning_selection_sources (
  selection_id uuid NOT NULL REFERENCES rockdev.scanning_selections(id),snapshot_id uuid NOT NULL REFERENCES rockdev.scanning_source_snapshots(id),
  whole_dataset boolean NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(selection_id,snapshot_id)
);
CREATE TABLE rockdev.scanning_selection_source_features (
  selection_id uuid NOT NULL,snapshot_id uuid NOT NULL,feature_key text NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(selection_id,snapshot_id,feature_key),
  FOREIGN KEY(selection_id,snapshot_id) REFERENCES rockdev.scanning_selection_sources(selection_id,snapshot_id),
  FOREIGN KEY(snapshot_id,feature_key) REFERENCES rockdev.scanning_source_features(snapshot_id,feature_key)
);
CREATE TABLE rockdev.scanning_selection_batches (
  selection_id uuid NOT NULL REFERENCES rockdev.scanning_selections(id),batch_id uuid NOT NULL UNIQUE REFERENCES rockdev.scanning_manual_batches(id),
  active boolean NOT NULL,prepared boolean NOT NULL DEFAULT true,selection_revision bigint NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(selection_id,batch_id)
);
CREATE UNIQUE INDEX scanning_selection_one_active_batch ON rockdev.scanning_selection_batches(selection_id) WHERE active;
CREATE TABLE rockdev.scanning_selection_commands (
  request_id uuid PRIMARY KEY,selection_id uuid,actor_user_id uuid NOT NULL,kind text NOT NULL,request_sha256 text NOT NULL,
  response jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.scanning_selection_audit (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,selection_id uuid NOT NULL,revision bigint NOT NULL,
  actor_user_id uuid NOT NULL,action text NOT NULL,detail jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(selection_id,revision)
);
CREATE TABLE rockdev.scanning_selection_admissions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  selection_id uuid NOT NULL,batch_id uuid NOT NULL,selection_revision bigint NOT NULL,
  job_id uuid REFERENCES rockdev.discovery_jobs(id),acquisition_cell_id uuid REFERENCES rockdev.national_acquisition_cells(id),
  decision jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY(selection_id,batch_id) REFERENCES rockdev.scanning_selection_batches(selection_id,batch_id),
  CHECK((job_id IS NOT NULL)::integer+(acquisition_cell_id IS NOT NULL)::integer=1),
  UNIQUE(batch_id,job_id),UNIQUE(batch_id,acquisition_cell_id)
);

-- This set is the complete maintenance envelope. New boundary/source
-- snapshots never write it: only an explicit fresh selection or migrated
-- completed work can add a cell.
CREATE TABLE rockdev.scanning_selected_cell_lineage (
  cell_x integer NOT NULL,cell_y integer NOT NULL,first_selection_id uuid,
  origin text NOT NULL CHECK(origin IN ('MANUAL','MIGRATED_MANUAL','MIGRATED_AUTOMATIC')),
  selected_at timestamptz NOT NULL DEFAULT clock_timestamp(),last_completed_at timestamptz,
  PRIMARY KEY(cell_x,cell_y)
);

-- Retain existing manual work as independently controllable selections.
INSERT INTO rockdev.scanning_selections(id,actor_user_id,name,kind,state,geology_filter,settlement_filter,pause_after_completion,
  revision,queue_position,created_at,updated_at,completed_at)
SELECT b.id,b.actor_user_id,'Migrated manual selection','FRESH',
  CASE WHEN a.request_id IS NOT NULL THEN 'CANCELLED' WHEN p.completed_at IS NULL THEN 'QUEUED' ELSE 'COMPLETED' END,
  jsonb_array_length(coalesce(b.inputs->'geologySnapshotIds','[]'))>0,b.inputs->>'settlementSnapshotId' IS NOT NULL,
  b.pause_after_completion,1,CASE WHEN p.completed_at IS NULL AND a.request_id IS NULL THEN coalesce(o.position,0) END,
  b.created_at,coalesce(a.withdrawn_at,b.created_at),CASE WHEN a.request_id IS NULL THEN p.completed_at END
FROM rockdev.scanning_manual_batches b JOIN rockdev.scanning_manual_progress p ON p.request_id=b.id
LEFT JOIN rockdev.scanning_manual_order o ON o.request_id=b.id
LEFT JOIN rockdev.scanning_manual_amendments a ON a.request_id=b.id;
INSERT INTO rockdev.scanning_selection_cells(selection_id,cell_x,cell_y,origin,created_at)
SELECT request_id,cell_x,cell_y,'MIGRATED',coalesce((SELECT created_at FROM rockdev.scanning_manual_batches b WHERE b.id=m.request_id),clock_timestamp())
FROM rockdev.scanning_manual_cells m;
INSERT INTO rockdev.scanning_selection_batches(selection_id,batch_id,active,selection_revision)
SELECT b.id,b.id,p.completed_at IS NULL AND a.request_id IS NULL,1
FROM rockdev.scanning_manual_batches b JOIN rockdev.scanning_manual_progress p ON p.request_id=b.id
LEFT JOIN rockdev.scanning_manual_amendments a ON a.request_id=b.id;
INSERT INTO rockdev.scanning_selection_audit(selection_id,revision,actor_user_id,action,detail,created_at)
SELECT id,1,actor_user_id,'MIGRATED',jsonb_build_object('batchId',id),created_at FROM rockdev.scanning_manual_batches;
INSERT INTO rockdev.scanning_selected_cell_lineage(cell_x,cell_y,first_selection_id,origin,selected_at,last_completed_at)
SELECT m.cell_x,m.cell_y,min(m.request_id::text)::uuid,'MIGRATED_MANUAL',min(b.created_at),max(p.completed_at) FILTER(WHERE m.state='SCANNED')
FROM rockdev.scanning_manual_cells m JOIN rockdev.scanning_manual_batches b ON b.id=m.request_id
JOIN rockdev.scanning_manual_progress p ON p.request_id=b.id GROUP BY m.cell_x,m.cell_y
ON CONFLICT(cell_x,cell_y) DO NOTHING;
INSERT INTO rockdev.scanning_selected_cell_lineage(cell_x,cell_y,origin,last_completed_at)
SELECT cell_x,cell_y,'MIGRATED_AUTOMATIC',max(updated_at) FROM rockdev.scanning_cell_progress WHERE state='SCANNED'
GROUP BY cell_x,cell_y ON CONFLICT(cell_x,cell_y) DO UPDATE SET last_completed_at=greatest(rockdev.scanning_selected_cell_lineage.last_completed_at,excluded.last_completed_at);
-- Preserve completed pre-plan requests as history; incomplete requests remain
-- recoverable drafts. Do not invent their missing historical frozen inputs.
INSERT INTO rockdev.scanning_selections(id,actor_user_id,name,kind,state,created_at,updated_at,completed_at)
SELECT c.id,c.actor_user_id,'Recovered manual selection','FRESH',
  CASE WHEN history.complete THEN 'COMPLETED' ELSE 'DRAFT' END,c.created_at,history.updated_at,
  CASE WHEN history.complete THEN history.updated_at END
FROM rockdev.discovery_manual_scan_commands c JOIN LATERAL(
  SELECT bool_and(m.state IN ('READY','COMPLETED','SKIPPED','NO_DATA')) complete,max(m.updated_at) updated_at
  FROM rockdev.discovery_manual_scan_cells m WHERE m.request_id=c.id HAVING count(*)>0
) history ON true WHERE NOT EXISTS(SELECT 1 FROM rockdev.scanning_selections s WHERE s.id=c.id);
INSERT INTO rockdev.scanning_selection_cells(selection_id,cell_x,cell_y,origin,created_at)
SELECT request_id,cell_x,cell_y,'MIGRATED',requested_at FROM rockdev.discovery_manual_scan_cells ON CONFLICT DO NOTHING;
INSERT INTO rockdev.scanning_selection_audit(selection_id,revision,actor_user_id,action,detail,created_at)
SELECT s.id,1,s.actor_user_id,'RECOVERED_LEGACY',jsonb_build_object('legacyRequestId',s.id),s.created_at
FROM rockdev.scanning_selections s WHERE NOT EXISTS(SELECT 1 FROM rockdev.scanning_selection_audit a WHERE a.selection_id=s.id);
INSERT INTO rockdev.scanning_selected_cell_lineage(cell_x,cell_y,first_selection_id,origin,selected_at,last_completed_at)
SELECT cell_x,cell_y,request_id,'MIGRATED_MANUAL',requested_at,CASE WHEN state IN ('READY','COMPLETED') THEN updated_at END
FROM rockdev.discovery_manual_scan_cells ON CONFLICT(cell_x,cell_y) DO NOTHING;
INSERT INTO rockdev.scanning_selected_cell_lineage(cell_x,cell_y,origin,last_completed_at)
SELECT m.cell_x,m.cell_y,'MIGRATED_AUTOMATIC',max(m.recorded_at)
FROM rockdev.discovery_scan_metrics m JOIN rockdev.discovery_jobs j ON j.id=m.scan_job_id
WHERE m.native_crs=3763 AND m.valid_core_pixels>0 AND j.state='COMPLETED' AND j.territory='MAINLAND'
GROUP BY m.cell_x,m.cell_y ON CONFLICT(cell_x,cell_y) DO UPDATE
  SET last_completed_at=greatest(rockdev.scanning_selected_cell_lineage.last_completed_at,excluded.last_completed_at);

-- Hard fence the automatic frontier. Historical plans and receipts stay
-- readable, but no old stage can authorize new acquisition or scan work.
UPDATE rockdev.discovery_scan_control SET automatic_scanning=false,updated_at=clock_timestamp() WHERE territory='MAINLAND';
UPDATE rockdev.scanning_control SET execution_id=NULL,paused=false,updated_at=clock_timestamp();
CREATE FUNCTION rockdev.scanning_manual_only() RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT true $$;
CREATE OR REPLACE FUNCTION rockdev.discovery_automatic_scanning() RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT false
$$;

CREATE OR REPLACE FUNCTION rockdev.scanning_manual_ready(batch uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM rockdev.scanning_selection_batches link
 JOIN rockdev.scanning_selections selected ON selected.id=link.selection_id
 JOIN rockdev.scanning_selection_control control ON control.singleton
 JOIN rockdev.scanning_manual_progress progress ON progress.request_id=link.batch_id
 WHERE link.batch_id=$1 AND link.active AND link.prepared AND selected.state='QUEUED' AND progress.completed_at IS NULL AND NOT control.paused
   AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_selection_batches earlier_link
     JOIN rockdev.scanning_selections earlier ON earlier.id=earlier_link.selection_id
     JOIN rockdev.scanning_manual_progress earlier_progress ON earlier_progress.request_id=earlier_link.batch_id
     WHERE earlier_link.active AND earlier.state='QUEUED' AND earlier_progress.completed_at IS NULL
       AND (CASE earlier.kind WHEN 'FRESH' THEN 0 ELSE 1 END,earlier.queue_position,earlier.id)
          <(CASE selected.kind WHEN 'FRESH' THEN 0 ELSE 1 END,selected.queue_position,selected.id)))
$$;
CREATE OR REPLACE FUNCTION rockdev.scanning_manual_ready() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM rockdev.scanning_selection_batches WHERE active AND rockdev.scanning_manual_ready(batch_id))
$$;
CREATE OR REPLACE FUNCTION rockdev.scanning_stage_allowed(stage uuid) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT false $$;

CREATE OR REPLACE FUNCTION rockdev.scanning_cell_allowed(x integer,y integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT NOT EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused)
 AND EXISTS(SELECT 1 FROM rockdev.scanning_manual_cells m WHERE m.cell_x=x AND m.cell_y=y
   AND m.state IN ('PENDING','BLOCKED') AND rockdev.scanning_manual_ready(m.request_id)
   AND NOT (m.mask->>'fullyExcluded')::boolean)
$$;
CREATE OR REPLACE FUNCTION rockdev.scanning_acquisition_allowed(x integer,y integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT NOT EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused)
 AND EXISTS(SELECT 1 FROM rockdev.scanning_manual_cells m WHERE m.state IN ('PENDING','BLOCKED')
   AND rockdev.scanning_manual_ready(m.request_id) AND NOT (m.mask->>'fullyExcluded')::boolean
   AND m.cell_x BETWEEN floor(x*8000.0/512)::int AND ceil((x+1)*8000.0/512)::int-1
   AND m.cell_y BETWEEN floor(y*8000.0/512)::int AND ceil((y+1)*8000.0/512)::int-1)
$$;
CREATE OR REPLACE FUNCTION rockdev.scanning_acquisition_allowed(x integer,y integer,plan uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT NOT EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused)
 AND EXISTS(SELECT 1 FROM rockdev.scanning_manual_cells m JOIN rockdev.scanning_manual_batches b ON b.id=m.request_id
   WHERE rockdev.scanning_manual_ready(m.request_id) AND b.inputs->>'acquisitionPlanId'=$3::text
   AND m.state IN ('PENDING','BLOCKED') AND NOT (m.mask->>'fullyExcluded')::boolean
   AND m.cell_x BETWEEN floor(x*8000.0/512)::int AND ceil((x+1)*8000.0/512)::int-1
   AND m.cell_y BETWEEN floor(y*8000.0/512)::int AND ceil((y+1)*8000.0/512)::int-1)
$$;
CREATE OR REPLACE FUNCTION rockdev.discovery_manual_acquisition(x integer,y integer) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT rockdev.scanning_acquisition_allowed(x,y)
$$;
CREATE OR REPLACE FUNCTION rockdev.scanning_scan_selected(payload jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE preparation jsonb:=payload->'terrain';selected_x integer;selected_y integer;candidate record;
BEGIN
 IF NOT (payload ? 'terrain') OR payload ? 'imagery' OR payload->'models' ? 'visual' THEN RETURN false;END IF;
 selected_x:=floor((preparation->'cell'->'bounds'->>0)::float/512)::integer;
 selected_y:=floor((preparation->'cell'->'bounds'->>1)::float/512)::integer;
 FOR candidate IN SELECT b.inputs,m.mask FROM rockdev.scanning_manual_cells m
   JOIN rockdev.scanning_manual_batches b ON b.id=m.request_id
   WHERE rockdev.scanning_manual_ready(m.request_id) AND m.cell_x=selected_x AND m.cell_y=selected_y
     AND m.state IN ('PENDING','BLOCKED') AND NOT (m.mask->>'fullyExcluded')::boolean LOOP
   IF rockdev.scanning_source_selected(preparation->>'sourceManifestSha256',candidate.inputs)
     AND rockdev.scanning_payload_compatible(payload,candidate.inputs,candidate.mask) THEN RETURN true;END IF;
 END LOOP;
 RETURN false;
END $$;

-- A null legacy execution is no longer the pre-plan permissive mode. Retain
-- the existing raw-input admission wrapper, but replace its policy decision.
CREATE OR REPLACE FUNCTION rockdev.scanning_job_selected(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
BEGIN
 IF j.territory<>'MAINLAND' THEN RETURN rockdev.scanning_job_allowed_v256(j);END IF;
 IF NOT rockdev.discovery_scanner_job_active(j) THEN RETURN false;END IF;
 IF j.kind IN ('TRAIN','EVALUATE') THEN RETURN true;END IF;
 IF EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused) THEN RETURN false;END IF;
 IF j.kind='REGISTER_SOURCE' THEN RETURN coalesce((SELECT rockdev.scanning_acquisition_allowed(a.cell_x,a.cell_y,a.plan_id)
   FROM rockdev.national_acquisition_cells a WHERE a.id::text=j.payload->>'cellId'),false);END IF;
 IF j.kind='SCAN' THEN RETURN rockdev.scanning_scan_selected(j.payload);END IF;
 RETURN false;
END $$;
CREATE OR REPLACE FUNCTION rockdev.discovery_acquisition_advances_geography(a rockdev.national_acquisition_cells) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT rockdev.scanning_acquisition_allowed(a.cell_x,a.cell_y,a.plan_id) AND NOT EXISTS(
   SELECT 1 FROM rockdev.discovery_jobs j WHERE j.territory='MAINLAND' AND j.kind IN ('SCAN','REGISTER_SOURCE')
   AND j.state IN ('QUEUED','RUNNING') AND (j.state='RUNNING' OR j.retry_after<=clock_timestamp()) AND rockdev.scanning_job_selected(j))
$$;
CREATE OR REPLACE FUNCTION rockdev.discovery_job_request_at(j rockdev.discovery_jobs) RETURNS timestamptz
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE requested timestamptz;
BEGIN
 IF NOT rockdev.scanning_job_selected(j) OR j.kind NOT IN ('SCAN','REGISTER_SOURCE') THEN RETURN NULL;END IF;
 SELECT min(b.created_at) INTO requested FROM rockdev.scanning_manual_batches b WHERE rockdev.scanning_manual_ready(b.id);
 RETURN requested;
END $$;
CREATE OR REPLACE FUNCTION rockdev.discovery_geographic_cell_order(x integer,y integer) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT '{"phase":0,"band":0,"score":0,"distance":0,"regions":[]}'::jsonb $$;
CREATE OR REPLACE FUNCTION rockdev.discovery_geographic_acquisition_order(a rockdev.national_acquisition_cells) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT rockdev.discovery_geographic_cell_order(0,0) $$;
CREATE OR REPLACE FUNCTION rockdev.discovery_geographic_job_order(j rockdev.discovery_jobs) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$ SELECT rockdev.discovery_geographic_cell_order(0,0) $$;
CREATE OR REPLACE FUNCTION rockdev.scanning_legacy_write_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN RAISE EXCEPTION 'scanning_selection_upgrade_required: use persistent manual selections' USING ERRCODE='55000';END $$;

CREATE FUNCTION rockdev.scanning_selection_batch_completed() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE selected rockdev.scanning_selections%ROWTYPE;next_revision bigint;
BEGIN
 IF OLD.completed_at IS NULL AND NEW.completed_at IS NOT NULL THEN
   SELECT s.* INTO selected FROM rockdev.scanning_selection_batches link JOIN rockdev.scanning_selections s ON s.id=link.selection_id
     WHERE link.batch_id=NEW.request_id AND link.active FOR UPDATE OF s;
   IF FOUND THEN
     next_revision:=selected.revision+1;
     UPDATE rockdev.scanning_selections SET state='COMPLETED',queue_position=NULL,completed_at=NEW.completed_at,
       revision=next_revision,updated_at=clock_timestamp() WHERE id=selected.id;
     INSERT INTO rockdev.scanning_selection_audit(selection_id,revision,actor_user_id,action,detail)
       VALUES(selected.id,next_revision,selected.actor_user_id,'COMPLETED',jsonb_build_object('batchId',NEW.request_id));
     UPDATE rockdev.scanning_selected_cell_lineage lineage SET last_completed_at=NEW.completed_at
       FROM rockdev.scanning_selection_cells cell WHERE cell.selection_id=selected.id AND lineage.cell_x=cell.cell_x AND lineage.cell_y=cell.cell_y;
     UPDATE rockdev.scanning_selection_control SET paused=paused OR selected.pause_after_completion,
       queue_generation=queue_generation+1,updated_at=clock_timestamp();
   END IF;
 END IF;RETURN NEW;
END $$;
CREATE TRIGGER scanning_selection_batch_completed AFTER UPDATE OF completed_at ON rockdev.scanning_manual_progress
  FOR EACH ROW EXECUTE FUNCTION rockdev.scanning_selection_batch_completed();

CREATE FUNCTION rockdev.scanning_source_snapshot_terminal_immutable() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF OLD.state<>'PENDING' THEN RAISE EXCEPTION 'terminal source snapshots are immutable' USING ERRCODE='55000';END IF;
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'source snapshots cannot be deleted' USING ERRCODE='55000';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER scanning_source_snapshot_terminal_immutable BEFORE UPDATE OR DELETE ON rockdev.scanning_source_snapshots
  FOR EACH ROW EXECUTE FUNCTION rockdev.scanning_source_snapshot_terminal_immutable();
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['scanning_source_features','scanning_selection_commands','scanning_selection_audit','scanning_selection_admissions'] LOOP
   EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_immutable',t);
   EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_no_truncate',t);
 END LOOP;
END $$;

REVOKE ALL ON rockdev.scanning_source_packages,rockdev.scanning_source_snapshots,rockdev.scanning_source_features,
 rockdev.scanning_selection_control,rockdev.scanning_selections,rockdev.scanning_selection_cells,rockdev.scanning_selection_sources,
 rockdev.scanning_selection_source_features,rockdev.scanning_selection_batches,rockdev.scanning_selection_commands,
 rockdev.scanning_selection_audit,rockdev.scanning_selection_admissions,rockdev.scanning_selected_cell_lineage FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.scanning_selection_batch_completed(),rockdev.scanning_source_snapshot_terminal_immutable(),rockdev.scanning_manual_only() FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 GRANT SELECT,INSERT,UPDATE ON rockdev.scanning_source_packages,rockdev.scanning_source_snapshots TO rockdev_api;
 GRANT SELECT,INSERT ON rockdev.scanning_source_features,rockdev.scanning_selection_commands,rockdev.scanning_selection_audit,rockdev.scanning_selection_admissions TO rockdev_api;
 GRANT SELECT,UPDATE ON rockdev.scanning_selection_control TO rockdev_api;
 GRANT SELECT,INSERT,UPDATE ON rockdev.scanning_selections TO rockdev_api;
 GRANT SELECT,INSERT,UPDATE,DELETE ON rockdev.scanning_selection_cells,rockdev.scanning_selection_sources,
   rockdev.scanning_selection_source_features TO rockdev_api;
 GRANT SELECT,INSERT,UPDATE ON rockdev.scanning_selection_batches TO rockdev_api;
 GRANT SELECT,INSERT,UPDATE ON rockdev.scanning_selected_cell_lineage TO rockdev_api;
 GRANT USAGE,SELECT ON SEQUENCE rockdev.scanning_selection_audit_sequence_seq,rockdev.scanning_selection_admissions_id_seq TO rockdev_api;
 GRANT EXECUTE ON FUNCTION rockdev.scanning_selection_batch_completed(),rockdev.scanning_source_snapshot_terminal_immutable(),rockdev.scanning_manual_only() TO rockdev_api;
END IF;END $$;
