-- Admission decisions precede native prediction and remain distinct from scans
-- that ran successfully, including successful scans with no detections.
ALTER TABLE rockdev.discovery_jobs DROP CONSTRAINT discovery_jobs_state_check;
ALTER TABLE rockdev.discovery_jobs ADD CONSTRAINT discovery_jobs_state_check
  CHECK(state IN ('QUEUED','RUNNING','COMPLETED','CANCELLED','SKIPPED','NO_DATA'));
ALTER TABLE rockdev.discovery_jobs ADD COLUMN finished_at timestamptz,
  ADD COLUMN scan_gate jsonb, ADD COLUMN scan_gate_key text;

CREATE OR REPLACE FUNCTION rockdev.discovery_job_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP<>'UPDATE' THEN RAISE EXCEPTION 'discovery work cannot be removed'; END IF;
  IF (to_jsonb(NEW)-ARRAY['state','lease_id','lease_until','checkpoint','attempts','retry_after','failure_code','completed_at','finished_at','scan_gate','scan_gate_key'])
    IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','lease_id','lease_until','checkpoint','attempts','retry_after','failure_code','completed_at','finished_at','scan_gate','scan_gate_key'])
    OR (OLD.state IN ('COMPLETED','CANCELLED','NO_DATA') AND NEW IS DISTINCT FROM OLD) THEN
    RAISE EXCEPTION 'discovery job identity and completed work are immutable';
  END IF;
  RETURN NEW;
END $$;

-- A deliberately closed material vocabulary: the COMPLETE mapped description
-- must consist of unconsolidated sand/gravel/silt/clay/mud/peat. A representative
-- lithology, a deposit name, poor rock ranking, or a mixed/unknown term cannot
-- establish an unsuitable-only cell. Talus, till, colluvium, weathering mantles,
-- cemented deposits and units mentioning blocks/bedrock remain eligible.
CREATE FUNCTION rockdev.discovery_unsuitable_map_context(properties jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog AS $$
  SELECT coalesce(description<>'' AND description ~ '\m(areias?|cascalheiras?|siltes?|argilas?|lamas?|turfas?|sand|gravel|silt|clay|mud|peat)\M'
    AND description ~ '^(areias?|cascalheiras?|siltes?|argilas?|lamas?|turfas?|sand|gravel|silt|clay|mud|peat|soltas?|soltos?|loose|unconsolidated|nao consolidadas?|nao consolidados?|de|e|and|dunas?|dune|dunes|praias?|beach|beaches| )+$',false)
  FROM (SELECT rockdev.normalize_search_text(properties->'normalized'->>'unitName') description) q
$$;

CREATE FUNCTION rockdev.discovery_scan_gate_key() RETURNS text
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT md5(concat('full-cell-geology-v1:',(SELECT max(epoch) FROM rockdev.discovery_context_epochs),':',
    (SELECT id FROM rockdev.dgt_reviewed_mainland_boundaries ORDER BY reviewed_at DESC,id LIMIT 1)))
$$;

CREATE FUNCTION rockdev.discovery_scan_gate(payload jsonb,territory text) RETURNS jsonb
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
        rockdev.discovery_unsuitable_map_context(u.properties) unsuitable,public.ST_ReducePrecision(public.ST_Intersection(u.geometry,g),0.000000001) clipped
      FROM rockdev.geology_units u JOIN rockdev.geology_snapshots s USING(snapshot_id)
      WHERE s.active AND public.ST_Intersects(u.geometry,g)
      AND public.ST_Relate(u.geometry,g,'T********') ORDER BY u.snapshot_id,u.unit_id LIMIT 257
    ) SELECT count(*),coalesce(bool_or(NOT unsuitable),true),public.ST_UnaryUnion(public.ST_Collect(clipped)),
      coalesce(jsonb_agg(jsonb_build_object('snapshotId',snapshot_id,'unitId',unit_id,'sourceSha256',source_sha256,'scaleDenominator',scale)),'[]')
      INTO unit_count,inconclusive,combined,decision FROM units;
    IF unit_count>256 OR inconclusive OR combined IS NULL OR NOT public.ST_Covers(combined,g) THEN
      RETURN jsonb_build_object('policy','full-cell-geology-v1','decision','ALLOW','reason','GEOLOGY_NOT_ENTIRELY_UNSUITABLE');
    END IF;
    evidence:=evidence||decision;
  END LOOP;
  IF NOT any_input THEN RETURN jsonb_build_object('decision','ALLOW','reason','NOT_A_SCAN'); END IF;
  RETURN jsonb_build_object('policy','full-cell-geology-v1','decision','SKIP',
    'reason',CASE WHEN all_outside THEN 'OUTSIDE_MAINLAND' ELSE 'GEOLOGY_UNSUITABLE_CELL' END,
    'boundaryId',boundary_id,'units',evidence);
END $$;

CREATE TABLE rockdev.discovery_scan_admissions (
  job_id uuid NOT NULL REFERENCES rockdev.discovery_jobs(id),gate_key text NOT NULL,
  decision jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(job_id,gate_key)
);
CREATE TRIGGER discovery_scan_admission_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_scan_admissions
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_scan_admission_no_truncate BEFORE TRUNCATE ON rockdev.discovery_scan_admissions
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();

