-- Disposable specialist projection. Only the climbing owner supplies these
-- records; this database retains scanner evidence and immutable model inputs.
CREATE TABLE rockdev.climbing_cache_state (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 configured boolean NOT NULL DEFAULT false, through bigint NOT NULL DEFAULT 0 CHECK(through>=0),
 ready boolean NOT NULL DEFAULT false, refreshed_at timestamptz
);
INSERT INTO rockdev.climbing_cache_state(singleton) VALUES(true);
CREATE TABLE rockdev.climbing_cache (
 id text PRIMARY KEY, revision bigint NOT NULL CHECK(revision>0), available boolean NOT NULL,
 aliases text[] NOT NULL, record jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(record->>'id'=id AND (record->>'revision')::bigint=revision)
);
CREATE INDEX climbing_cache_aliases ON rockdev.climbing_cache USING gin(aliases);
REVOKE ALL ON rockdev.climbing_cache,rockdev.climbing_cache_state FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON rockdev.climbing_cache,rockdev.climbing_cache_state TO rockdev_api;
GRANT SELECT ON rockdev.climbing_cache,rockdev.climbing_cache_state TO rockdev_operator,rockdev_mergin_worker;

-- An area label belongs to a canonical place, which need not be a boulder or
-- have a legacy UUID. Existing evidence and model snapshots remain retained.
ALTER TABLE rockdev.discovery_area_learning_evidence
 DROP CONSTRAINT discovery_area_learning_evidence_place_id_fkey,
 DROP CONSTRAINT discovery_area_learning_evidence_kind_check,
 ALTER COLUMN place_id TYPE text USING place_id::text,
 ADD COLUMN owner text NOT NULL DEFAULT 'LEGACY' CHECK(owner IN('LEGACY','ROCKEXPLORER')),
 ADD CHECK(kind IN('BOULDER','LOW_CLIFF','SECTOR','AREA'));
ALTER TABLE rockdev.discovery_point_area_dependencies ALTER COLUMN place_id TYPE text USING place_id::text;

CREATE OR REPLACE FUNCTION rockdev.area_learning_place_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 UPDATE rockdev.discovery_area_learning_evidence evidence SET active=false,updated_at=clock_timestamp()
 WHERE evidence.owner='LEGACY' AND evidence.place_id=NEW.id::text AND evidence.active AND (
   NEW.standalone_lifecycle<>'DEVELOPMENT_ADVANCED' OR NEW.archived_at IS NOT NULL OR NEW.tombstoned_at IS NOT NULL
   OR evidence.kind<>NEW.feature_kind OR (NEW.location IS NOT NULL AND NOT ST_Covers(evidence.region,NEW.location))
   OR (evidence.evidence_key='development-stage' AND OLD.parent_place_id IS DISTINCT FROM NEW.parent_place_id));
 IF OLD.parent_place_id IS DISTINCT FROM NEW.parent_place_id THEN
   INSERT INTO rockdev.discovery_place_match_queue(boulder_id) VALUES(NEW.id)
   ON CONFLICT(boulder_id) DO UPDATE SET state='QUEUED',updated_at=clock_timestamp();
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION rockdev.area_learning_sector_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF public.ST_AsEWKB(OLD.footprint) IS NOT DISTINCT FROM public.ST_AsEWKB(NEW.footprint) AND OLD.footprint_mode IS NOT DISTINCT FROM NEW.footprint_mode
   AND OLD.tombstoned_at IS NOT DISTINCT FROM NEW.tombstoned_at THEN RETURN NEW; END IF;
 UPDATE rockdev.discovery_area_learning_evidence evidence SET active=false,updated_at=clock_timestamp()
 FROM rockdev.boulders place WHERE evidence.place_id=place.id::text AND place.parent_place_id=NEW.id
   AND evidence.owner='LEGACY' AND evidence.evidence_key='development-stage' AND evidence.active;
 INSERT INTO rockdev.discovery_place_match_queue(boulder_id)
 SELECT id FROM rockdev.boulders WHERE parent_place_id=NEW.id AND tombstoned_at IS NULL
 ON CONFLICT(boulder_id) DO UPDATE SET state='QUEUED',updated_at=clock_timestamp();
 RETURN NEW;
END $$;

CREATE VIEW rockdev.discovery_area_learning_current WITH(security_invoker=true) AS
 SELECT evidence.* FROM rockdev.discovery_area_learning_evidence evidence
 CROSS JOIN rockdev.climbing_cache_state state
 LEFT JOIN rockdev.climbing_cache core ON core.id=evidence.place_id
 LEFT JOIN rockdev.boulders place ON place.id::text=evidence.place_id
 WHERE evidence.active AND CASE WHEN state.configured THEN
   evidence.owner='ROCKEXPLORER' AND state.ready AND state.refreshed_at>clock_timestamp()-interval '60 seconds'
   AND core.available AND core.record->>'stage'='DEVELOPMENT_ADVANCED' AND core.record->>'kind'=evidence.kind
   AND NOT EXISTS(SELECT 1 FROM rockdev.boulders old WHERE old.id::text=ANY(core.aliases)
     AND rockdev.product_place_is_quarantined(NULL,old.id))
 ELSE evidence.owner='LEGACY' AND place.standalone_lifecycle='DEVELOPMENT_ADVANCED'
   AND place.tombstoned_at IS NULL AND place.archived_at IS NULL AND place.feature_kind=evidence.kind
   AND NOT rockdev.product_place_is_quarantined(NULL,place.id)
   AND (place.location IS NULL OR public.ST_Covers(evidence.region,place.location)) END;
REVOKE ALL ON rockdev.discovery_area_learning_current FROM PUBLIC;
GRANT SELECT ON rockdev.discovery_area_learning_current TO rockdev_api,rockdev_operator;
