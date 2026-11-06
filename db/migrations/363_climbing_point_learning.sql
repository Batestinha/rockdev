CREATE TABLE rockdev.discovery_core_learning_evidence (
 place_id text PRIMARY KEY REFERENCES rockdev.climbing_cache(id),record_revision bigint NOT NULL,
 evidence_sha256 text NOT NULL CHECK(evidence_sha256~'^[a-f0-9]{64}$'),
 active boolean NOT NULL,kind text NOT NULL CHECK(kind IN('BOULDER','LOW_CLIFF')),
 location public.geometry(Point,4326),support jsonb NOT NULL,
 CHECK(NOT active OR location IS NOT NULL)
);
CREATE INDEX core_learning_location ON rockdev.discovery_core_learning_evidence USING gist(location) WHERE active;
CREATE TABLE rockdev.discovery_core_learning_groups(place_id text PRIMARY KEY,spatial_group text NOT NULL);
CREATE TRIGGER core_learning_groups_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_core_learning_groups
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER core_learning_groups_no_truncate BEFORE TRUNCATE ON rockdev.discovery_core_learning_groups
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TABLE rockdev.discovery_point_core_dependencies (
 model_sha256 text NOT NULL REFERENCES rockdev.discovery_point_rank_models(sha256),
 place_id text NOT NULL,evidence_sha256 text NOT NULL CHECK(evidence_sha256~'^[a-f0-9]{64}$'),
 candidate_id uuid NOT NULL REFERENCES rockdev.discovery_candidates(id),scan_job_id uuid NOT NULL REFERENCES rockdev.discovery_jobs(id),
 PRIMARY KEY(model_sha256,place_id)
);
CREATE TRIGGER point_core_dependencies_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_point_core_dependencies
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER point_core_dependencies_no_truncate BEFORE TRUNCATE ON rockdev.discovery_point_core_dependencies
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
REVOKE ALL ON rockdev.discovery_core_learning_evidence,rockdev.discovery_point_core_dependencies FROM PUBLIC;
REVOKE ALL ON rockdev.discovery_core_learning_groups FROM PUBLIC;
GRANT SELECT,INSERT ON rockdev.discovery_core_learning_groups TO rockdev_api;
GRANT SELECT ON rockdev.discovery_core_learning_groups TO rockdev_operator;
GRANT SELECT,INSERT,UPDATE ON rockdev.discovery_core_learning_evidence TO rockdev_api;
GRANT SELECT,INSERT ON rockdev.discovery_point_core_dependencies TO rockdev_api;
GRANT SELECT ON rockdev.discovery_core_learning_evidence,rockdev.discovery_point_core_dependencies TO rockdev_operator;

-- A model qualified against the previous authority cannot survive an authority
-- change, even if it has no dependencies in the new owner's cache yet.
CREATE FUNCTION rockdev.core_learning_authority_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF OLD.configured=NEW.configured THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:point-community-learning',0));
 UPDATE rockdev.discovery_point_rank_active SET invalidated=true;
 RETURN NEW;
END $$;
CREATE TRIGGER core_learning_authority_changed AFTER UPDATE ON rockdev.climbing_cache_state
 FOR EACH ROW EXECUTE FUNCTION rockdev.core_learning_authority_changed();
REVOKE ALL ON FUNCTION rockdev.core_learning_authority_changed() FROM PUBLIC;
UPDATE rockdev.discovery_point_rank_active SET invalidated=true
 WHERE EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE configured);

CREATE FUNCTION rockdev.core_learning_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.evidence_sha256=NEW.evidence_sha256 AND OLD.active=NEW.active THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:point-community-learning',0));
 UPDATE rockdev.discovery_point_rank_active active SET invalidated=true
 WHERE EXISTS(SELECT 1 FROM rockdev.discovery_point_core_dependencies dependency
   WHERE dependency.model_sha256=active.model_sha256 AND dependency.place_id=NEW.place_id
     AND (dependency.evidence_sha256<>NEW.evidence_sha256 OR NOT NEW.active));
 RETURN NEW;
END $$;
CREATE TRIGGER core_learning_changed AFTER INSERT OR UPDATE ON rockdev.discovery_core_learning_evidence
 FOR EACH ROW EXECUTE FUNCTION rockdev.core_learning_changed();
