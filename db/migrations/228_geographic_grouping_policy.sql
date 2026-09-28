-- Every applied geographic grouping policy is retained with its actor and
-- idempotent result. The latest revision is the effective policy.
CREATE TABLE rockdev.geographic_grouping_policy_revisions (
 revision integer PRIMARY KEY CHECK(revision>0),
 sector_metres integer NOT NULL CHECK(sector_metres BETWEEN 1 AND 10000),
 area_metres integer NOT NULL CHECK(area_metres BETWEEN sector_metres AND 100000),
 region_metres integer NOT NULL CHECK(region_metres BETWEEN area_metres AND 500000),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 actor_user_id uuid,
 mutation_id uuid,
 request_sha256 text CHECK(request_sha256 ~ '^[0-9a-f]{64}$'),
 response jsonb,
 UNIQUE(actor_user_id,mutation_id),
 CHECK((revision=1 AND actor_user_id IS NULL AND mutation_id IS NULL AND request_sha256 IS NULL AND response IS NULL)
   OR (actor_user_id IS NOT NULL AND mutation_id IS NOT NULL AND request_sha256 IS NOT NULL AND response IS NOT NULL))
);
INSERT INTO rockdev.geographic_grouping_policy_revisions(revision,sector_metres,area_metres,region_metres)
 VALUES(1,50,500,5000);
CREATE TRIGGER geographic_grouping_policy_immutable BEFORE UPDATE OR DELETE
 ON rockdev.geographic_grouping_policy_revisions FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER geographic_grouping_policy_no_truncate BEFORE TRUNCATE
 ON rockdev.geographic_grouping_policy_revisions FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
   GRANT SELECT,INSERT ON rockdev.geographic_grouping_policy_revisions TO rockdev_api;
 END IF;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_mergin_worker') THEN
   GRANT SELECT ON rockdev.geographic_grouping_policy_revisions TO rockdev_mergin_worker;
 END IF;
END $$;