CREATE FUNCTION rockdev.discovery_scan_preflight() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE current_key text;
BEGIN
  IF NEW.kind<>'SCAN' OR NEW.state NOT IN ('QUEUED','RUNNING') THEN RETURN NEW; END IF;
  current_key:=rockdev.discovery_scan_gate_key();
  IF NEW.scan_gate IS NULL OR NEW.scan_gate_key IS DISTINCT FROM current_key THEN
    NEW.scan_gate:=rockdev.discovery_scan_gate(NEW.payload,NEW.territory);NEW.scan_gate_key:=current_key;
  END IF;
  IF NEW.scan_gate->>'decision'='SKIP' THEN
    NEW.state:='SKIPPED';NEW.failure_code:=NEW.scan_gate->>'reason';NEW.finished_at:=clock_timestamp();
    NEW.lease_id:=NULL;NEW.lease_until:=NULL;
    IF TG_OP='UPDATE' THEN NEW.attempts:=OLD.attempts; END IF;
  ELSIF TG_OP='UPDATE' AND OLD.state='SKIPPED' THEN
    NEW.failure_code:=NULL;NEW.finished_at:=NULL;NEW.retry_after:='epoch';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER discovery_scan_preflight BEFORE INSERT OR UPDATE OF state ON rockdev.discovery_jobs
  FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_scan_preflight();
CREATE FUNCTION rockdev.retain_discovery_scan_admission() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.scan_gate IS NOT NULL THEN
    INSERT INTO rockdev.discovery_scan_admissions(job_id,gate_key,decision)
      VALUES(NEW.id,NEW.scan_gate_key,NEW.scan_gate) ON CONFLICT DO NOTHING;
  END IF;RETURN NEW;
END $$;
CREATE TRIGGER discovery_scan_admission_record AFTER INSERT OR UPDATE OF state,scan_gate ON rockdev.discovery_jobs
  FOR EACH ROW EXECUTE FUNCTION rockdev.retain_discovery_scan_admission();

-- Reassess existing waiting work, including the offshore retry loop. Completed
-- receipts and live leases remain untouched; claims always run the same gate.
DO $$ DECLARE last_id uuid:='00000000-0000-0000-0000-000000000000'; j record; n integer;
BEGIN LOOP n:=0;
  FOR j IN SELECT id FROM rockdev.discovery_jobs WHERE id>last_id AND kind='SCAN'
    AND state IN ('QUEUED','RUNNING') AND (lease_until IS NULL OR lease_until<clock_timestamp()) ORDER BY id LIMIT 100 LOOP
    UPDATE rockdev.discovery_jobs SET state='QUEUED' WHERE id=j.id;last_id:=j.id;n:=n+1;
  END LOOP;EXIT WHEN n=0;END LOOP;
END $$;

CREATE OR REPLACE VIEW rockdev.discovery_scan_lifecycle WITH (security_invoker=true) AS
WITH latest AS (
  SELECT DISTINCT ON(f.cell_key,f.modality) f.*,j.state,j.lease_until,j.retry_after,j.failure_code,j.attempts,
    j.queued_at,j.completed_at,p.paused
  FROM rockdev.discovery_scan_footprints f JOIN rockdev.discovery_jobs j ON j.id=f.job_id
  JOIN rockdev.national_processing_control p USING(territory) WHERE j.state<>'CANCELLED'
  ORDER BY f.cell_key,f.modality,j.queued_at DESC,j.id DESC
)
SELECT l.*,old.completed_at last_completed_at,
  (l.state='RUNNING' AND l.lease_until>clock_timestamp() AND NOT l.paused) running,
  (l.state IN ('QUEUED','RUNNING') AND l.failure_code IS NOT NULL) retrying,
  (l.state IN ('QUEUED','RUNNING') AND old.completed_at IS NOT NULL) updating
FROM latest l LEFT JOIN LATERAL (
  SELECT j.completed_at FROM rockdev.discovery_scan_footprints f JOIN rockdev.discovery_jobs j ON j.id=f.job_id
  WHERE f.cell_key=l.cell_key AND f.modality=l.modality AND j.state='COMPLETED'
  ORDER BY j.queued_at DESC,j.completed_at DESC,j.id DESC LIMIT 1
) old ON true;

REVOKE ALL ON FUNCTION rockdev.discovery_unsuitable_map_context(jsonb),rockdev.discovery_scan_gate_key(),
  rockdev.discovery_scan_gate(jsonb,text),rockdev.discovery_scan_preflight(),rockdev.retain_discovery_scan_admission() FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT SELECT,INSERT ON rockdev.discovery_scan_admissions TO rockdev_api;
  GRANT EXECUTE ON FUNCTION rockdev.discovery_unsuitable_map_context(jsonb),rockdev.discovery_scan_gate_key(),
    rockdev.discovery_scan_gate(jsonb,text),rockdev.discovery_scan_preflight(),rockdev.retain_discovery_scan_admission() TO rockdev_api;
END IF;END $$;
