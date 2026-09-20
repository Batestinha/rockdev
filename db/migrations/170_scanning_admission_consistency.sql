-- Keep the established global-stop exceptions for publication and training.
-- Automatic stage pauses apply to automatic work, while finite manual batches
-- retain their own frozen input qualification.
CREATE FUNCTION rockdev.scanning_source_selected(sha text,inputs jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT inputs->'sourceManifestSha256s' ? sha OR EXISTS(
   SELECT 1 FROM rockdev.discovery_source_acquisitions s JOIN rockdev.national_acquisition_cells a ON a.id=s.cell_id
   WHERE s.manifest_sha256=sha AND a.plan_id=(inputs->>'acquisitionPlanId')::uuid)
$$;
CREATE FUNCTION rockdev.scanning_scan_selected(payload jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $fn$
  WITH cell AS (SELECT floor((coalesce(payload->'terrain',payload->'imagery')->'cell'->'bounds'->>0)::float/512)::int x,
    floor((coalesce(payload->'terrain',payload->'imagery')->'cell'->'bounds'->>1)::float/512)::int y)
  SELECT EXISTS(SELECT 1 FROM cell,rockdev.scanning_manual_cells m JOIN rockdev.scanning_manual_batches b ON b.id=m.request_id
    WHERE m.cell_x=x AND m.cell_y=y AND m.state IN ('PENDING','BLOCKED') AND NOT (m.mask->>'fullyExcluded')::boolean
      AND b.inputs->'requiredModalities' ? CASE WHEN payload ? 'terrain' THEN 'LIDAR' ELSE 'VISUAL' END
      AND rockdev.scanning_source_selected(coalesce(payload->'terrain',payload->'imagery')->>'sourceManifestSha256',b.inputs)
      AND rockdev.scanning_payload_compatible(payload,b.inputs,m.mask))
    OR EXISTS(SELECT 1 FROM cell,rockdev.scanning_control c JOIN rockdev.scanning_plan_revisions r ON r.revision=c.revision
      JOIN rockdev.scanning_plan_cells p ON p.revision=c.revision
      JOIN rockdev.scanning_cell_progress cp ON cp.execution_id=c.execution_id AND cp.cell_x=p.cell_x AND cp.cell_y=p.cell_y
      JOIN rockdev.scanning_stage_progress s ON s.execution_id=c.execution_id AND s.stage_id=p.stage_id
      WHERE p.cell_x=x AND p.cell_y=y AND cp.state IN ('PENDING','BLOCKED') AND s.state='ACTIVE'
        AND NOT c.paused AND rockdev.discovery_automatic_scanning() AND NOT (p.mask->>'fullyExcluded')::boolean
        AND r.inputs->'requiredModalities' ? CASE WHEN payload ? 'terrain' THEN 'LIDAR' ELSE 'VISUAL' END
        AND rockdev.scanning_source_selected(coalesce(payload->'terrain',payload->'imagery')->>'sourceManifestSha256',r.inputs)
        AND rockdev.scanning_payload_compatible(payload,r.inputs,p.mask))
$fn$;
CREATE OR REPLACE FUNCTION rockdev.scanning_publication_allowed(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL)
   OR rockdev.scanning_scan_selected(j.payload)
   OR EXISTS(SELECT 1 FROM rockdev.scanning_job_decisions d CROSS JOIN rockdev.scanning_control c
     WHERE d.job_id=j.id AND d.execution_id IS DISTINCT FROM c.execution_id)
$$;
CREATE OR REPLACE FUNCTION rockdev.scanning_job_allowed(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $fn$
DECLARE parent rockdev.discovery_jobs;
BEGIN
  IF j.territory<>'MAINLAND' OR NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL) THEN RETURN true;END IF;
  IF j.kind='PUBLISH_MAP_LAYERS' THEN
    SELECT * INTO parent FROM rockdev.discovery_jobs WHERE id=(j.payload->>'scanJobId')::uuid;
    RETURN parent.id IS NOT NULL AND rockdev.scanning_publication_allowed(parent);
  ELSIF j.kind='REFRESH_PRIORITIES' THEN RETURN false;
  ELSIF j.kind IN ('TRAIN','EVALUATE') THEN RETURN true;END IF;
  IF EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused) THEN RETURN false;END IF;
  IF j.kind='REGISTER_SOURCE' THEN
    RETURN coalesce((SELECT rockdev.scanning_acquisition_allowed(a.cell_x,a.cell_y)
      FROM rockdev.national_acquisition_cells a WHERE a.id::text=j.payload->>'cellId'),false);
  ELSIF j.kind='SCAN' THEN RETURN rockdev.scanning_scan_selected(j.payload);END IF;
  RETURN false;
END $fn$;
REVOKE ALL ON FUNCTION rockdev.scanning_scan_selected(jsonb),rockdev.scanning_source_selected(text,jsonb) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 GRANT EXECUTE ON FUNCTION rockdev.scanning_scan_selected(jsonb),rockdev.scanning_source_selected(text,jsonb) TO rockdev_api;
END IF;END $$;
