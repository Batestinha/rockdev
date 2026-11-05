-- Scanner-owned derived training input. Original claims and human decisions
-- stay in their immutable histories; model snapshots retain the exact input.
CREATE TABLE rockdev.physical_place_position_evidence (
 place_id uuid NOT NULL REFERENCES rockdev.boulders(id),geometry_revision bigint NOT NULL,
 mutation_id uuid NOT NULL,actor_user_id uuid NOT NULL,location public.geometry(Point,4326) NOT NULL,
 horizontal_uncertainty_metres double precision CHECK(horizontal_uncertainty_metres BETWEEN 0 AND 20000000),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(place_id,geometry_revision)
);
CREATE TRIGGER physical_position_immutable BEFORE UPDATE OR DELETE ON rockdev.physical_place_position_evidence
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER physical_position_no_truncate BEFORE TRUNCATE ON rockdev.physical_place_position_evidence
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
REVOKE ALL ON rockdev.physical_place_position_evidence FROM PUBLIC;
GRANT SELECT,INSERT ON rockdev.physical_place_position_evidence TO rockdev_api,rockdev_mergin_worker;
GRANT SELECT ON rockdev.physical_place_position_evidence TO rockdev_operator;

CREATE TABLE rockdev.discovery_area_learning_evidence (
 place_id uuid NOT NULL REFERENCES rockdev.boulders(id),evidence_key text NOT NULL,
 evidence_sha256 text NOT NULL CHECK(evidence_sha256 ~ '^[a-f0-9]{64}$'),
 kind text NOT NULL CHECK(kind IN('BOULDER','LOW_CLIFF')),
 active boolean NOT NULL,region public.geometry(Polygon,4326),
 support jsonb NOT NULL,updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(place_id,evidence_key),CHECK(NOT active OR region IS NOT NULL)
);
CREATE INDEX area_learning_region ON rockdev.discovery_area_learning_evidence USING gist(region) WHERE active;
CREATE TABLE rockdev.discovery_point_area_dependencies (
 model_sha256 text NOT NULL REFERENCES rockdev.discovery_point_rank_models(sha256),
 place_id uuid NOT NULL,evidence_key text NOT NULL,evidence_sha256 text NOT NULL,
 scan_job_ids uuid[] NOT NULL,
 PRIMARY KEY(model_sha256,place_id)
);
CREATE TRIGGER point_area_dependencies_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_point_area_dependencies
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER point_area_dependencies_no_truncate BEFORE TRUNCATE ON rockdev.discovery_point_area_dependencies
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE FUNCTION rockdev.area_learning_scan_withdrawn() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:point-community-learning',0));
 UPDATE rockdev.discovery_point_rank_active active SET invalidated=true
 WHERE EXISTS(SELECT 1 FROM rockdev.discovery_point_area_dependencies dependency
   JOIN rockdev.discovery_jobs job ON job.id=ANY(dependency.scan_job_ids)
   WHERE dependency.model_sha256=active.model_sha256 AND job.payload#>>'{configuration,scannerRevision}'=NEW.revision_id);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.area_learning_scan_withdrawn() FROM PUBLIC;
CREATE TRIGGER area_learning_scan_withdrawn AFTER INSERT ON rockdev.discovery_scanner_withdrawals
 FOR EACH ROW EXECUTE FUNCTION rockdev.area_learning_scan_withdrawn();
CREATE FUNCTION rockdev.area_learning_evidence_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.evidence_sha256=NEW.evidence_sha256 AND OLD.active=NEW.active THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:point-community-learning',0));
 UPDATE rockdev.discovery_point_rank_active active SET invalidated=true
 WHERE EXISTS(SELECT 1 FROM rockdev.discovery_point_area_dependencies dependency
   WHERE dependency.model_sha256=active.model_sha256 AND dependency.place_id=NEW.place_id
     AND (dependency.evidence_sha256<>NEW.evidence_sha256 OR NOT NEW.active));
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.area_learning_evidence_changed() FROM PUBLIC;
CREATE TRIGGER area_learning_evidence_changed AFTER INSERT OR UPDATE ON rockdev.discovery_area_learning_evidence
 FOR EACH ROW EXECUTE FUNCTION rockdev.area_learning_evidence_changed();
REVOKE ALL ON rockdev.discovery_area_learning_evidence,rockdev.discovery_point_area_dependencies FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE ON rockdev.discovery_area_learning_evidence TO rockdev_api,rockdev_mergin_worker;
GRANT SELECT,INSERT ON rockdev.discovery_point_area_dependencies TO rockdev_api;
GRANT SELECT ON rockdev.discovery_area_learning_evidence,rockdev.discovery_point_area_dependencies TO rockdev_operator;

CREATE FUNCTION rockdev.area_learning_place_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 UPDATE rockdev.discovery_area_learning_evidence evidence SET active=false,updated_at=clock_timestamp()
 WHERE evidence.place_id=NEW.id AND evidence.active AND (
   NEW.standalone_lifecycle<>'DEVELOPMENT_ADVANCED' OR NEW.archived_at IS NOT NULL OR NEW.tombstoned_at IS NOT NULL
   OR evidence.kind<>NEW.feature_kind OR (NEW.location IS NOT NULL AND NOT ST_Covers(evidence.region,NEW.location))
   OR (evidence.evidence_key='development-stage' AND OLD.parent_place_id IS DISTINCT FROM NEW.parent_place_id));
 IF OLD.parent_place_id IS DISTINCT FROM NEW.parent_place_id THEN
   INSERT INTO rockdev.discovery_place_match_queue(boulder_id) VALUES(NEW.id)
   ON CONFLICT(boulder_id) DO UPDATE SET state='QUEUED',updated_at=clock_timestamp();
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.area_learning_place_changed() FROM PUBLIC;
CREATE TRIGGER area_learning_place_changed AFTER UPDATE OF standalone_lifecycle,location,archived_at,tombstoned_at,feature_kind,parent_place_id
 ON rockdev.boulders FOR EACH ROW EXECUTE FUNCTION rockdev.area_learning_place_changed();
CREATE FUNCTION rockdev.area_learning_sector_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF public.ST_AsEWKB(OLD.footprint) IS NOT DISTINCT FROM public.ST_AsEWKB(NEW.footprint) AND OLD.footprint_mode IS NOT DISTINCT FROM NEW.footprint_mode
   AND OLD.tombstoned_at IS NOT DISTINCT FROM NEW.tombstoned_at THEN RETURN NEW; END IF;
 UPDATE rockdev.discovery_area_learning_evidence evidence SET active=false,updated_at=clock_timestamp()
 FROM rockdev.boulders place WHERE evidence.place_id=place.id AND place.parent_place_id=NEW.id
   AND evidence.evidence_key='development-stage' AND evidence.active;
 INSERT INTO rockdev.discovery_place_match_queue(boulder_id)
 SELECT id FROM rockdev.boulders WHERE parent_place_id=NEW.id AND tombstoned_at IS NULL
 ON CONFLICT(boulder_id) DO UPDATE SET state='QUEUED',updated_at=clock_timestamp();
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.area_learning_sector_changed() FROM PUBLIC;
CREATE TRIGGER area_learning_sector_changed AFTER UPDATE OF footprint,footprint_mode,tombstoned_at
 ON rockdev.development_place_containers FOR EACH ROW EXECUTE FUNCTION rockdev.area_learning_sector_changed();

-- Historical stage records did not retain accuracy. Keep them, but do not
-- certify old point models using an accuracy value that was never measured.
UPDATE rockdev.discovery_point_rank_active active SET invalidated=true
 WHERE EXISTS(SELECT 1 FROM rockdev.discovery_point_rank_dependencies dependency
 JOIN rockdev.discovery_observations observation ON observation.id=dependency.observation_id
 WHERE dependency.model_sha256=active.model_sha256 AND observation.method='PLACE_STAGE'
   AND NOT coalesce((observation.observation->>'horizontalUncertaintyMetres')::numeric BETWEEN 0 AND 10,false));

INSERT INTO rockdev.catalog_import_queue(source_id,source_subject_id,sequence)
 SELECT source_id,source_subject_id,sequence FROM rockdev.catalog_source_bindings WHERE record_kind='BOULDER'
 ON CONFLICT(source_id,source_subject_id) DO UPDATE SET sequence=greatest(rockdev.catalog_import_queue.sequence,excluded.sequence);
INSERT INTO rockdev.discovery_place_match_queue(boulder_id)
 SELECT DISTINCT decision.place_id FROM rockdev.physical_place_stage_decisions decision
 JOIN rockdev.boulders place ON place.id=decision.place_id
 WHERE place.tombstoned_at IS NULL AND place.standalone_lifecycle='DEVELOPMENT_ADVANCED'
 ON CONFLICT(boulder_id) DO UPDATE SET state='QUEUED',updated_at=clock_timestamp();
