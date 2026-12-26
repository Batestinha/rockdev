-- Leads: stable geographical hypotheses, kept apart from the evidence that supports them.
--
-- Additive. The discovery_* and opportunity_* tables stay the writers of scanner output, imports and the outcomes
-- recorded so far. These tables project them (lead id = discovery object id, evidence id = candidate id, finding id =
-- observation id) and hold what the Leads model adds: findings that close nothing, identity history for merges and
-- splits, matches a person must decide, and reports made by people. Large legacy payloads are referenced, not copied.

CREATE TABLE rockdev.leads (
  id uuid PRIMARY KEY,
  legacy_object_id uuid UNIQUE REFERENCES rockdev.discovery_objects(id),
  target text NOT NULL CHECK(target IN ('BOULDER','CLIFF')),
  scope text NOT NULL CHECK(scope IN ('OBJECT','AREA')),
  area_type text,
  geometry geometry(Geometry,4326) NOT NULL CHECK(GeometryType(geometry) IN ('POINT','POLYGON','MULTIPOLYGON') AND ST_IsValid(geometry)),
  location geometry(Point,4326) NOT NULL,
  -- NULL is "unknown", never zero.
  uncertainty_metres double precision CHECK(uncertainty_metres>=0),
  region_id text,
  -- ACTIVE: supported by evidence in use. SUPERSEDED: only evidence of replaced datasets, detector versions or
  -- switched-off sources is left. REMOVED: taken away on request, never revived. MERGED: continues as merged_into.
  state text NOT NULL CHECK(state IN ('ACTIVE','SUPERSEDED','REMOVED','MERGED')),
  resolution text NOT NULL DEFAULT 'OPEN' CHECK(resolution IN ('OPEN','CONFIRMED','ALREADY_KNOWN','COMPLETED','BUSTED')),
  place_id text,
  merged_into uuid REFERENCES rockdev.leads(id),
  split_from uuid REFERENCES rockdev.leads(id),
  primary_evidence_id uuid,
  sources text[] NOT NULL DEFAULT '{}',
  evidence_count integer NOT NULL DEFAULT 0,
  current_evidence_count integer NOT NULL DEFAULT 0,
  finding_count integer NOT NULL DEFAULT 0,
  last_finding text,
  last_finding_at timestamptz,
  discovery_count integer NOT NULL DEFAULT 0,
  excluded boolean NOT NULL DEFAULT false,
  exclusion_reasons jsonb NOT NULL DEFAULT '[]',
  -- What the qualified detector or source says about existence, between 0 and 1. NULL when nothing states it.
  detector_score double precision CHECK(detector_score BETWEEN 0 AND 1),
  nearest_place_metres double precision,
  -- Sortable summary of the newest assessment. NULL is "unknown".
  confidence double precision,
  height_metres double precision,
  area_square_metres double precision,
  potential double precision,
  accessibility double precision,
  uncertainty double precision,
  rank_default double precision,
  assessment_id uuid,
  basis_sha256 text,
  assessment_stale boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK((state='MERGED')=(merged_into IS NOT NULL)),
  CHECK(merged_into IS DISTINCT FROM id)
);
CREATE INDEX leads_geometry ON rockdev.leads USING gist(geometry);
CREATE INDEX leads_location ON rockdev.leads USING gist(location);
CREATE INDEX leads_location_geography ON rockdev.leads USING gist((location::geography)) WHERE state='ACTIVE';
CREATE INDEX leads_open ON rockdev.leads(rank_default DESC NULLS LAST,id) WHERE state='ACTIVE' AND resolution='OPEN' AND NOT excluded;
CREATE INDEX leads_stale ON rockdev.leads(id) WHERE assessment_stale;
CREATE INDEX leads_place ON rockdev.leads(place_id) WHERE place_id IS NOT NULL;
CREATE INDEX leads_merged_into ON rockdev.leads(merged_into) WHERE merged_into IS NOT NULL;

