CREATE TABLE rockdev.scanning_acquisition_frontier (
  revision bigint NOT NULL REFERENCES rockdev.scanning_plan_revisions(revision),stage_id uuid NOT NULL,
  cell_x integer NOT NULL,cell_y integer NOT NULL,band integer NOT NULL,score integer NOT NULL,distance_metres float NOT NULL,
  PRIMARY KEY(revision,cell_x,cell_y,stage_id)
);
CREATE TRIGGER scanning_acquisition_frontier_immutable BEFORE UPDATE OR DELETE ON rockdev.scanning_acquisition_frontier
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();

CREATE FUNCTION rockdev.scanning_cell_allowed(x integer,y integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
  SELECT CASE WHEN EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused) THEN false
    WHEN NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL) THEN true
    WHEN EXISTS(SELECT 1 FROM rockdev.scanning_manual_cells m WHERE m.cell_x=x AND m.cell_y=y AND m.state IN ('PENDING','BLOCKED')
      AND NOT (m.mask->>'fullyExcluded')::boolean) THEN true
    ELSE EXISTS(SELECT 1 FROM rockdev.scanning_control c JOIN rockdev.scanning_cell_progress p ON p.execution_id=c.execution_id
      JOIN rockdev.scanning_stage_progress s ON s.execution_id=p.execution_id AND s.stage_id=p.stage_id
      WHERE p.cell_x=x AND p.cell_y=y AND p.state IN ('PENDING','BLOCKED') AND s.state='ACTIVE'
        AND NOT c.paused AND rockdev.discovery_automatic_scanning()) END
$fn$;
CREATE FUNCTION rockdev.scanning_acquisition_allowed(x integer,y integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
  SELECT CASE WHEN EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused) THEN false
    WHEN NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL) THEN true
    WHEN EXISTS(SELECT 1 FROM rockdev.scanning_manual_cells m WHERE m.state IN ('PENDING','BLOCKED') AND NOT (m.mask->>'fullyExcluded')::boolean
      AND m.cell_x BETWEEN floor(x*8000.0/512)::int AND ceil((x+1)*8000.0/512)::int-1
      AND m.cell_y BETWEEN floor(y*8000.0/512)::int AND ceil((y+1)*8000.0/512)::int-1) THEN true
    ELSE EXISTS(SELECT 1 FROM rockdev.scanning_control c JOIN rockdev.scanning_acquisition_frontier a ON a.revision=c.revision
      JOIN rockdev.scanning_stage_progress s ON s.execution_id=c.execution_id AND s.stage_id=a.stage_id
      WHERE a.cell_x=x AND a.cell_y=y AND s.state='ACTIVE' AND NOT c.paused AND rockdev.discovery_automatic_scanning()) END
$fn$;