CREATE FUNCTION rockdev.core_learning_scan_withdrawn() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:point-community-learning',0));
 UPDATE rockdev.discovery_point_rank_active active SET invalidated=true
 WHERE EXISTS(SELECT 1 FROM rockdev.discovery_point_core_dependencies dependency
   JOIN rockdev.discovery_jobs job ON job.id=dependency.scan_job_id
   WHERE dependency.model_sha256=active.model_sha256 AND job.payload#>>'{configuration,scannerRevision}'=NEW.revision_id);
 RETURN NEW;
END $$;
CREATE TRIGGER core_learning_scan_withdrawn AFTER INSERT ON rockdev.discovery_scanner_withdrawals
 FOR EACH ROW EXECUTE FUNCTION rockdev.core_learning_scan_withdrawn();
REVOKE ALL ON FUNCTION rockdev.core_learning_changed(),rockdev.core_learning_scan_withdrawn() FROM PUBLIC;

CREATE FUNCTION rockdev.core_learning_candidate_arrived() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.engine<>'POINT_CLOUD_V1' THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:point-community-learning',0));
 UPDATE rockdev.discovery_point_rank_active active SET invalidated=true
 WHERE EXISTS(SELECT 1 FROM rockdev.discovery_point_core_dependencies dependency
   JOIN rockdev.discovery_core_learning_evidence evidence ON evidence.place_id=dependency.place_id
   WHERE dependency.model_sha256=active.model_sha256 AND evidence.kind=NEW.kind
     AND NEW.footprint && evidence.location AND ST_Covers(NEW.footprint,evidence.location));
 RETURN NEW;
END $$;
CREATE TRIGGER core_learning_candidate_arrived AFTER INSERT ON rockdev.discovery_candidates
 FOR EACH ROW EXECUTE FUNCTION rockdev.core_learning_candidate_arrived();
CREATE FUNCTION rockdev.core_learning_candidate_covered() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:point-community-learning',0));
 UPDATE rockdev.discovery_point_rank_active active SET invalidated=true
 WHERE EXISTS(SELECT 1 FROM rockdev.discovery_point_core_dependencies dependency
   WHERE dependency.model_sha256=active.model_sha256 AND dependency.candidate_id=NEW.candidate_id);
 RETURN NEW;
END $$;
CREATE TRIGGER core_learning_candidate_covered AFTER INSERT ON rockdev.discovery_candidate_coverage
 FOR EACH ROW EXECUTE FUNCTION rockdev.core_learning_candidate_covered();
REVOKE ALL ON FUNCTION rockdev.core_learning_candidate_arrived(),rockdev.core_learning_candidate_covered() FROM PUBLIC;

CREATE FUNCTION rockdev.core_learning_ready() RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT NOT configured OR ready AND refreshed_at>statement_timestamp()-interval '60 seconds'
 FROM rockdev.climbing_cache_state WHERE singleton
$$;
GRANT SELECT ON rockdev.climbing_cache_state TO rockdev_map_pack_worker;
REVOKE ALL ON FUNCTION rockdev.core_learning_ready() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rockdev.core_learning_ready() TO rockdev_api,rockdev_operator,rockdev_map_pack_worker,rockdev_mergin_worker;
CREATE VIEW rockdev.discovery_core_learning_current WITH(security_invoker=true) AS
 SELECT evidence.* FROM rockdev.discovery_core_learning_evidence evidence
 JOIN rockdev.climbing_cache core ON core.id=evidence.place_id
 CROSS JOIN rockdev.climbing_cache_state state
 WHERE state.configured AND rockdev.core_learning_ready() AND evidence.active AND core.available
   AND NOT EXISTS(SELECT 1 FROM rockdev.boulders old WHERE old.id::text=ANY(core.aliases)
     AND rockdev.product_place_is_quarantined(NULL,old.id));
REVOKE ALL ON rockdev.discovery_core_learning_current FROM PUBLIC;
GRANT SELECT ON rockdev.discovery_core_learning_current TO rockdev_api,rockdev_operator;

-- An unavailable owner cannot leave a formerly eligible model affecting ranks.
ALTER FUNCTION rockdev.discovery_point_rank(jsonb,text,double precision) RENAME TO discovery_point_rank_before_core;
CREATE FUNCTION rockdev.discovery_point_rank(payload jsonb,kind text,baseline double precision) RETURNS double precision
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN rockdev.core_learning_ready() THEN rockdev.discovery_point_rank_before_core($1,$2,$3) ELSE $3 END
$$;
REVOKE ALL ON FUNCTION rockdev.discovery_point_rank(jsonb,text,double precision) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rockdev.discovery_point_rank(jsonb,text,double precision) TO rockdev_api,rockdev_operator,rockdev_map_pack_worker,rockdev_mergin_worker;

-- Re-read existing cache entries with their new derived point support. No
-- source or historical observation is rewritten or attributed to a new actor.
UPDATE rockdev.climbing_cache_state SET through=0,ready=false WHERE configured;
