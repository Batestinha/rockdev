-- Preserve pre-activation admission for adjoining mapped units. Clipping each
-- unit against the oblique cell boundary and then rounding introduced artificial
-- triangular holes (1.10 m² in the regression fixture). Clip to an enclosing
-- rectangular window instead; no unit is buffered and actual gaps stay open.
-- Applied plans continue using their separately frozen partial policy masks.
CREATE OR REPLACE FUNCTION rockdev.discovery_geology_scan_gate(payload jsonb,territory text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE preparation jsonb; b jsonb; g public.geometry; land public.geometry; boundary_id uuid;
  decision jsonb; evidence jsonb:='[]'; combined public.geometry; inconclusive boolean; unit_count integer;
  all_outside boolean:=true; any_input boolean:=false;
BEGIN
  SELECT id,boundary INTO boundary_id,land FROM rockdev.dgt_reviewed_mainland_boundaries ORDER BY reviewed_at DESC,id LIMIT 1;
  FOR preparation IN SELECT value FROM jsonb_each(payload) WHERE key IN ('terrain','imagery') LOOP
    any_input:=true;b:=preparation->'cell'->'bounds';
    g:=public.ST_Transform(public.ST_MakeEnvelope((b->>0)::float,(b->>1)::float,(b->>2)::float,(b->>3)::float,
      substring(preparation->'source'->>'nativeCrs' from 6)::integer),4326);
    IF territory='MAINLAND' AND land IS NOT NULL AND NOT public.ST_Relate(g,land,'T********') THEN CONTINUE; END IF;
    all_outside:=false;
    -- Sub-millimetre precision removes overlay roundoff at shared map-unit
    -- edges. This is a common coordinate grid, never a buffer over real gaps.
    g:=public.ST_ReducePrecision(g,0.000000001);
    -- Read at most 257 intersecting units. Ambiguity/budget exhaustion allows
    -- scanning; it must never turn into a blanket exclusion.
    WITH units AS MATERIALIZED (
      SELECT u.snapshot_id,u.unit_id,s.source_sha256,s.metadata->>'scaleDenominator' scale,
        rockdev.discovery_unsuitable_map_context(u.properties) unsuitable,public.ST_ReducePrecision(public.ST_Intersection(u.geometry,public.ST_Expand(public.ST_Envelope(g),0.00000001)),0.000000001) clipped
      FROM rockdev.geology_units u JOIN rockdev.geology_snapshots s USING(snapshot_id)
      WHERE s.active AND public.ST_Intersects(u.geometry,g)
      AND public.ST_Relate(u.geometry,g,'T********') ORDER BY u.snapshot_id,u.unit_id LIMIT 257
    ) SELECT count(*),coalesce(bool_or(NOT unsuitable),true),public.ST_UnaryUnion(public.ST_Collect(clipped)),
      coalesce(jsonb_agg(jsonb_build_object('snapshotId',snapshot_id,'unitId',unit_id,'sourceSha256',source_sha256,'scaleDenominator',scale)),'[]')
      INTO unit_count,inconclusive,combined,decision FROM units;
    IF unit_count>256 OR inconclusive OR combined IS NULL OR NOT public.ST_Covers(combined,g) THEN
      RETURN jsonb_build_object('policy','full-cell-geology-v2','decision','ALLOW','reason','GEOLOGY_NOT_ENTIRELY_UNSUITABLE');
    END IF;
    evidence:=evidence||decision;
  END LOOP;
  IF NOT any_input THEN RETURN jsonb_build_object('decision','ALLOW','reason','NOT_A_SCAN'); END IF;
  RETURN jsonb_build_object('policy','full-cell-geology-v2','decision','SKIP',
    'reason',CASE WHEN all_outside THEN 'OUTSIDE_MAINLAND' ELSE 'GEOLOGY_UNSUITABLE_CELL' END,
    'boundaryId',boundary_id,'units',evidence);
END $$;

CREATE OR REPLACE FUNCTION rockdev.discovery_scan_gate_key() RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT md5(concat('mapped-settlement-v2-bounded-union:',(SELECT max(epoch) FROM rockdev.discovery_context_epochs),':',
   (SELECT id FROM rockdev.dgt_reviewed_mainland_boundaries ORDER BY reviewed_at DESC,id LIMIT 1),':',
   (SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active LIMIT 1)))
$$;
