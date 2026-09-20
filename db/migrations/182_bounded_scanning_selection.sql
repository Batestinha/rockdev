-- Resolve indexed membership before evaluating source/payload compatibility.
-- PL/pgSQL retains the lookup plans across a backlog of publication candidates;
-- repeated expansion of the former SQL function exceeded host probe deadlines.
CREATE OR REPLACE FUNCTION rockdev.scanning_scan_selected(payload jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE
 preparation jsonb:=coalesce(payload->'terrain',payload->'imagery');
 selected_x integer:=floor((preparation->'cell'->'bounds'->>0)::float/512)::integer;
 selected_y integer:=floor((preparation->'cell'->'bounds'->>1)::float/512)::integer;
 modality text:=CASE WHEN payload ? 'terrain' THEN 'LIDAR' ELSE 'VISUAL' END;
 candidate record;
BEGIN
 FOR candidate IN
   SELECT b.inputs,m.mask FROM rockdev.scanning_manual_cells m
   JOIN rockdev.scanning_manual_batches b ON b.id=m.request_id
   WHERE m.cell_x=selected_x AND m.cell_y=selected_y AND m.state IN ('PENDING','BLOCKED')
     AND NOT (m.mask->>'fullyExcluded')::boolean
 LOOP
   IF candidate.inputs->'requiredModalities' ? modality
     AND rockdev.scanning_source_selected(preparation->>'sourceManifestSha256',candidate.inputs)
     AND rockdev.scanning_payload_compatible(payload,candidate.inputs,candidate.mask) THEN RETURN true;END IF;
 END LOOP;
 SELECT r.inputs,p.mask INTO candidate FROM rockdev.scanning_control c
 JOIN rockdev.scanning_plan_revisions r ON r.revision=c.revision
 JOIN rockdev.scanning_plan_cells p ON p.revision=c.revision
 JOIN rockdev.scanning_cell_progress cp ON cp.execution_id=c.execution_id AND cp.cell_x=p.cell_x AND cp.cell_y=p.cell_y
 JOIN rockdev.scanning_stage_progress s ON s.execution_id=c.execution_id AND s.stage_id=p.stage_id
 WHERE p.cell_x=selected_x AND p.cell_y=selected_y AND cp.state IN ('PENDING','BLOCKED') AND s.state='ACTIVE'
   AND NOT c.paused AND rockdev.discovery_automatic_scanning() AND NOT (p.mask->>'fullyExcluded')::boolean;
 IF NOT FOUND THEN RETURN false;END IF;
 RETURN candidate.inputs->'requiredModalities' ? modality
   AND rockdev.scanning_source_selected(preparation->>'sourceManifestSha256',candidate.inputs)
   AND rockdev.scanning_payload_compatible(payload,candidate.inputs,candidate.mask);
END $$;
