-- Keep the bounded scheduler frontier and the authoritative acquisition gate
-- identical. Native scans require their 256 m neighbourhood; retained raster
-- selections keep their original core-only acquisition footprint.
CREATE OR REPLACE FUNCTION rockdev.scanning_acquisition_allowed(x integer,y integer,plan uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT NOT EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused)
 AND EXISTS(SELECT 1 FROM rockdev.scanning_manual_cells m
   JOIN rockdev.scanning_manual_batches b ON b.id=m.request_id
   CROSS JOIN LATERAL(SELECT CASE WHEN b.inputs->>'engine'='POINT_CLOUD_V1' THEN 256 ELSE 0 END metres) halo
   WHERE rockdev.scanning_manual_ready(m.request_id) AND b.inputs->>'acquisitionPlanId'=$3::text
   AND m.state IN ('PENDING','BLOCKED') AND NOT (m.mask->>'fullyExcluded')::boolean
   AND m.cell_x BETWEEN floor((x*8000.0-halo.metres)/512)::int AND ceil(((x+1)*8000.0+halo.metres)/512)::int-1
   AND m.cell_y BETWEEN floor((y*8000.0-halo.metres)/512)::int AND ceil(((y+1)*8000.0+halo.metres)/512)::int-1)
$$;

CREATE OR REPLACE FUNCTION rockdev.scanning_acquisition_allowed(x integer,y integer) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT NOT EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused)
 AND EXISTS(SELECT 1 FROM rockdev.scanning_manual_cells m
   JOIN rockdev.scanning_manual_batches b ON b.id=m.request_id
   CROSS JOIN LATERAL(SELECT CASE WHEN b.inputs->>'engine'='POINT_CLOUD_V1' THEN 256 ELSE 0 END metres) halo
   WHERE rockdev.scanning_manual_ready(m.request_id)
   AND m.state IN ('PENDING','BLOCKED') AND NOT (m.mask->>'fullyExcluded')::boolean
   AND m.cell_x BETWEEN floor((x*8000.0-halo.metres)/512)::int AND ceil(((x+1)*8000.0+halo.metres)/512)::int-1
   AND m.cell_y BETWEEN floor((y*8000.0-halo.metres)/512)::int AND ceil(((y+1)*8000.0+halo.metres)/512)::int-1)
$$;
