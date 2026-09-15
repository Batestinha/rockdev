-- Competing bootstrap image explanations are immutable review context. They
-- cannot create human absence, geological evidence, or an area-wide veto.
CREATE TABLE rockdev.discovery_visual_surface_hypotheses (
  id uuid PRIMARY KEY,
  job_id uuid NOT NULL REFERENCES rockdev.discovery_jobs(id),
  receipt_id uuid NOT NULL REFERENCES rockdev.discovery_receipts(id),
  run_index integer NOT NULL CHECK(run_index BETWEEN 0 AND 7),
  run_sha256 text NOT NULL CHECK(run_sha256 ~ '^[a-f0-9]{64}$'),
  hypothesis_index integer NOT NULL CHECK(hypothesis_index BETWEEN 0 AND 4999),
  source_id text NOT NULL CHECK(length(source_id) BETWEEN 1 AND 200),
  source_sha256 text NOT NULL CHECK(source_sha256 ~ '^[a-f0-9]{64}$'),
  native_crs text NOT NULL CHECK(native_crs IN ('EPSG:3763','EPSG:5014','EPSG:5015','EPSG:5016')),
  core_bounds jsonb NOT NULL CHECK(jsonb_typeof(core_bounds)='array' AND jsonb_array_length(core_bounds)=4),
  stable_key text NOT NULL CHECK(length(stable_key) BETWEEN 1 AND 255),
  kind text NOT NULL CHECK(kind IN ('BUILDING','ARTIFICIAL_STRUCTURE','ROAD_SURFACE','BEACH_FURNITURE','VEHICLE','BOAT')),
  footprint public.geometry(Polygon,4326) NOT NULL,
  score double precision NOT NULL CHECK(score BETWEEN .1 AND 1),
  rock_score double precision NOT NULL CHECK(rock_score BETWEEN 0 AND 1 AND score>=2*rock_score),
  review_flags text[] NOT NULL CHECK(cardinality(review_flags)<=64),
  hypothesis jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(job_id,run_index,stable_key),UNIQUE(receipt_id,run_index,hypothesis_index),
  CHECK(public.ST_IsValid(footprint) AND NOT public.ST_IsEmpty(footprint)
    AND public.ST_Area(footprint::public.geography)>0 AND public.ST_Area(footprint::public.geography)<=100000)
);
CREATE INDEX discovery_visual_surface_location ON rockdev.discovery_visual_surface_hypotheses USING gist(footprint);
CREATE INDEX discovery_visual_surface_job ON rockdev.discovery_visual_surface_hypotheses(job_id);

CREATE FUNCTION rockdev.discovery_visual_surface_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE native_run jsonb; work jsonb;
BEGIN
  SELECT r.receipt->'runs'->NEW.run_index,j.payload INTO native_run,work
  FROM rockdev.discovery_receipts r JOIN rockdev.discovery_jobs j ON j.id=r.job_id
  WHERE r.id=NEW.receipt_id AND j.id=NEW.job_id AND j.kind='SCAN' AND r.completed
    AND r.receipt->>'status'='COMPLETED';
  IF native_run IS NULL OR native_run->>'engine' IS DISTINCT FROM 'OWL_VIT'
    OR native_run->>'modality' IS DISTINCT FROM 'VISUAL'
    OR native_run->'statistics'->>'modelVersion' IS DISTINCT FROM 'owlvit-cbc355fb364588351c5d51c7f74465e8e7ec6f72-aerial-rock-v2'
    OR coalesce(work->'configuration'->>'bootstrapPolicy','aerial-rock-v2')<>'aerial-rock-v2'
    OR work->'models'->'visual' IS NOT NULL AND work->'models'->'visual'<>'null'::jsonb
    OR native_run->'sourceEvidence'->>'sourceId' IS DISTINCT FROM NEW.source_id
    OR work->'imagery'->'source'->>'sourceId' IS DISTINCT FROM NEW.source_id
    OR native_run->'sourceEvidence'->>'sourceSha256' IS DISTINCT FROM NEW.source_sha256
    OR work->'imagery'->>'sourceManifestSha256' IS DISTINCT FROM NEW.source_sha256
    OR native_run->'sourceEvidence'->>'crs' IS DISTINCT FROM NEW.native_crs
    OR work->'imagery'->'source'->>'nativeCrs' IS DISTINCT FROM NEW.native_crs
    OR native_run->'sourceEvidence'->'coreBounds' IS DISTINCT FROM NEW.core_bounds
    OR work->'imagery'->'cell'->'bounds' IS DISTINCT FROM NEW.core_bounds
    OR native_run->'surfaceHypotheses'->NEW.hypothesis_index IS DISTINCT FROM NEW.hypothesis
    OR NEW.hypothesis->>'stableKey' IS DISTINCT FROM NEW.stable_key
    OR NEW.hypothesis->>'kind' IS DISTINCT FROM NEW.kind
    OR (NEW.hypothesis->>'score')::float IS DISTINCT FROM NEW.score
    OR (NEW.hypothesis->>'rockScore')::float IS DISTINCT FROM NEW.rock_score
    OR NEW.hypothesis->'reviewFlags' IS DISTINCT FROM to_jsonb(NEW.review_flags)
    OR NOT public.ST_Equals(NEW.footprint,public.ST_GeomFromGeoJSON(NEW.hypothesis->'footprint')) THEN
    RAISE EXCEPTION 'visual surface must bind its completed bootstrap receipt, source, cell and original query scores';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.discovery_visual_surface_binding() FROM PUBLIC;
