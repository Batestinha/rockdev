-- Caller supplies frozen source IDs. Buffering uses metres in the native CRS;
-- clipping happens after contact protection, never before.
CREATE FUNCTION rockdev.discovery_policy_mask(
  bounds jsonb,srid integer,halo double precision,snapshot_ids text[],settlement_id text,boundary_id uuid
) RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $fn$
DECLARE core public.geometry;land public.geometry;extent public.geometry;extent_wgs public.geometry;
  urban public.geometry;geology public.geometry;combined public.geometry;core_area float;excluded_area float;
  units integer;diagnostics jsonb:='[]';urban_json jsonb;geology_json jsonb;combined_json jsonb;
BEGIN
  IF srid NOT IN (3763,5014,5015,5016) OR halo<0 OR halo>2048 THEN RAISE EXCEPTION 'invalid mask bounds'; END IF;
  core:=ST_MakeEnvelope((bounds->>0)::float,(bounds->>1)::float,(bounds->>2)::float,(bounds->>3)::float,srid);
  extent:=ST_Expand(core,halo);extent_wgs:=ST_Transform(extent,4326);
  IF srid=3763 THEN
    SELECT ST_Transform(boundary,srid) INTO land FROM rockdev.dgt_reviewed_mainland_boundaries WHERE id=boundary_id;
    IF land IS NULL THEN diagnostics:=diagnostics||'"MAINLAND_BOUNDARY_UNRESOLVED"'::jsonb;
    ELSE core:=ST_CollectionExtract(ST_Intersection(core,land),3); END IF;
  END IF;
  SELECT ST_UnaryUnion(ST_Collect(ST_Intersection(ST_Transform(f.geometry,srid),extent))) INTO urban
    FROM rockdev.discovery_exclusion_features f WHERE f.snapshot_id=settlement_id AND f.kind='SETTLEMENT'
    AND f.properties->>'verifiedFootprint'='true' AND ST_Intersects(f.geometry,extent_wgs);
  WITH bounded AS MATERIALIZED (
    SELECT u.snapshot_id,u.unit_id,u.properties,s.metadata,ST_Transform(u.geometry,srid) geometry,
      (s.metadata->>'scaleDenominator')::integer scale,
      rockdev.discovery_unsuitable_map_context(u.properties) unsuitable,
      rockdev.normalize_search_text(u.properties->'normalized'->>'unitName') signature
    FROM rockdev.geology_units u JOIN rockdev.geology_snapshots s USING(snapshot_id)
    WHERE s.snapshot_id=ANY(snapshot_ids) AND s.metadata->>'scaleDenominator' ~ '^[0-9]+$'
      AND (s.metadata->>'scaleDenominator')::integer>0
      AND ST_Intersects(u.geometry,extent_wgs) ORDER BY u.snapshot_id,u.unit_id LIMIT 257
  ), safe AS (
    SELECT ST_Buffer(ST_Difference(a.geometry,coalesce((
      SELECT ST_UnaryUnion(ST_Collect(b.geometry)) FROM bounded b
      WHERE (b.scale<a.scale OR (b.scale=a.scale AND (NOT b.unsuitable OR b.signature IS DISTINCT FROM a.signature)))
        AND ST_Intersects(a.geometry,b.geometry)
    ),ST_GeomFromText('POLYGON EMPTY',srid))),
      -(greatest(25,a.scale/2000.0)+greatest(0,coalesce((a.metadata->>'alignmentErrorMetres')::float,0))
        +greatest(0,coalesce((a.metadata->>'extractionErrorMetres')::float,0)))) geometry
    FROM bounded a WHERE a.unsuitable AND (SELECT count(*) FROM bounded)<=256
  ) SELECT (SELECT count(*) FROM bounded),ST_UnaryUnion(ST_Collect(ST_Intersection(geometry,extent))) INTO units,geology
    FROM safe WHERE NOT ST_IsEmpty(geometry);
  IF units>256 THEN diagnostics:=diagnostics||'"GEOLOGY_MASK_BUDGET_EXHAUSTED"'::jsonb;END IF;
  IF cardinality(snapshot_ids)=0 THEN diagnostics:=diagnostics||'"QUALIFIED_GEOLOGY_UNRESOLVED"'::jsonb;END IF;
  combined:=ST_CollectionExtract(ST_UnaryUnion(ST_Collect(urban,geology)),3);
  core_area:=ST_Area(core);excluded_area:=coalesce(ST_Area(ST_Intersection(core,combined)),0);
  IF urban IS NOT NULL AND NOT ST_IsEmpty(urban) THEN urban_json:=ST_AsGeoJSON(ST_Transform(ST_Multi(ST_CollectionExtract(urban,3)),4326),9)::jsonb;END IF;
  IF geology IS NOT NULL AND NOT ST_IsEmpty(geology) THEN geology_json:=ST_AsGeoJSON(ST_Transform(ST_Multi(ST_CollectionExtract(geology,3)),4326),9)::jsonb;END IF;
  IF combined IS NOT NULL AND NOT ST_IsEmpty(combined) THEN combined_json:=ST_AsGeoJSON(ST_Transform(ST_Multi(combined),4326),9)::jsonb;END IF;
  RETURN jsonb_strip_nulls(jsonb_build_object('version','partial-exclusion-v1',
    'geologySnapshotIds',to_jsonb(snapshot_ids),
    'components',jsonb_build_array(
      jsonb_build_object('kind','URBAN','geometry',urban_json,'coreSquareMetres',coalesce(ST_Area(ST_Intersection(core,urban)),0),
        'sourceIds',CASE WHEN settlement_id IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(settlement_id) END),
      jsonb_build_object('kind','GEOLOGY','geometry',geology_json,'coreSquareMetres',coalesce(ST_Area(ST_Intersection(core,geology)),0),'sourceIds',to_jsonb(snapshot_ids))),
    'geometry',combined_json,'coreSquareMetres',core_area,'excludedCoreSquareMetres',least(core_area,excluded_area),
    'fullyExcluded',core_area=0 OR (combined IS NOT NULL AND ST_Covers(combined,core)),
    'diagnostics',diagnostics))||jsonb_build_object('settlementSnapshotId',settlement_id);
