-- Shared presentation only: never changes grouping, places, or provider state.
CREATE TABLE rockdev.map_appearance_revisions (
 revision integer PRIMARY KEY CHECK(revision>0),
 region_color text NOT NULL CHECK(region_color ~ '^#[0-9A-F]{6}$'),
 area_color text NOT NULL CHECK(area_color ~ '^#[0-9A-F]{6}$'),
 sector_color text NOT NULL CHECK(sector_color ~ '^#[0-9A-F]{6}$'),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 actor_user_id uuid,
 mutation_id uuid,
 request_sha256 text CHECK(request_sha256 ~ '^[0-9a-f]{64}$'),
 UNIQUE(actor_user_id,mutation_id),
 CHECK((revision=1 AND actor_user_id IS NULL AND mutation_id IS NULL AND request_sha256 IS NULL)
   OR (revision>1 AND actor_user_id IS NOT NULL AND mutation_id IS NOT NULL AND request_sha256 IS NOT NULL))
);
INSERT INTO rockdev.map_appearance_revisions(revision,region_color,area_color,sector_color)
 VALUES(1,'#A855F7','#22D3EE','#F4511E');
CREATE TRIGGER map_appearance_immutable BEFORE UPDATE OR DELETE
 ON rockdev.map_appearance_revisions FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER map_appearance_no_truncate BEFORE TRUNCATE
 ON rockdev.map_appearance_revisions FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
   GRANT SELECT,INSERT ON rockdev.map_appearance_revisions TO rockdev_api;
 END IF;
END $$;