CREATE TRIGGER discovery_visual_surface_binding BEFORE INSERT ON rockdev.discovery_visual_surface_hypotheses
  FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_visual_surface_binding();
CREATE TRIGGER discovery_visual_surface_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_visual_surface_hypotheses
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_visual_surface_no_truncate BEFORE TRUNCATE ON rockdev.discovery_visual_surface_hypotheses
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();

CREATE VIEW rockdev.discovery_current_visual_surfaces WITH(security_invoker=true) AS
WITH latest_scans AS (
  SELECT DISTINCT ON(payload->'imagery'->'source'->>'sourceId',payload->'imagery'->'source'->>'nativeCrs',payload->'imagery'->'cell'->'bounds')
    id,payload FROM rockdev.discovery_jobs
  WHERE kind='SCAN' AND state='COMPLETED' AND payload ? 'imagery'
  ORDER BY payload->'imagery'->'source'->>'sourceId',payload->'imagery'->'source'->>'nativeCrs',payload->'imagery'->'cell'->'bounds',
    queued_at DESC,completed_at DESC,id DESC
)
SELECT h.* FROM rockdev.discovery_visual_surface_hypotheses h JOIN latest_scans s ON s.id=h.job_id
WHERE (SELECT model_sha256 FROM rockdev.discovery_model_activations WHERE modality='VISUAL' ORDER BY created_at DESC,id DESC LIMIT 1) IS NULL;

-- An empty replacement or learned-model activation must also clear prior
-- visual exclusions from an otherwise unchanged LiDAR candidate's context.
CREATE FUNCTION rockdev.discovery_visual_context_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF TG_TABLE_NAME='discovery_jobs' THEN
    IF NEW.kind<>'SCAN' OR NEW.state<>'COMPLETED' OR NOT (NEW.payload ? 'imagery') THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' AND OLD.state='COMPLETED' THEN RETURN NEW; END IF;
  ELSIF NEW.modality<>'VISUAL' THEN RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:discovery-context-sources',0));
  INSERT INTO rockdev.discovery_context_epochs(source_kind,source_id,detail)
  VALUES('BOOTSTRAP',NEW.id::text,jsonb_build_object('reason','VISUAL_SURFACE_REVIEW_CONTEXT','eventTable',TG_TABLE_NAME));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.discovery_visual_context_changed() FROM PUBLIC;
CREATE TRIGGER discovery_visual_scan_context_changed AFTER INSERT OR UPDATE OF state ON rockdev.discovery_jobs
  FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_visual_context_changed();
CREATE TRIGGER discovery_visual_model_context_changed AFTER INSERT ON rockdev.discovery_model_activations
  FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_visual_context_changed();
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.discovery_visual_surface_hypotheses TO rockdev_api;
    GRANT SELECT ON rockdev.discovery_current_visual_surfaces TO rockdev_api;
  END IF;
END $$;