-- Evidence is what a detector, an import or a person recorded. It never changes; what changes is which lead it
-- supports and whether its source is still in use, and both live on the link.
CREATE TABLE rockdev.lead_evidence (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK(kind IN ('DETECTION','IMPORT','REPORT')),
  source text NOT NULL CHECK(source ~ '^[A-Za-z][A-Za-z0-9_.:-]{1,80}$'),
  detector text,
  -- The identity the source itself gives the thing, stable across editions (an OSM element, a cave number, a grid
  -- position). Matched before any geography. NULL when the source gives none.
  source_key text CHECK(length(source_key) BETWEEN 1 AND 600),
  content_sha256 text NOT NULL CHECK(content_sha256 ~ '^[a-f0-9]{64}$'),
  binding jsonb NOT NULL DEFAULT '{}',
  target text NOT NULL CHECK(target IN ('BOULDER','CLIFF')),
  scope text NOT NULL CHECK(scope IN ('OBJECT','AREA')),
  location geometry(Point,4326) NOT NULL,
  -- NULL for projected candidates: their footprint stays in discovery_candidates.
  geometry geometry(Geometry,4326) CHECK(geometry IS NULL OR GeometryType(geometry) IN ('POINT','POLYGON','MULTIPOLYGON') AND ST_IsValid(geometry)),
  uncertainty_metres double precision CHECK(uncertainty_metres>=0),
  score double precision CHECK(score BETWEEN 0 AND 1),
  summary jsonb NOT NULL DEFAULT '{}',
  payload jsonb,
  legacy_candidate_id uuid UNIQUE REFERENCES rockdev.discovery_candidates(id),
  actor_id text,
  recorded_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX lead_evidence_source_key ON rockdev.lead_evidence(source_key) WHERE source_key IS NOT NULL;
CREATE INDEX lead_evidence_location ON rockdev.lead_evidence USING gist(location);
CREATE TRIGGER lead_evidence_immutable BEFORE UPDATE OR DELETE ON rockdev.lead_evidence
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER lead_evidence_no_truncate BEFORE TRUNCATE ON rockdev.lead_evidence
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();

CREATE TABLE rockdev.lead_evidence_links (
  evidence_id uuid PRIMARY KEY REFERENCES rockdev.lead_evidence(id),
  lead_id uuid NOT NULL REFERENCES rockdev.leads(id),
  role text NOT NULL DEFAULT 'SUPPORTING' CHECK(role IN ('SUPPORTING','CONFLICTING')),
  -- CURRENT: its dataset edition, detector version and source are in use. SUPERSEDED: a newer edition or version
  -- replaced it. DISABLED: its source is switched off. CALIBRATION: held back to measure the detector. REMOVED.
  currency text NOT NULL CHECK(currency IN ('CURRENT','SUPERSEDED','DISABLED','CALIBRATION','REMOVED')),
  origin text NOT NULL CHECK(origin IN ('PROJECTION','RECONCILED','REPORT','MERGE','SPLIT')),
  linked_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX lead_evidence_links_lead ON rockdev.lead_evidence_links(lead_id,currency);

-- A finding is what a person (or the catalogue of climbing records) determined on some day. Findings accumulate:
-- an inconclusive or inaccessible visit is history, not closure.
CREATE TABLE rockdev.lead_findings (
  id uuid PRIMARY KEY,
  lead_id uuid NOT NULL REFERENCES rockdev.leads(id),
  determination text NOT NULL CHECK(determination IN ('PRESENT','ABSENT','INCONCLUSIVE','INACCESSIBLE','PARTIAL','WRONG_TARGET','UNSUITABLE','NOTE')),
  method text NOT NULL CHECK(method IN ('FIELD','IMAGERY','TERRAIN','REVIEW','PLACE_STAGE','CATALOG_SOURCE')),
  actor_id text NOT NULL,
  observed_at timestamptz NOT NULL,
  geometry geometry(Geometry,4326) CHECK(geometry IS NULL OR ST_IsValid(geometry)),
  detail jsonb NOT NULL DEFAULT '{}',
  mutation_id uuid UNIQUE,
  legacy_observation_id uuid UNIQUE REFERENCES rockdev.discovery_observations(id),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX lead_findings_lead ON rockdev.lead_findings(lead_id,observed_at DESC,id);
CREATE TRIGGER lead_findings_immutable BEFORE UPDATE OR DELETE ON rockdev.lead_findings
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER lead_findings_no_truncate BEFORE TRUNCATE ON rockdev.lead_findings
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TABLE rockdev.lead_finding_withdrawals (
  finding_id uuid PRIMARY KEY REFERENCES rockdev.lead_findings(id),
  reason text NOT NULL,
  actor_id text,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Every change of resolution leaves a receipt. The newest one in force is the lead's resolution.
CREATE TABLE rockdev.lead_resolutions (
  id uuid PRIMARY KEY,
  lead_id uuid NOT NULL REFERENCES rockdev.leads(id),
  resolution text NOT NULL CHECK(resolution IN ('OPEN','CONFIRMED','ALREADY_KNOWN','COMPLETED','BUSTED')),
  basis text NOT NULL CHECK(basis IN ('EXPLICIT','CONVERSION','REVIEW','LINK','HUMAN_FIND','FIRST_FIND','AUTOMATIC_CONTAINMENT','MATCH_RETIRED','MATCH_DECIDED','PROGRESSIVE_REOPEN','REOPENED')),
  place_id text,
  place_kind text CHECK(place_kind IN ('BOULDER','CLIFF')),
  actor_id text,
  mutation_id uuid UNIQUE,
  source_table text,
  source_key text,
  supersedes uuid REFERENCES rockdev.lead_resolutions(id),
  detail jsonb NOT NULL DEFAULT '{}',
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(source_table,source_key),
  CHECK((source_table IS NULL)=(source_key IS NULL))
);
CREATE INDEX lead_resolutions_lead ON rockdev.lead_resolutions(lead_id,recorded_at DESC,id);
CREATE TRIGGER lead_resolutions_immutable BEFORE UPDATE OR DELETE ON rockdev.lead_resolutions
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER lead_resolutions_no_truncate BEFORE TRUNCATE ON rockdev.lead_resolutions
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();

-- A climbing place that came out of a lead. An area can have many.
CREATE TABLE rockdev.lead_discoveries (
  lead_id uuid NOT NULL REFERENCES rockdev.leads(id),
  place_id text NOT NULL,
  place_kind text NOT NULL CHECK(place_kind IN ('BOULDER','CLIFF')),
  origin jsonb NOT NULL DEFAULT '{}',
  source text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(lead_id,place_id)
);
CREATE INDEX lead_discoveries_place ON rockdev.lead_discoveries(place_id);

-- An assessment interprets the evidence available at the time, with its algorithm and what it could not tell.
CREATE TABLE rockdev.lead_assessments (
  id uuid PRIMARY KEY,
  lead_id uuid NOT NULL REFERENCES rockdev.leads(id),
  algorithm text NOT NULL,
  assessment jsonb NOT NULL,
  basis_sha256 text,
  legacy_table text,
  legacy_id uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(legacy_table,legacy_id),
  CHECK((legacy_table IS NULL)=(legacy_id IS NULL))
);
CREATE INDEX lead_assessments_lead ON rockdev.lead_assessments(lead_id,created_at DESC,id);
CREATE TRIGGER lead_assessments_immutable BEFORE UPDATE OR DELETE ON rockdev.lead_assessments
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER lead_assessments_no_truncate BEFORE TRUNCATE ON rockdev.lead_assessments
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();

-- Identity history: what a lead was made from, merged with, split into, removed for.
CREATE TABLE rockdev.lead_identity_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL CHECK(kind IN ('CREATED','MERGED','ABSORBED','SPLIT','SPLIT_FROM','REMOVED','EVIDENCE_ATTACHED')),
  lead_id uuid NOT NULL REFERENCES rockdev.leads(id),
  related_lead_ids uuid[] NOT NULL DEFAULT '{}',
  evidence_ids uuid[] NOT NULL DEFAULT '{}',
  actor_id text,
  mutation_id uuid,
  detail jsonb NOT NULL DEFAULT '{}',
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX lead_identity_events_lead ON rockdev.lead_identity_events(lead_id,id);
CREATE UNIQUE INDEX lead_identity_events_removed ON rockdev.lead_identity_events(lead_id) WHERE kind='REMOVED';
CREATE TRIGGER lead_identity_events_immutable BEFORE UPDATE OR DELETE ON rockdev.lead_identity_events
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER lead_identity_events_no_truncate BEFORE TRUNCATE ON rockdev.lead_identity_events
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();

-- Two leads, or a lead and a climbing place, that may be the same thing. Nothing but a person settles one.
CREATE TABLE rockdev.lead_matches (
  id uuid PRIMARY KEY,
  lead_id uuid NOT NULL REFERENCES rockdev.leads(id),
  other_lead_id uuid REFERENCES rockdev.leads(id),
  place_id text,
  basis text NOT NULL CHECK(basis IN ('SOURCE_KEY','PROXIMITY','OVERLAP','CONTAINED_PLACE','NEARBY_PLACE','LEGACY_AUTOMATIC_MATCH')),
  distance_metres double precision,
  overlap double precision,
  state text NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','SAME','DIFFERENT','OBSOLETE')),
  decided_by text,
  decided_at timestamptz,
  mutation_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK((other_lead_id IS NULL)<>(place_id IS NULL)),
  CHECK(other_lead_id IS DISTINCT FROM lead_id),
  CHECK((state='PENDING' OR state='OBSOLETE') OR decided_by IS NOT NULL)
);
CREATE UNIQUE INDEX lead_matches_pair ON rockdev.lead_matches(least(lead_id,other_lead_id),greatest(lead_id,other_lead_id)) WHERE other_lead_id IS NOT NULL;
CREATE UNIQUE INDEX lead_matches_place ON rockdev.lead_matches(lead_id,place_id) WHERE place_id IS NOT NULL;
CREATE INDEX lead_matches_pending ON rockdev.lead_matches(created_at,id) WHERE state='PENDING';
CREATE INDEX lead_matches_other ON rockdev.lead_matches(other_lead_id) WHERE other_lead_id IS NOT NULL;

-- One answer per mutation, whoever asks again.
CREATE TABLE rockdev.lead_mutations (
  mutation_id uuid PRIMARY KEY,
  operation text NOT NULL,
  request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
  actor_id text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Discovery objects whose leads must be brought up to date. Append-only on purpose: an object may be queued any
-- number of times, so a writer of the discovery tables never waits for, or deadlocks with, another writer here.
CREATE TABLE rockdev.lead_projection_queue (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  object_id uuid NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX lead_projection_queue_object ON rockdev.lead_projection_queue(object_id);
-- Which scanner revision and import snapshots were in use when leads were last brought up to date.
CREATE TABLE rockdev.lead_projection_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  currency jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO rockdev.lead_projection_state DEFAULT VALUES;
CREATE TABLE rockdev.lead_migration_runs (
  id uuid PRIMARY KEY,
  state text NOT NULL CHECK(state IN ('RUNNING','COMPLETED','FAILED')),
  cursor uuid,
  objects bigint NOT NULL DEFAULT 0,
  started_by text NOT NULL,
  failure text,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  finished_at timestamptz
);
CREATE UNIQUE INDEX lead_migration_one_running ON rockdev.lead_migration_runs((true)) WHERE state='RUNNING';
CREATE TABLE rockdev.lead_reconciliation_reports (
  id uuid PRIMARY KEY,
  run_id uuid REFERENCES rockdev.lead_migration_runs(id),
  consistent boolean NOT NULL,
  report jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX lead_reconciliation_reports_time ON rockdev.lead_reconciliation_reports(created_at DESC);

-- Where the authoritative climbing places are, for "how far is known climbing" and for matches a person decides.
-- A copy of what the climbing cache already holds, kept by a trigger that can never fail the cache itself.
CREATE TABLE rockdev.lead_known_places (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK(kind IN ('BOULDER','CLIFF','SECTOR')),
  name text,
  location geometry(Point,4326) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX lead_known_places_geography ON rockdev.lead_known_places USING gist((location::geography));
CREATE FUNCTION rockdev.lead_known_place_changed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,public AS $$
BEGIN
  BEGIN
    IF NEW.available AND NEW.record->>'kind' IN ('BOULDER','CLIFF','SECTOR') AND NEW.record->>'stage' IS DISTINCT FROM 'ARCHIVED'
      AND jsonb_typeof(NEW.record#>'{spatial,point}')='object' THEN
      INSERT INTO rockdev.lead_known_places(id,kind,name,location)
      VALUES(NEW.id,NEW.record->>'kind',nullif(left(NEW.record->>'name',300),''),ST_SetSRID(ST_GeomFromGeoJSON(NEW.record#>>'{spatial,point}'),4326))
      ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,name=excluded.name,location=excluded.location,updated_at=clock_timestamp();
    ELSE
      DELETE FROM rockdev.lead_known_places WHERE id=NEW.id;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'lead_known_places not updated for %: %',NEW.id,SQLERRM;
  END;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION rockdev.lead_known_place_changed() FROM PUBLIC;
CREATE TRIGGER lead_known_place AFTER INSERT OR UPDATE ON rockdev.climbing_cache
  FOR EACH ROW EXECUTE FUNCTION rockdev.lead_known_place_changed();
INSERT INTO rockdev.lead_known_places(id,kind,name,location)
SELECT c.id,c.record->>'kind',nullif(left(c.record->>'name',300),''),ST_SetSRID(ST_GeomFromGeoJSON(c.record#>>'{spatial,point}'),4326)
FROM rockdev.climbing_cache c
WHERE c.available AND c.record->>'kind' IN ('BOULDER','CLIFF','SECTOR') AND c.record->>'stage' IS DISTINCT FROM 'ARCHIVED'
  AND jsonb_typeof(c.record#>'{spatial,point}')='object' AND jsonb_typeof(c.record#>'{spatial,point,coordinates}')='array';

-- A lead with every identity merged into it, itself included.
CREATE FUNCTION rockdev.lead_family(p_leads uuid[]) RETURNS TABLE(lead_id uuid,member_id uuid) LANGUAGE sql STABLE SET search_path TO pg_catalog AS $$
  WITH RECURSIVE family AS (
    SELECT id lead_id,id member_id,0 depth FROM unnest(p_leads) id
    UNION ALL SELECT f.lead_id,l.id,f.depth+1 FROM family f JOIN rockdev.leads l ON l.merged_into=f.member_id WHERE f.depth<32
  ) SELECT lead_id,member_id FROM family
$$;

-- The lead an identity continues as.
CREATE FUNCTION rockdev.lead_current(p_id uuid) RETURNS uuid LANGUAGE plpgsql STABLE SET search_path TO pg_catalog AS $$
DECLARE current uuid:=p_id; next uuid; hops integer:=0;
BEGIN
  LOOP
    SELECT merged_into INTO next FROM rockdev.leads WHERE id=current;
    IF next IS NULL THEN RETURN current; END IF;
    current:=next; hops:=hops+1;
    IF hops>32 THEN RAISE EXCEPTION 'lead merge chain too long for %',p_id; END IF;
  END LOOP;
END $$;

CREATE FUNCTION rockdev.lead_uuid(p_value text) RETURNS uuid LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO pg_catalog AS $$
  SELECT (substr(h,1,8)||'-'||substr(h,9,4)||'-5'||substr(h,14,3)||'-a'||substr(h,18,3)||'-'||substr(h,21,12))::uuid
  FROM (SELECT encode(sha256(convert_to(p_value,'UTF8')),'hex') h) x
$$;

-- Scope and target of a legacy candidate kind. Kept beside opportunityDefinition in RockExplorer's place domain.
CREATE FUNCTION rockdev.lead_kind_target(p_kind text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO pg_catalog AS $$
  SELECT CASE WHEN p_kind='POTENTIAL_CLIFF' THEN 'CLIFF' ELSE 'BOULDER' END
$$;
CREATE FUNCTION rockdev.lead_kind_scope(p_kind text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO pg_catalog AS $$
  SELECT CASE WHEN p_kind IN ('SCOUTING_AREA','CLIFF_TO_APRON') THEN 'AREA' ELSE 'OBJECT' END
$$;

-- Step one: copy what is new for these discovery objects. Everything here is insert-if-absent with identifiers
-- derived from the legacy rows, so running it again changes nothing. Returns the leads to refresh.
CREATE FUNCTION rockdev.lead_project(p_objects uuid[]) RETURNS uuid[] LANGUAGE plpgsql SET search_path TO pg_catalog,public AS $$
DECLARE touched uuid[];
BEGIN
  INSERT INTO rockdev.leads(id,legacy_object_id,target,scope,geometry,location,state,created_at,updated_at)
  SELECT o.id,o.id,rockdev.lead_kind_target(o.initial_kind),rockdev.lead_kind_scope(o.initial_kind),
    CASE WHEN rockdev.lead_kind_scope(o.initial_kind)='AREA' AND ST_IsValid(o.footprint) THEN o.footprint ELSE o.location END,
    o.location,'SUPERSEDED',o.created_at,o.created_at
  FROM rockdev.discovery_objects o WHERE o.id=ANY(p_objects)
  ON CONFLICT(id) DO NOTHING;
  INSERT INTO rockdev.lead_identity_events(kind,lead_id,actor_id,detail,recorded_at)
  SELECT 'CREATED',o.id,'service:lead-projection',jsonb_build_object('legacyObjectId',o.id,'initialKind',o.initial_kind),o.created_at
  FROM rockdev.discovery_objects o WHERE o.id=ANY(p_objects)
    AND NOT EXISTS(SELECT 1 FROM rockdev.lead_identity_events e WHERE e.lead_id=o.id AND e.kind='CREATED');

  INSERT INTO rockdev.lead_evidence(id,kind,source,detector,source_key,content_sha256,binding,target,scope,location,score,summary,legacy_candidate_id,recorded_at)
  SELECT c.id,CASE WHEN c.pipeline='LIDAR_SCANNER' THEN 'DETECTION' ELSE 'IMPORT' END,c.pipeline,c.engine,
    left(c.pipeline||':'||coalesce(c.source_record_key,c.stable_key),600),c.source_sha256,
    jsonb_strip_nulls(jsonb_build_object('jobId',c.job_id,'importSnapshotId',c.import_snapshot_id,'sourceId',c.source_id,'modality',c.modality)),
    rockdev.lead_kind_target(c.kind),rockdev.lead_kind_scope(c.kind),c.location,c.score,
    jsonb_strip_nulls(jsonb_build_object('kind',c.kind,'areaType',rockdev.discovery_area_type(c.kind,c.payload),
      'metrics',CASE WHEN jsonb_typeof(c.payload->'metrics')='object' THEN c.payload->'metrics' END,
      'measurementStatus',CASE WHEN jsonb_typeof(c.payload->'measurementStatus')='object' THEN c.payload->'measurementStatus' END,
      'reasonCodes',CASE WHEN jsonb_typeof(c.payload->'reasonCodes')='array' THEN c.payload->'reasonCodes' END,
      'reviewFlags',CASE WHEN jsonb_typeof(c.payload->'reviewFlags')='array' THEN c.payload->'reviewFlags' END,
      'excluded',CASE WHEN c.excluded THEN true END,
      'label',c.payload#>>'{origin,label}','recordUrl',c.payload#>>'{origin,recordUrl}','attribution',c.payload#>>'{origin,attribution}',
      'geology',CASE WHEN jsonb_typeof(c.payload->'geology')='object' THEN jsonb_strip_nulls(jsonb_build_object(
        'coverage',c.payload#>>'{geology,coverage}','composition',c.payload#>>'{geology,composition}',
        'contexts',CASE WHEN jsonb_typeof(c.payload#>'{geology,contexts}')='array' THEN
          (SELECT jsonb_agg(DISTINCT x->>'suitability') FROM jsonb_array_elements(c.payload#>'{geology,contexts}') x WHERE x->>'suitability' IS NOT NULL) END,
        'lithologies',CASE WHEN jsonb_typeof(c.payload#>'{geology,lithologies}')='array' THEN
          (SELECT jsonb_agg(DISTINCT l->>'id') FROM jsonb_array_elements(c.payload#>'{geology,lithologies}') l WHERE l->>'id' IS NOT NULL) END)) END)),
    c.id,c.created_at
  FROM rockdev.discovery_candidates c WHERE c.object_id=ANY(p_objects)
  ON CONFLICT(id) DO NOTHING;
  -- New evidence joins the lead its object continues as. Evidence a person moved stays where it was put.
  INSERT INTO rockdev.lead_evidence_links(evidence_id,lead_id,currency,origin,linked_at)
  SELECT c.id,rockdev.lead_current(c.object_id),'SUPERSEDED','PROJECTION',c.created_at
  FROM rockdev.discovery_candidates c WHERE c.object_id=ANY(p_objects)
  ON CONFLICT(evidence_id) DO NOTHING;

  INSERT INTO rockdev.lead_findings(id,lead_id,determination,method,actor_id,observed_at,detail,legacy_observation_id,recorded_at)
  SELECT ob.id,rockdev.lead_current(ob.object_id),
    CASE WHEN ob.method='REVIEW' THEN 'NOTE' WHEN ob.presence='PRESENT' THEN 'PRESENT' WHEN ob.presence='ABSENT' THEN 'ABSENT' ELSE 'INCONCLUSIVE' END,
    ob.method,coalesce('user:'||ob.actor_user_id::text,'service:'||ob.actor_service),ob.observed_at,
    jsonb_build_object('legacyRevision',ob.revision,'observation',ob.observation),ob.id,ob.created_at
  FROM rockdev.discovery_observations ob WHERE ob.object_id=ANY(p_objects)
  ON CONFLICT(id) DO NOTHING;
  INSERT INTO rockdev.lead_finding_withdrawals(finding_id,reason,actor_id,recorded_at)
  SELECT w.observation_id,w.reason,'service:rockdev.catalog-import',w.created_at
  FROM rockdev.catalog_source_observation_withdrawals w JOIN rockdev.discovery_observations ob ON ob.id=w.observation_id
  WHERE ob.object_id=ANY(p_objects)
  ON CONFLICT(finding_id) DO NOTHING;

  INSERT INTO rockdev.lead_resolutions(id,lead_id,resolution,basis,place_id,place_kind,actor_id,source_table,source_key,detail,recorded_at)
  SELECT rockdev.lead_uuid(r.source_table||':'||r.source_key),rockdev.lead_current(r.object_id),r.resolution,r.basis,r.place_id,r.place_kind,r.actor_id,
    r.source_table,r.source_key,r.detail,r.recorded_at
  FROM (
    SELECT c.object_id,CASE WHEN c.outcome='BUSTED' THEN 'BUSTED' WHEN c.scope='DIRECT' THEN 'CONFIRMED' ELSE 'COMPLETED' END resolution,
      CASE WHEN c.outcome='BUSTED' THEN 'EXPLICIT' WHEN c.scope='DIRECT' THEN 'CONVERSION' ELSE 'FIRST_FIND' END basis,
      c.place_id,CASE WHEN c.place_id IS NOT NULL THEN c.target_kind END place_kind,c.actor_id,
      'opportunity_consumptions' source_table,c.object_id::text source_key,
      jsonb_build_object('requestId',c.request_id,'candidateId',c.candidate_id,'scope',c.scope) detail,c.consumed_at recorded_at
    FROM rockdev.opportunity_consumptions c WHERE c.object_id=ANY(p_objects)
    UNION ALL SELECT r.object_id,'CONFIRMED','REVIEW',r.place_id::text,r.place_kind,'user:'||r.actor_user_id::text,'discovery_place_reviews',r.object_id::text,
      jsonb_build_object('requestId',r.request_id,'candidateId',r.candidate_id,'reason',r.reason),r.reviewed_at
    FROM rockdev.discovery_place_reviews r WHERE r.object_id=ANY(p_objects) AND r.place_kind IN ('BOULDER','CLIFF')
    UNION ALL SELECT r.object_id,'CONFIRMED','REVIEW',r.place_id::text,'CLIFF','user:'||r.actor_user_id::text,'cliff_candidate_reviews',r.object_id::text,
      jsonb_build_object('requestId',r.request_id,'candidateId',r.candidate_id),r.reviewed_at
    FROM rockdev.cliff_candidate_reviews r WHERE r.object_id=ANY(p_objects)
    UNION ALL SELECT l.object_id,'ALREADY_KNOWN','LINK',l.boulder_id::text,'BOULDER','user:'||l.actor_user_id::text,'discovery_boulder_links',l.object_id::text,
      jsonb_strip_nulls(jsonb_build_object('observationId',l.observation_id)),l.created_at
    FROM rockdev.discovery_boulder_links l WHERE l.object_id=ANY(p_objects)
    UNION ALL SELECT o.id,'ALREADY_KNOWN','HUMAN_FIND',o.boulder_id::text,'BOULDER',NULL,'discovery_objects',o.id::text,'{}'::jsonb,o.created_at
    FROM rockdev.discovery_objects o WHERE o.id=ANY(p_objects) AND o.boulder_id IS NOT NULL
    UNION ALL SELECT m.object_id,'ALREADY_KNOWN','AUTOMATIC_CONTAINMENT',m.boulder_id::text,'BOULDER','service:discovery-place-matching','discovery_place_matches',m.object_id::text,
      jsonb_build_object('policy',m.policy,'candidateId',m.candidate_id,'geometryRevision',m.geometry_revision),m.created_at
    FROM rockdev.discovery_place_matches m WHERE m.object_id=ANY(p_objects)
    UNION ALL SELECT t.object_id,'OPEN','MATCH_RETIRED',NULL,NULL,'service:discovery-place-matching','discovery_place_match_retirements',t.object_id::text,
      jsonb_build_object('reason',t.reason),t.created_at
    FROM rockdev.discovery_place_match_retirements t WHERE t.object_id=ANY(p_objects)
  ) r
  ON CONFLICT DO NOTHING;
  -- An automatic match was a rule's opinion. It stays in force, and a person is asked to confirm or undo it.
  INSERT INTO rockdev.lead_matches(id,lead_id,place_id,basis,created_at)
  SELECT rockdev.lead_uuid('legacy-match:'||m.object_id::text),rockdev.lead_current(m.object_id),m.boulder_id::text,'LEGACY_AUTOMATIC_MATCH',m.created_at
  FROM rockdev.discovery_place_matches m WHERE m.object_id=ANY(p_objects)
    AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_place_match_retirements t WHERE t.object_id=m.object_id)
  ON CONFLICT DO NOTHING;
  UPDATE rockdev.lead_matches SET state='OBSOLETE'
  WHERE state='PENDING' AND basis='LEGACY_AUTOMATIC_MATCH' AND id IN (
    SELECT rockdev.lead_uuid('legacy-match:'||t.object_id::text) FROM rockdev.discovery_place_match_retirements t WHERE t.object_id=ANY(p_objects));

  INSERT INTO rockdev.lead_discoveries(lead_id,place_id,place_kind,origin,source,recorded_at)
  SELECT rockdev.lead_current(d.object_id),d.place_id,d.place_kind,d.origin,d.source,d.recorded_at FROM (
    SELECT x.object_id,x.place_id,coalesce(x.origin->>'target',c.target_kind) place_kind,x.origin,'opportunity_provenance_outbox' source,
      coalesce((x.origin->>'consumedAt')::timestamptz,c.consumed_at) recorded_at
    FROM rockdev.opportunity_provenance_outbox x JOIN rockdev.opportunity_consumptions c USING(object_id) WHERE x.object_id=ANY(p_objects)
    UNION ALL SELECT r.object_id,r.place_id::text,r.place_kind,'{}'::jsonb,'discovery_place_reviews',r.reviewed_at
    FROM rockdev.discovery_place_reviews r WHERE r.object_id=ANY(p_objects) AND r.place_kind IN ('BOULDER','CLIFF')
    UNION ALL SELECT r.object_id,r.place_id::text,'CLIFF','{}'::jsonb,'cliff_candidate_reviews',r.reviewed_at
    FROM rockdev.cliff_candidate_reviews r WHERE r.object_id=ANY(p_objects)
  ) d WHERE d.place_kind IN ('BOULDER','CLIFF')
  ON CONFLICT(lead_id,place_id) DO NOTHING;

  INSERT INTO rockdev.lead_assessments(id,lead_id,algorithm,assessment,legacy_table,legacy_id,created_at)
  SELECT a.id,rockdev.lead_current(a.object_id),a.algorithm,a.assessment,a.legacy_table,a.id,a.created_at FROM (
    SELECT x.id,x.object_id,'legacy-context-assessment' algorithm,'discovery_context_assessments' legacy_table,x.created_at,
      jsonb_strip_nulls(jsonb_build_object('contract','rockdev.lead-assessment.legacy.v1','kind',x.kind,'excluded',x.excluded,
        'exclusionReasons',to_jsonb(x.exclusion_reasons),'scoreAdjustment',x.score_adjustment,'gateDecision',x.geological_gate->>'decision',
        'contextEpoch',x.context_epoch,'candidateId',x.candidate_id,'observationId',x.observation_id)) assessment
    FROM rockdev.discovery_context_assessments x WHERE x.object_id=ANY(p_objects)
    UNION ALL SELECT x.id,x.object_id,'legacy-object-assessment','discovery_object_assessments',x.created_at,
      jsonb_strip_nulls(jsonb_build_object('contract','rockdev.lead-assessment.legacy.v1','excluded',x.excluded,
        'exclusionReasons',to_jsonb(x.exclusion_reasons),'scoreAdjustment',x.score_adjustment,'gateDecision',x.geological_gate->>'decision',
        'observationId',x.observation_id))
    FROM rockdev.discovery_object_assessments x WHERE x.object_id=ANY(p_objects)
  ) a
  ON CONFLICT DO NOTHING;

  INSERT INTO rockdev.lead_identity_events(kind,lead_id,actor_id,detail,recorded_at)
  SELECT 'REMOVED',rockdev.lead_current(r.object_id),'service:lead-projection',
    jsonb_build_object('reason',r.reason,'boundarySnapshotId',r.boundary_snapshot_id,'retainedCandidateIds',to_jsonb(r.retained_candidate_ids)),r.removed_at
  FROM rockdev.discovery_candidate_removals r WHERE r.object_id=ANY(p_objects)
  ON CONFLICT DO NOTHING;

  SELECT coalesce(array_agg(DISTINCT rockdev.lead_current(u.object_id)),'{}') INTO touched FROM unnest(p_objects) u(object_id)
  WHERE EXISTS(SELECT 1 FROM rockdev.leads l WHERE l.id=u.object_id);
  RETURN touched;
END $$;

-- Whether a projected candidate's source is in use: the same rule the opportunity map applies. Candidates in a
-- cell chosen to measure the scanner's false positives are held back whatever their source.
CREATE FUNCTION rockdev.lead_legacy_currency(p_candidates uuid[]) RETURNS TABLE(candidate_id uuid,currency text)
LANGUAGE sql STABLE SET search_path TO pg_catalog,public AS $$
  WITH scanner AS MATERIALIZED (SELECT rockdev.discovery_current_scanner_revision() id),
  active AS MATERIALIZED (
    SELECT DISTINCT ON(a.pipeline) a.pipeline,a.snapshot_id FROM rockdev.candidate_import_activations a ORDER BY a.pipeline,a.id DESC),
  sourced AS (
    SELECT c.id,c.location,EXISTS(SELECT 1 FROM rockdev.discovery_candidate_removals r WHERE r.object_id=c.object_id) removed,CASE
      WHEN c.pipeline='LIDAR_SCANNER' THEN CASE
        WHEN c.modality='LIDAR' AND EXISTS(SELECT 1 FROM rockdev.discovery_scan_revision_bindings b,scanner s
          WHERE b.job_id=c.job_id AND (s.id IS NULL OR b.revision_id=s.id)) THEN 'CURRENT' ELSE 'SUPERSEDED' END
      WHEN NOT (SELECT p.enabled FROM rockdev.candidate_pipelines p WHERE p.key=c.pipeline) THEN 'DISABLED'
      WHEN c.import_snapshot_id=(SELECT a.snapshot_id FROM active a WHERE a.pipeline=c.pipeline) THEN 'CURRENT'
      ELSE 'SUPERSEDED' END currency
    FROM rockdev.discovery_candidates c WHERE c.id=ANY(p_candidates))
  SELECT s.id,CASE
    WHEN s.removed THEN 'REMOVED'
    WHEN s.currency='CURRENT' AND EXISTS(SELECT 1 FROM rockdev.discovery_canary_cells canary WHERE canary.kind='NEGATIVE'
      AND canary.cell_x=floor(ST_X(ST_Transform(s.location,3763))/512)::int
      AND canary.cell_y=floor(ST_Y(ST_Transform(s.location,3763))/512)::int) THEN 'CALIBRATION'
    ELSE s.currency END
  FROM sourced s
$$;

-- Step two: derive each lead from what is linked to it now. Returns how many leads changed.
CREATE FUNCTION rockdev.lead_refresh(p_leads uuid[]) RETURNS integer LANGUAGE plpgsql SET search_path TO pg_catalog,public AS $$
DECLARE changed integer;
BEGIN
  UPDATE rockdev.lead_evidence_links l SET currency=x.currency
  FROM rockdev.lead_legacy_currency(ARRAY(SELECT k.evidence_id FROM rockdev.lead_evidence_links k JOIN rockdev.lead_evidence e ON e.id=k.evidence_id
    WHERE k.lead_id=ANY(p_leads) AND e.legacy_candidate_id IS NOT NULL)) x
  WHERE l.evidence_id=x.candidate_id AND l.currency IS DISTINCT FROM x.currency;

  WITH links AS MATERIALIZED (
    SELECT l.lead_id,l.evidence_id,l.currency,e.source,e.kind,e.target,e.scope,e.score,e.recorded_at,e.legacy_candidate_id,e.summary,
      e.location,e.geometry,e.uncertainty_metres,c.object_id
    FROM rockdev.lead_evidence_links l JOIN rockdev.lead_evidence e ON e.id=l.evidence_id
    LEFT JOIN rockdev.discovery_candidates c ON c.id=e.legacy_candidate_id
    WHERE l.lead_id=ANY(p_leads) AND l.role='SUPPORTING'
  ), effective AS MATERIALIZED (
    -- What the qualified legacy pipeline concludes for each object: kind after human correction, score after
    -- learning, exclusions. Empty for objects it no longer shows.
    SELECT DISTINCT ON(f.object_id) f.object_id,f.id candidate_id,f.kind,f.score,f.excluded,f.exclusion_reasons,f.payload->>'areaType' area_type
    FROM rockdev.discovery_effective_candidate_read(ARRAY(SELECT DISTINCT object_id FROM links WHERE object_id IS NOT NULL AND currency='CURRENT')) f
    ORDER BY f.object_id,f.created_at DESC,f.id DESC
  ), ranked AS MATERIALIZED (
    SELECT links.*,f.kind effective_kind,f.score effective_score,f.excluded effective_excluded,f.exclusion_reasons effective_reasons,f.area_type effective_area_type,
      row_number() OVER (PARTITION BY links.lead_id ORDER BY (links.currency='CURRENT') DESC,(f.candidate_id IS NOT NULL) DESC,
        (links.kind='REPORT') ASC,links.recorded_at DESC,links.score DESC NULLS LAST,links.evidence_id DESC) position
    FROM links LEFT JOIN effective f ON f.candidate_id=links.evidence_id
  ), totals AS MATERIALIZED (
    SELECT lead_id,count(*)::int evidence_count,count(*) FILTER(WHERE currency='CURRENT')::int current_count,
      bool_or(currency='REMOVED') removed,
      coalesce(array_agg(DISTINCT source ORDER BY source) FILTER(WHERE currency='CURRENT'),array_agg(DISTINCT source ORDER BY source)) sources,
      md5(string_agg(evidence_id::text||currency,',' ORDER BY evidence_id)) fingerprint
    FROM links GROUP BY lead_id
  ), family AS MATERIALIZED (
    SELECT lead_id,member_id FROM rockdev.lead_family(p_leads)
  ), findings AS MATERIALIZED (
    SELECT m.lead_id,count(*)::int finding_count,
      (array_agg(f.determination ORDER BY f.observed_at DESC,f.recorded_at DESC,f.id DESC) FILTER(WHERE f.determination<>'NOTE'))[1] last_finding,
      max(f.observed_at) FILTER(WHERE f.determination<>'NOTE') last_finding_at
    FROM family m JOIN rockdev.lead_findings f ON f.lead_id=m.member_id
    WHERE NOT EXISTS(SELECT 1 FROM rockdev.lead_finding_withdrawals w WHERE w.finding_id=f.id)
    GROUP BY m.lead_id
  ), resolved AS MATERIALIZED (
    SELECT DISTINCT ON(m.lead_id) m.lead_id,r.resolution,r.place_id
    FROM family m JOIN rockdev.lead_resolutions r ON r.lead_id=m.member_id
    WHERE r.basis<>'MATCH_RETIRED'
      AND NOT (r.basis='AUTOMATIC_CONTAINMENT' AND EXISTS(SELECT 1 FROM rockdev.lead_resolutions t
        WHERE t.lead_id=r.lead_id AND t.basis='MATCH_RETIRED' AND t.source_key=r.source_key))
    ORDER BY m.lead_id,r.recorded_at DESC,r.id DESC
  ), derived AS MATERIALIZED (
    SELECT lead.id,
      coalesce(CASE WHEN p.effective_kind IS NOT NULL THEN rockdev.lead_kind_target(p.effective_kind) END,p.target,lead.target) target,
      coalesce(CASE WHEN p.effective_kind IS NOT NULL THEN rockdev.lead_kind_scope(p.effective_kind) END,p.scope,lead.scope) scope,
      coalesce(p.effective_area_type,p.summary->>'areaType') area_type,
      coalesce(CASE WHEN p.legacy_candidate_id IS NULL THEN p.geometry
        WHEN p.scope='AREA' OR p.source='LIDAR_SCANNER' THEN (SELECT CASE WHEN ST_IsValid(c.footprint) THEN c.footprint END FROM rockdev.discovery_candidates c WHERE c.id=p.legacy_candidate_id)
        END,p.location,lead.geometry) geometry,
      coalesce(p.location,lead.location) location,
      CASE WHEN p.evidence_id IS NULL THEN lead.uncertainty_metres ELSE p.uncertainty_metres END uncertainty_metres,
      CASE WHEN lead.state='MERGED' THEN 'MERGED' WHEN t.removed THEN 'REMOVED' WHEN coalesce(t.current_count,0)>0 THEN 'ACTIVE' ELSE 'SUPERSEDED' END state,
      coalesce(r.resolution,'OPEN') resolution,CASE WHEN coalesce(r.resolution,'OPEN') IN ('CONFIRMED','ALREADY_KNOWN') THEN r.place_id END place_id,
      p.evidence_id primary_evidence_id,coalesce(t.sources,'{}') sources,coalesce(t.evidence_count,0) evidence_count,coalesce(t.current_count,0) current_count,
      coalesce(f.finding_count,0) finding_count,f.last_finding,f.last_finding_at,
      (SELECT count(DISTINCT d.place_id)::int FROM family m JOIN rockdev.lead_discoveries d ON d.lead_id=m.member_id WHERE m.lead_id=lead.id) discovery_count,
      coalesce(p.effective_excluded,(p.summary->>'excluded')::boolean,false) OR coalesce(f.last_finding='ABSENT',false) excluded,
      coalesce(p.effective_reasons,'[]'::jsonb)||CASE WHEN f.last_finding='ABSENT' AND NOT coalesce(p.effective_reasons,'[]'::jsonb) ? 'HUMAN_RECORDED_ABSENCE'
        THEN '["HUMAN_RECORDED_ABSENCE"]'::jsonb ELSE '[]'::jsonb END exclusion_reasons,
      -- Only the qualified pipeline's conclusion about evidence in use. Other sources are weighed by the assessment.
      CASE WHEN p.legacy_candidate_id IS NOT NULL AND p.currency='CURRENT' THEN coalesce(p.effective_score,p.score) END detector_score,
      (SELECT ST_Distance(k.location::geography,coalesce(p.location,lead.location)::geography) FROM rockdev.lead_known_places k
        WHERE k.id IS DISTINCT FROM CASE WHEN coalesce(r.resolution,'OPEN') IN ('CONFIRMED','ALREADY_KNOWN') THEN r.place_id END
        ORDER BY k.location::geography<->coalesce(p.location,lead.location)::geography LIMIT 1) nearest_place_metres,
      t.fingerprint
    FROM rockdev.leads lead
    LEFT JOIN ranked p ON p.lead_id=lead.id AND p.position=1
    LEFT JOIN totals t ON t.lead_id=lead.id
    LEFT JOIN findings f ON f.lead_id=lead.id
    LEFT JOIN resolved r ON r.lead_id=lead.id
    WHERE lead.id=ANY(p_leads)
  ), basis AS MATERIALIZED (
    SELECT d.*,encode(sha256(convert_to(concat_ws('|',d.target,d.scope,d.area_type,d.state,d.resolution,d.place_id,d.primary_evidence_id,d.fingerprint,
      d.finding_count,d.last_finding,d.discovery_count,d.excluded,d.exclusion_reasons::text,round(d.detector_score::numeric,6),
      round(d.nearest_place_metres::numeric,0),round(d.uncertainty_metres::numeric,2),md5(ST_AsEWKB(d.geometry)::text)),'UTF8')),'hex') basis_sha256
    FROM derived d
  )
  UPDATE rockdev.leads lead SET target=b.target,scope=b.scope,area_type=b.area_type,geometry=b.geometry,location=b.location,
    uncertainty_metres=b.uncertainty_metres,state=b.state,resolution=b.resolution,place_id=b.place_id,primary_evidence_id=b.primary_evidence_id,
    sources=b.sources,evidence_count=b.evidence_count,current_evidence_count=b.current_count,finding_count=b.finding_count,
    last_finding=b.last_finding,last_finding_at=b.last_finding_at,discovery_count=b.discovery_count,excluded=b.excluded,
    exclusion_reasons=b.exclusion_reasons,detector_score=b.detector_score,nearest_place_metres=b.nearest_place_metres,
    basis_sha256=b.basis_sha256,assessment_stale=true,revision=lead.revision+1,updated_at=clock_timestamp()
  FROM basis b WHERE lead.id=b.id AND lead.basis_sha256 IS DISTINCT FROM b.basis_sha256;
  GET DIAGNOSTICS changed=ROW_COUNT;
  RETURN changed;
END $$;

-- Changes to the legacy tables queue their objects. The queue is all these triggers touch.
CREATE FUNCTION rockdev.lead_queue_changed_objects() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog AS $$
BEGIN
  INSERT INTO rockdev.lead_projection_queue(object_id) SELECT DISTINCT object_id FROM changed WHERE object_id IS NOT NULL;
  RETURN NULL;
END $$;
CREATE FUNCTION rockdev.lead_queue_changed_candidates() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog AS $$
BEGIN
  INSERT INTO rockdev.lead_projection_queue(object_id)
  SELECT DISTINCT c.object_id FROM changed JOIN rockdev.discovery_candidates c ON c.id=changed.candidate_id;
  RETURN NULL;
END $$;
CREATE FUNCTION rockdev.lead_queue_changed_observations() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog AS $$
BEGIN
  INSERT INTO rockdev.lead_projection_queue(object_id)
  SELECT DISTINCT ob.object_id FROM changed JOIN rockdev.discovery_observations ob ON ob.id=changed.observation_id;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION rockdev.lead_queue_changed_objects(),rockdev.lead_queue_changed_candidates(),rockdev.lead_queue_changed_observations() FROM PUBLIC;
DO $$ DECLARE name text; BEGIN
  FOREACH name IN ARRAY ARRAY['discovery_candidates','discovery_observations','opportunity_consumptions','opportunity_provenance_outbox',
    'discovery_candidate_removals','discovery_place_reviews','cliff_candidate_reviews','discovery_boulder_links','discovery_place_matches',
    'discovery_place_match_retirements','discovery_context_assessments','discovery_object_assessments'] LOOP
    EXECUTE format('CREATE TRIGGER lead_projection_queue AFTER INSERT ON rockdev.%I REFERENCING NEW TABLE AS changed
      FOR EACH STATEMENT EXECUTE FUNCTION rockdev.lead_queue_changed_objects()',name);
  END LOOP;
END $$;
CREATE TRIGGER lead_projection_queue AFTER INSERT ON rockdev.discovery_candidate_coverage REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.lead_queue_changed_candidates();
CREATE TRIGGER lead_projection_queue_update AFTER UPDATE ON rockdev.discovery_candidate_coverage REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.lead_queue_changed_candidates();
CREATE TRIGGER lead_projection_queue AFTER INSERT ON rockdev.catalog_source_observation_withdrawals REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.lead_queue_changed_observations();

-- Dataset editions, detector registrations and processing history, read from where they are already kept.
CREATE VIEW rockdev.lead_dataset_editions AS
  SELECT s.id::text id,s.pipeline source,'IMPORT'::text kind,s.source_sha256 content_sha256,s.feature_count::bigint records,s.created_at,
    (SELECT min(a.activated_at) FROM rockdev.candidate_import_activations a WHERE a.snapshot_id=s.id) activated_at,
    s.id=(SELECT a.snapshot_id FROM rockdev.candidate_import_activations a WHERE a.pipeline=s.pipeline ORDER BY a.id DESC LIMIT 1) in_use
  FROM rockdev.candidate_import_snapshots s
  UNION ALL
  SELECT d.manifest_sha256,d.source_id,d.modality,d.manifest_sha256,NULL::bigint,d.created_at,d.created_at,true
  FROM rockdev.discovery_sources d;
CREATE VIEW rockdev.lead_detector_registrations AS
  SELECT p.key source,p.label,'IMPORTER'::text kind,NULL::text version,p.enabled,p.attribution,p.reference_url,p.updated_at registered_at,true in_use
  FROM rockdev.candidate_pipelines p WHERE p.key<>'LIDAR_SCANNER'
  UNION ALL
  SELECT 'LIDAR_SCANNER',r.label,'DETECTOR',r.id,(SELECT p.enabled FROM rockdev.candidate_pipelines p WHERE p.key='LIDAR_SCANNER'),NULL,NULL,r.first_seen_at,
    r.id=rockdev.discovery_current_scanner_revision()
  FROM rockdev.discovery_scanner_revisions r;
CREATE VIEW rockdev.lead_processing_history AS
  SELECT j.id,j.kind,j.territory,b.revision_id detector_version,
    CASE j.state WHEN 'QUEUED' THEN 'WAITING' WHEN 'RUNNING' THEN 'RUNNING' WHEN 'NO_DATA' THEN 'UNAVAILABLE_DATA'
      WHEN 'COMPLETED' THEN CASE WHEN b.revision_id IS NOT NULL AND b.revision_id IS DISTINCT FROM rockdev.discovery_current_scanner_revision() THEN 'SUPERSEDED' ELSE 'COMPLETED' END
      WHEN 'SKIPPED' THEN 'INSUFFICIENT_QUALITY' ELSE CASE WHEN j.failure_code IS NOT NULL THEN 'FAILED' ELSE 'CANCELLED' END END state,
    j.failure_code,j.queued_at,j.completed_at,j.finished_at,
    (SELECT count(*) FROM rockdev.discovery_receipts r WHERE r.job_id=j.id) receipts
  FROM rockdev.discovery_jobs j LEFT JOIN rockdev.discovery_scan_revision_bindings b ON b.job_id=j.id
  WHERE j.kind='SCAN';

DO $$ DECLARE role text; BEGIN
  FOREACH role IN ARRAY ARRAY['rockdev_api','rockdev_operator'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role) THEN
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON rockdev.leads,rockdev.lead_evidence_links,rockdev.lead_matches,rockdev.lead_projection_state,
        rockdev.lead_migration_runs TO %I',role);
      EXECUTE format('GRANT SELECT,INSERT ON rockdev.lead_evidence,rockdev.lead_findings,rockdev.lead_finding_withdrawals,rockdev.lead_resolutions,
        rockdev.lead_discoveries,rockdev.lead_assessments,rockdev.lead_identity_events,rockdev.lead_mutations,rockdev.lead_reconciliation_reports TO %I',role);
      EXECUTE format('GRANT SELECT ON rockdev.lead_known_places TO %I',role);
      -- UPDATE is what lets a step lock the rows it is about to take.
      EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON rockdev.lead_projection_queue TO %I',role);
      EXECUTE format('GRANT SELECT ON rockdev.lead_dataset_editions,rockdev.lead_detector_registrations,rockdev.lead_processing_history TO %I',role);
      EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.lead_current(uuid),rockdev.lead_uuid(text),rockdev.lead_kind_target(text),rockdev.lead_kind_scope(text),
        rockdev.lead_project(uuid[]),rockdev.lead_legacy_currency(uuid[]),rockdev.lead_refresh(uuid[]),rockdev.lead_family(uuid[]) TO %I',role);
    END IF;
  END LOOP;
END $$;