CREATE FUNCTION rockdev.scanning_payload_compatible(payload jsonb,inputs jsonb,mask jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $fn$
  SELECT
    -- Empty masks are compatible with earlier unmasked outputs. Changes to the
    -- actual excluded footprint require fresh products, even with the same model.
    coalesce(coalesce(payload->'terrain',payload->'imagery')->'scanPolicyMask'->'geometry',
      coalesce(payload->'terrain',payload->'imagery')->'settlementMask','null'::jsonb)=coalesce(mask->'geometry','null'::jsonb)
    AND coalesce(payload->'models','{}'::jsonb)=CASE WHEN payload ? 'terrain'
      THEN coalesce(inputs->'models'->'LIDAR','{}'::jsonb) ELSE coalesce(inputs->'models'->'VISUAL','{}'::jsonb) END
    AND coalesce(payload->'configuration','{}'::jsonb) @> coalesce(inputs->'configuration','{}'::jsonb)
$fn$;
CREATE FUNCTION rockdev.scanning_job_allowed(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $fn$
DECLARE preparation jsonb;x integer;y integer;parent rockdev.discovery_jobs;active_execution uuid;compatible boolean;
BEGIN
  IF j.territory<>'MAINLAND' THEN RETURN true;END IF;
  IF EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused) THEN RETURN false;END IF;
  SELECT execution_id INTO active_execution FROM rockdev.scanning_control;
  IF active_execution IS NULL THEN RETURN true;END IF;
  IF j.kind='REGISTER_SOURCE' THEN
    RETURN coalesce((SELECT rockdev.scanning_acquisition_allowed(a.cell_x,a.cell_y)
      FROM rockdev.national_acquisition_cells a WHERE a.id::text=j.payload->>'cellId'),false);
  ELSIF j.kind='PUBLISH_MAP_LAYERS' THEN
    SELECT * INTO parent FROM rockdev.discovery_jobs WHERE id=(j.payload->>'scanJobId')::uuid;
    -- A scan already admitted under an earlier revision may finish publication.
    IF EXISTS(SELECT 1 FROM rockdev.scanning_job_decisions d WHERE d.job_id=parent.id AND d.execution_id IS DISTINCT FROM active_execution) THEN RETURN true;END IF;
    RETURN rockdev.scanning_job_allowed(parent);
  ELSIF j.kind<>'SCAN' THEN RETURN true;END IF;
  preparation:=coalesce(j.payload->'terrain',j.payload->'imagery');
  x:=floor((preparation->'cell'->'bounds'->>0)::float/512);y:=floor((preparation->'cell'->'bounds'->>1)::float/512);
  IF NOT rockdev.scanning_cell_allowed(x,y) THEN RETURN false;END IF;
  SELECT EXISTS(SELECT 1 FROM rockdev.scanning_manual_cells m JOIN rockdev.scanning_manual_batches b ON b.id=m.request_id
    WHERE m.cell_x=x AND m.cell_y=y AND m.state IN ('PENDING','BLOCKED') AND rockdev.scanning_payload_compatible(j.payload,b.inputs,m.mask))
    OR EXISTS(SELECT 1 FROM rockdev.scanning_control c JOIN rockdev.scanning_plan_revisions r ON r.revision=c.revision
      JOIN rockdev.scanning_plan_cells p ON p.revision=r.revision
      WHERE p.cell_x=x AND p.cell_y=y AND rockdev.scanning_payload_compatible(j.payload,r.inputs,p.mask)) INTO compatible;
  RETURN compatible;
END $fn$;

ALTER FUNCTION rockdev.discovery_job_request_at(rockdev.discovery_jobs) RENAME TO discovery_legacy_job_request_at;
CREATE FUNCTION rockdev.discovery_job_request_at(j rockdev.discovery_jobs) RETURNS timestamptz
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $fn$
DECLARE prep jsonb;parent rockdev.discovery_jobs;requested timestamptz;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL) THEN RETURN rockdev.discovery_legacy_job_request_at(j);END IF;
  IF j.kind='PUBLISH_MAP_LAYERS' THEN
    SELECT * INTO parent FROM rockdev.discovery_jobs WHERE id=(j.payload->>'scanJobId')::uuid;RETURN rockdev.discovery_job_request_at(parent);
  ELSIF j.kind='SCAN' THEN
    prep:=coalesce(j.payload->'terrain',j.payload->'imagery');
    SELECT min(b.created_at) INTO requested FROM rockdev.scanning_manual_batches b JOIN rockdev.scanning_manual_cells m ON m.request_id=b.id
      WHERE m.cell_x=floor((prep->'cell'->'bounds'->>0)::float/512)::int AND m.cell_y=floor((prep->'cell'->'bounds'->>1)::float/512)::int
        AND m.state IN ('PENDING','BLOCKED');
  ELSIF j.kind='REGISTER_SOURCE' THEN
    SELECT min(b.created_at) INTO requested FROM rockdev.scanning_manual_batches b JOIN rockdev.scanning_manual_cells m ON m.request_id=b.id
      JOIN rockdev.national_acquisition_cells a ON a.id::text=j.payload->>'cellId'
      WHERE m.state IN ('PENDING','BLOCKED') AND m.cell_x*512<(a.cell_x+1)*8000 AND (m.cell_x+1)*512>a.cell_x*8000
        AND m.cell_y*512<(a.cell_y+1)*8000 AND (m.cell_y+1)*512>a.cell_y*8000;
  END IF;RETURN requested;
END $fn$;
CREATE OR REPLACE FUNCTION rockdev.discovery_manual_job(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$ SELECT rockdev.discovery_job_request_at(j) IS NOT NULL $$;
ALTER FUNCTION rockdev.discovery_manual_acquisition(integer,integer) RENAME TO discovery_legacy_manual_acquisition;
CREATE FUNCTION rockdev.discovery_manual_acquisition(x integer,y integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL)
    THEN rockdev.discovery_legacy_manual_acquisition(x,y) ELSE EXISTS(
      SELECT 1 FROM rockdev.scanning_manual_cells m WHERE m.state IN ('PENDING','BLOCKED')
      AND m.cell_x*512<(x+1)*8000 AND (m.cell_x+1)*512>x*8000 AND m.cell_y*512<(y+1)*8000 AND (m.cell_y+1)*512>y*8000) END
$fn$;
ALTER FUNCTION rockdev.discovery_geographic_cell_order(integer,integer) RENAME TO discovery_legacy_geographic_cell_order;
CREATE FUNCTION rockdev.discovery_geographic_cell_order(x integer,y integer) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL)
    THEN rockdev.discovery_legacy_geographic_cell_order(x,y)
    ELSE coalesce((SELECT jsonb_build_object('planId',c.execution_id,'revision',c.revision,'phase',s.ordinal,'band',p.band,
      'score',p.score,'distance',p.distance_metres,'regions',jsonb_build_array(s.name))
      FROM rockdev.scanning_control c JOIN rockdev.scanning_plan_cells p ON p.revision=c.revision
      JOIN rockdev.scanning_plan_stages s ON s.revision=p.revision AND s.id=p.stage_id WHERE p.cell_x=x AND p.cell_y=y),
      '{"phase":999999,"band":999999,"score":0,"distance":0,"regions":[]}'::jsonb) END
