-- Display-only downsampling of retained RGB PMTiles. This does not re-enable
-- PUBLISH_MAP_LAYERS, VISUAL scanning, or any analytical terrain publication.
ALTER TABLE rockdev.discovery_jobs DROP CONSTRAINT discovery_jobs_kind_check;
ALTER TABLE rockdev.discovery_jobs ADD CONSTRAINT discovery_jobs_kind_check
 CHECK(kind IN ('SCAN','TRAIN','EVALUATE','REGISTER_SOURCE','PUBLISH_MAP_LAYERS','REFRESH_PRIORITIES','PUBLISH_IMAGERY_OVERVIEW'));
CREATE FUNCTION rockdev.imagery_overview_parent_valid(payload jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM rockdev.discovery_map_publications p
   CROSS JOIN LATERAL jsonb_array_elements(p.receipt->'products') product
   WHERE p.revision::text=payload->>'publicationRevision' AND p.modality='VISUAL'
     AND p.receipt->>'status'='COMPLETED' AND product->>'kind'='IMAGERY'
     AND (product->>'minimumZoom')::int BETWEEN 1 AND 19
     AND payload=jsonb_build_object('derivation','PUBLISHED_RGB_OVERVIEW_V1',
       'publicationRevision',p.revision::text,'sourceSha256',p.source_sha256,'input',product->'display',
       'minimumSourceZoom',product->'minimumZoom','maximumSourceZoom',product->'maximumZoom'))
$$;
CREATE FUNCTION rockdev.imagery_overview_job_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.kind='PUBLISH_IMAGERY_OVERVIEW' AND NOT rockdev.imagery_overview_parent_valid(NEW.payload) THEN
   RAISE EXCEPTION 'imagery overview requires an immutable completed RGB display publication' USING ERRCODE='23514';
 END IF;RETURN NEW;
END $$;
CREATE TRIGGER imagery_overview_job_guard BEFORE INSERT OR UPDATE ON rockdev.discovery_jobs
 FOR EACH ROW EXECUTE FUNCTION rockdev.imagery_overview_job_guard();
CREATE UNIQUE INDEX imagery_overview_parent_job ON rockdev.discovery_jobs((payload->>'publicationRevision'))
 WHERE kind='PUBLISH_IMAGERY_OVERVIEW';
ALTER FUNCTION rockdev.scanning_job_allowed(rockdev.discovery_jobs) RENAME TO scanning_job_allowed_v274;
CREATE FUNCTION rockdev.scanning_job_allowed(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 -- Old API images also call this function. Never admit a new work kind into
 -- their decoder on application rollback. The new API opts into the separate
 -- parent-valid path only for a worker advertising its overview capability.
 SELECT CASE WHEN j.kind='PUBLISH_IMAGERY_OVERVIEW' THEN false ELSE rockdev.scanning_job_allowed_v274(j) END
$$;
CREATE OR REPLACE FUNCTION rockdev.scanning_claim_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.state='RUNNING' AND (TG_OP='INSERT' OR OLD.lease_id IS DISTINCT FROM NEW.lease_id) THEN
   PERFORM 1 FROM rockdev.scanning_control FOR UPDATE;
   -- The queue predicate remains false for historical APIs. The row-level
   -- guard separately validates the narrow display-only work admitted by the
   -- new capability-aware API, without reopening retired scanning work.
   IF NEW.kind='PUBLISH_IMAGERY_OVERVIEW' THEN
     IF NOT rockdev.imagery_overview_parent_valid(NEW.payload) THEN RETURN NULL;END IF;
   ELSIF NOT rockdev.scanning_job_allowed(NEW) THEN RETURN NULL;END IF;
 END IF;RETURN NEW;
END $$;
CREATE TABLE rockdev.imagery_overview_publications(
 revision bigint PRIMARY KEY DEFAULT nextval('rockdev.discovery_map_publications_revision_seq'),
 parent_revision bigint NOT NULL UNIQUE REFERENCES rockdev.discovery_map_publications(revision),
 job_id uuid NOT NULL UNIQUE REFERENCES rockdev.discovery_jobs(id),
 receipt jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION rockdev.imagery_overview_publication_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE job rockdev.discovery_jobs;
BEGIN
 SELECT * INTO job FROM rockdev.discovery_jobs WHERE id=NEW.job_id;
 IF job.kind IS DISTINCT FROM 'PUBLISH_IMAGERY_OVERVIEW' OR job.state IS DISTINCT FROM 'RUNNING'
   OR NEW.receipt->'input' IS DISTINCT FROM job.payload
   OR NEW.receipt->>'contract' IS DISTINCT FROM 'topomare.rockdev.imagery-overview.v1'
   OR NEW.receipt->>'status' IS DISTINCT FROM 'COMPLETED'
   OR NEW.parent_revision::text IS DISTINCT FROM job.payload->>'publicationRevision'
   OR NOT rockdev.imagery_overview_parent_valid(job.payload)
   OR NOT EXISTS(SELECT 1 FROM rockdev.discovery_receipts r WHERE r.job_id=job.id AND r.receipt=NEW.receipt AND r.completed)
 THEN RAISE EXCEPTION 'imagery overview publication is not bound to its issued display-only work' USING ERRCODE='23514';END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER imagery_overview_publication_guard BEFORE INSERT ON rockdev.imagery_overview_publications
 FOR EACH ROW EXECUTE FUNCTION rockdev.imagery_overview_publication_guard();
CREATE TRIGGER imagery_overview_publications_immutable BEFORE UPDATE OR DELETE ON rockdev.imagery_overview_publications
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER imagery_overview_publications_no_truncate BEFORE TRUNCATE ON rockdev.imagery_overview_publications
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE FUNCTION rockdev.guard_map_pack_imagery_overviews() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE publication jsonb;frozen jsonb;
BEGIN
 FOR publication IN SELECT value FROM jsonb_array_elements(coalesce(NEW.plan->'imagery'->'publications','[]')) LOOP
   frozen:=publication->'overview';
   IF frozen IS NOT NULL AND NOT EXISTS(SELECT 1 FROM rockdev.imagery_overview_publications o
     WHERE o.revision::text=frozen->>'revision' AND o.parent_revision::text=publication->>'revision'
       AND o.revision<=(NEW.plan->'imagery'->>'localPublicationRevision')::bigint
       AND o.receipt=frozen->'receipt') THEN
     RAISE EXCEPTION 'offline imagery overview is not bound to its frozen publication revision' USING ERRCODE='23514';
   END IF;
 END LOOP;RETURN NEW;
END $$;
CREATE TRIGGER national_map_pack_imagery_overview_binding BEFORE INSERT ON rockdev.national_map_pack_requests
 FOR EACH ROW EXECUTE FUNCTION rockdev.guard_map_pack_imagery_overviews();
REVOKE ALL ON rockdev.imagery_overview_publications FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.imagery_overview_parent_valid(jsonb),rockdev.imagery_overview_job_guard(),
 rockdev.imagery_overview_publication_guard(),rockdev.guard_map_pack_imagery_overviews(),rockdev.scanning_job_allowed(rockdev.discovery_jobs) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 GRANT SELECT,INSERT ON rockdev.imagery_overview_publications TO rockdev_api;
 GRANT EXECUTE ON FUNCTION rockdev.imagery_overview_parent_valid(jsonb),rockdev.scanning_job_allowed(rockdev.discovery_jobs) TO rockdev_api;
END IF;END $$;