END $fn$;

-- New work carries immutable masks. Old leases/receipts keep their old policy.
-- The old gate is retained solely for old payloads until their next explicit plan.
ALTER FUNCTION rockdev.discovery_scan_gate(jsonb,text) RENAME TO discovery_legacy_scan_gate;
CREATE FUNCTION rockdev.discovery_scan_gate(payload jsonb,territory text) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $fn$
DECLARE preparation jsonb;found boolean:=false;all_excluded boolean:=true;hashes jsonb:='[]';
BEGIN
  FOR preparation IN SELECT value FROM jsonb_each(payload) WHERE key IN ('terrain','imagery') LOOP
    IF NOT preparation ? 'scanPolicyMask' THEN RETURN rockdev.discovery_legacy_scan_gate(payload,territory); END IF;
    found:=true;all_excluded:=all_excluded AND (preparation->'scanPolicyMask'->>'fullyExcluded')::boolean;
    hashes:=hashes||jsonb_build_array(preparation->'scanPolicyMask'->>'sha256');
  END LOOP;
  RETURN jsonb_build_object('policy','partial-exclusion-v1',
    'decision',CASE WHEN found AND all_excluded THEN 'SKIP' ELSE 'ALLOW' END,
    'reason',CASE WHEN found AND all_excluded THEN 'POLICY_EXCLUDED_CORE' ELSE 'ELIGIBLE_REMAINDER' END,'maskSha256s',hashes);
END $fn$;
CREATE OR REPLACE FUNCTION rockdev.discovery_scan_preflight() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE current_key text;mask jsonb;
BEGIN
  IF NEW.kind<>'SCAN' OR NEW.state NOT IN ('QUEUED','RUNNING') THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND OLD.state='RUNNING' AND OLD.lease_until>clock_timestamp() THEN RETURN NEW;END IF;
  mask:=coalesce(NEW.payload->'terrain',NEW.payload->'imagery')->'scanPolicyMask';
  current_key:=coalesce(mask->>'sha256',rockdev.discovery_scan_gate_key());
  IF NEW.scan_gate IS NULL OR NEW.scan_gate_key IS DISTINCT FROM current_key THEN
    NEW.scan_gate:=rockdev.discovery_scan_gate(NEW.payload,NEW.territory);NEW.scan_gate_key:=current_key;
  END IF;
  IF NEW.scan_gate->>'decision'='SKIP' THEN
    NEW.state:='SKIPPED';NEW.failure_code:=NEW.scan_gate->>'reason';NEW.finished_at:=clock_timestamp();
    NEW.lease_id:=NULL;NEW.lease_until:=NULL;
    IF TG_OP='UPDATE' THEN NEW.attempts:=OLD.attempts;END IF;
  ELSIF TG_OP='UPDATE' AND OLD.state='SKIPPED' THEN NEW.failure_code:=NULL;NEW.finished_at:=NULL;NEW.retry_after:='epoch';END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION rockdev.discovery_policy_mask(jsonb,integer,double precision,text[],text,uuid),
  rockdev.discovery_legacy_scan_gate(jsonb,text),rockdev.discovery_scan_gate(jsonb,text) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT EXECUTE ON FUNCTION rockdev.discovery_policy_mask(jsonb,integer,double precision,text[],text,uuid),
    rockdev.discovery_legacy_scan_gate(jsonb,text),rockdev.discovery_scan_gate(jsonb,text) TO rockdev_api;
END IF;END $$;