$fn$;
ALTER FUNCTION rockdev.discovery_geographic_job_order(rockdev.discovery_jobs) RENAME TO discovery_legacy_geographic_job_order;
CREATE FUNCTION rockdev.discovery_geographic_job_order(j rockdev.discovery_jobs) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $fn$
DECLARE prep jsonb;parent rockdev.discovery_jobs;d jsonb;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL) THEN RETURN rockdev.discovery_legacy_geographic_job_order(j);END IF;
  IF j.kind='PUBLISH_MAP_LAYERS' THEN
    SELECT * INTO parent FROM rockdev.discovery_jobs WHERE id=(j.payload->>'scanJobId')::uuid;RETURN rockdev.discovery_geographic_job_order(parent);
  ELSIF j.kind='REGISTER_SOURCE' THEN
    SELECT rockdev.discovery_geographic_acquisition_order(a) INTO d FROM rockdev.national_acquisition_cells a WHERE a.id::text=j.payload->>'cellId';RETURN d;
  ELSE prep:=coalesce(j.payload->'terrain',j.payload->'imagery');
    RETURN rockdev.discovery_geographic_cell_order(floor((prep->'cell'->'bounds'->>0)::float/512)::int,floor((prep->'cell'->'bounds'->>1)::float/512)::int);
  END IF;
END $fn$;
ALTER FUNCTION rockdev.discovery_geographic_acquisition_order(rockdev.national_acquisition_cells) RENAME TO discovery_legacy_geographic_acquisition_order;
CREATE FUNCTION rockdev.discovery_geographic_acquisition_order(a rockdev.national_acquisition_cells) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
  SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL)
    THEN rockdev.discovery_legacy_geographic_acquisition_order(a) ELSE coalesce((
      SELECT jsonb_build_object('planId',c.execution_id,'phase',s.ordinal,'band',f.band,'score',f.score,'distance',f.distance_metres,'regions',jsonb_build_array(s.name))
      FROM rockdev.scanning_control c JOIN rockdev.scanning_acquisition_frontier f ON f.revision=c.revision
      JOIN rockdev.scanning_plan_stages s ON s.revision=f.revision AND s.id=f.stage_id
      JOIN rockdev.scanning_stage_progress p ON p.execution_id=c.execution_id AND p.stage_id=s.id
      WHERE f.cell_x=a.cell_x AND f.cell_y=a.cell_y AND p.state='ACTIVE' ORDER BY s.ordinal,f.band,f.score DESC,f.distance_metres LIMIT 1),
      '{"phase":999999,"band":999999,"score":0,"distance":0,"regions":[]}'::jsonb) END
$fn$;

CREATE FUNCTION rockdev.scanning_claim_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
  IF NEW.state='RUNNING' AND (TG_OP='INSERT' OR OLD.lease_id IS DISTINCT FROM NEW.lease_id) THEN
    PERFORM 1 FROM rockdev.scanning_control FOR UPDATE;
    IF NOT rockdev.scanning_job_allowed(NEW) THEN RETURN NULL;END IF;
  END IF;RETURN NEW;
END $fn$;
CREATE TRIGGER scanning_claim_guard BEFORE INSERT OR UPDATE OF state,lease_id ON rockdev.discovery_jobs
  FOR EACH ROW EXECUTE FUNCTION rockdev.scanning_claim_guard();
CREATE FUNCTION rockdev.scanning_legacy_write_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
  IF EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL) THEN RAISE EXCEPTION 'scanning_plan_active: use versioned scanning plan APIs';END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER scanning_legacy_priority_guard BEFORE UPDATE ON rockdev.discovery_priority_control
  FOR EACH ROW EXECUTE FUNCTION rockdev.scanning_legacy_write_guard();
CREATE TRIGGER scanning_legacy_geography_guard BEFORE UPDATE ON rockdev.discovery_geographic_control
  FOR EACH ROW EXECUTE FUNCTION rockdev.scanning_legacy_write_guard();

DO $$ DECLARE f record; BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN GRANT SELECT,INSERT ON rockdev.scanning_acquisition_frontier TO rockdev_api;END IF;
  FOR f IN SELECT p.oid::regprocedure name FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='rockdev' AND (p.proname LIKE 'scanning_%' OR p.proname LIKE 'discovery_legacy_%'
      OR p.proname IN ('discovery_job_request_at','discovery_manual_job','discovery_manual_acquisition',
        'discovery_geographic_cell_order','discovery_geographic_job_order','discovery_geographic_acquisition_order')) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC',f.name);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO rockdev_api',f.name);END IF;
  END LOOP;
END $$;
