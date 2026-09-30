-- Manual selections occupy a configurable slot between top-level stages.
-- Historical plans omit afterStageId and retain the first slot (-1).
CREATE FUNCTION rockdev.scanning_manual_ordinal() RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT coalesce((SELECT s.ordinal FROM rockdev.scanning_control c
   JOIN rockdev.scanning_plan_revisions r ON r.revision=c.revision
   JOIN rockdev.scanning_plan_stages s ON s.revision=c.revision
     AND s.id::text=r.plan->'manual'->>'afterStageId' AND s.parent_id IS NULL),-1)
$$;
CREATE FUNCTION rockdev.scanning_manual_pending() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM rockdev.scanning_manual_progress WHERE completed_at IS NULL)
$$;
CREATE FUNCTION rockdev.scanning_manual_ready() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT NOT EXISTS(SELECT 1 FROM rockdev.scanning_control c
   JOIN rockdev.scanning_stage_progress p ON p.execution_id=c.execution_id
   JOIN rockdev.scanning_plan_stages s ON s.revision=c.revision AND s.id=p.stage_id
   WHERE s.ordinal<=rockdev.scanning_manual_ordinal() AND p.state<>'COMPLETED')
$$;
CREATE FUNCTION rockdev.scanning_stage_allowed(stage uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT coalesce((SELECT s.ordinal<=rockdev.scanning_manual_ordinal() OR NOT rockdev.scanning_manual_pending()
   FROM rockdev.scanning_control c JOIN rockdev.scanning_plan_stages s ON s.revision=c.revision
   WHERE s.id=$1),false)
$$;

CREATE OR REPLACE FUNCTION rockdev.scanning_cell_allowed(x integer,y integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
  SELECT CASE WHEN EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused) THEN false
    WHEN NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL) THEN true
    WHEN rockdev.scanning_manual_ready() AND EXISTS(SELECT 1 FROM rockdev.scanning_manual_cells m WHERE m.cell_x=x AND m.cell_y=y AND m.state IN ('PENDING','BLOCKED')
      AND NOT (m.mask->>'fullyExcluded')::boolean) THEN true
    ELSE EXISTS(SELECT 1 FROM rockdev.scanning_control c JOIN rockdev.scanning_cell_progress p ON p.execution_id=c.execution_id
      JOIN rockdev.scanning_stage_progress s ON s.execution_id=p.execution_id AND s.stage_id=p.stage_id
      WHERE p.cell_x=x AND p.cell_y=y AND p.state IN ('PENDING','BLOCKED') AND s.state='ACTIVE' AND rockdev.scanning_stage_allowed(s.stage_id)
        AND NOT c.paused AND rockdev.discovery_automatic_scanning()) END
$fn$;
CREATE OR REPLACE FUNCTION rockdev.scanning_acquisition_allowed(x integer,y integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
  SELECT CASE WHEN EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused) THEN false
    WHEN NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL) THEN true
    WHEN rockdev.scanning_manual_ready() AND EXISTS(SELECT 1 FROM rockdev.scanning_manual_cells m WHERE m.state IN ('PENDING','BLOCKED') AND NOT (m.mask->>'fullyExcluded')::boolean
      AND m.cell_x BETWEEN floor(x*8000.0/512)::int AND ceil((x+1)*8000.0/512)::int-1
      AND m.cell_y BETWEEN floor(y*8000.0/512)::int AND ceil((y+1)*8000.0/512)::int-1) THEN true
    ELSE EXISTS(SELECT 1 FROM rockdev.scanning_control c JOIN rockdev.scanning_acquisition_frontier a ON a.revision=c.revision
      JOIN rockdev.scanning_stage_progress s ON s.execution_id=c.execution_id AND s.stage_id=a.stage_id
      WHERE a.cell_x=x AND a.cell_y=y AND s.state='ACTIVE' AND rockdev.scanning_stage_allowed(s.stage_id) AND NOT c.paused AND rockdev.discovery_automatic_scanning()) END
$fn$;

CREATE OR REPLACE FUNCTION rockdev.scanning_acquisition_allowed(x integer,y integer,plan uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL)
   THEN rockdev.scanning_acquisition_allowed(x,y)
   WHEN EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused) THEN false
   ELSE EXISTS(SELECT 1 FROM rockdev.scanning_manual_cells m JOIN rockdev.scanning_manual_batches b ON b.id=m.request_id
     WHERE rockdev.scanning_manual_ready() AND b.inputs->>'acquisitionPlanId'=$3::text AND m.state IN ('PENDING','BLOCKED') AND NOT (m.mask->>'fullyExcluded')::boolean
       AND m.cell_x BETWEEN floor(x*8000.0/512)::int AND ceil((x+1)*8000.0/512)::int-1
       AND m.cell_y BETWEEN floor(y*8000.0/512)::int AND ceil((y+1)*8000.0/512)::int-1)
     OR EXISTS(SELECT 1 FROM rockdev.scanning_control c JOIN rockdev.scanning_plan_revisions r ON r.revision=c.revision
       JOIN rockdev.scanning_acquisition_frontier f ON f.revision=c.revision
       JOIN rockdev.scanning_stage_progress s ON s.execution_id=c.execution_id AND s.stage_id=f.stage_id
       WHERE r.inputs->>'acquisitionPlanId'=$3::text AND f.cell_x=x AND f.cell_y=y AND s.state='ACTIVE' AND rockdev.scanning_stage_allowed(s.stage_id)
         AND NOT c.paused AND rockdev.discovery_automatic_scanning()) END
$$;
CREATE OR REPLACE FUNCTION rockdev.scanning_scan_selected(payload jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE
 preparation jsonb:=payload->'terrain';
 selected_x integer:=floor((preparation->'cell'->'bounds'->>0)::float/512)::integer;
 selected_y integer:=floor((preparation->'cell'->'bounds'->>1)::float/512)::integer;
 
 candidate record;
BEGIN
 IF NOT (payload ? 'terrain') OR payload ? 'imagery' OR payload->'models' ? 'visual' THEN RETURN false;END IF;
 FOR candidate IN
   SELECT b.inputs,m.mask FROM rockdev.scanning_manual_cells m
   JOIN rockdev.scanning_manual_batches b ON b.id=m.request_id
   WHERE rockdev.scanning_manual_ready() AND m.cell_x=selected_x AND m.cell_y=selected_y AND m.state IN ('PENDING','BLOCKED')
     AND NOT (m.mask->>'fullyExcluded')::boolean
 LOOP
   IF rockdev.scanning_source_selected(preparation->>'sourceManifestSha256',candidate.inputs)
     AND rockdev.scanning_payload_compatible(payload,candidate.inputs,candidate.mask) THEN RETURN true;END IF;
 END LOOP;
 SELECT r.inputs,p.mask INTO candidate FROM rockdev.scanning_control c
 JOIN rockdev.scanning_plan_revisions r ON r.revision=c.revision
 JOIN rockdev.scanning_plan_cells p ON p.revision=c.revision
 JOIN rockdev.scanning_cell_progress cp ON cp.execution_id=c.execution_id AND cp.cell_x=p.cell_x AND cp.cell_y=p.cell_y
 JOIN rockdev.scanning_stage_progress s ON s.execution_id=c.execution_id AND s.stage_id=p.stage_id
 WHERE p.cell_x=selected_x AND p.cell_y=selected_y AND cp.state IN ('PENDING','BLOCKED') AND s.state='ACTIVE' AND rockdev.scanning_stage_allowed(s.stage_id)
   AND NOT c.paused AND rockdev.discovery_automatic_scanning() AND NOT (p.mask->>'fullyExcluded')::boolean;
 IF NOT FOUND THEN RETURN false;END IF;
 RETURN coalesce(rockdev.scanning_source_selected(preparation->>'sourceManifestSha256',candidate.inputs)
   AND rockdev.scanning_payload_compatible(payload,candidate.inputs,candidate.mask),false);
END $$;

REVOKE ALL ON FUNCTION rockdev.scanning_manual_ordinal(),rockdev.scanning_manual_pending(),
 rockdev.scanning_manual_ready(),rockdev.scanning_stage_allowed(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rockdev.scanning_manual_ordinal(),rockdev.scanning_manual_pending(),
 rockdev.scanning_manual_ready(),rockdev.scanning_stage_allowed(uuid) TO rockdev_api;
