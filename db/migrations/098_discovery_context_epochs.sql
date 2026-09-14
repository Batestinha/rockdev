-- Source context changes enqueue reassessment through an immutable epoch.
-- Native inference receipts and accepted human observations are unchanged.
CREATE TABLE rockdev.discovery_context_epochs (
  epoch bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_kind text NOT NULL CHECK(source_kind IN ('BOOTSTRAP','GEOLOGY','GEOGRAPHIC','AREA_EXCLUSION')),
  source_id text,
  detail jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO rockdev.discovery_context_epochs(source_kind,detail)
VALUES('BOOTSTRAP','{"reason":"Initial current-source reassessment"}');

CREATE FUNCTION rockdev.discovery_context_source_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='UPDATE' AND NEW.active IS NOT DISTINCT FROM OLD.active THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' AND NOT NEW.active THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:discovery-context-sources',0));
  INSERT INTO rockdev.discovery_context_epochs(source_kind,source_id,detail)
  VALUES(TG_ARGV[0],NEW.snapshot_id,jsonb_build_object('active',NEW.active,
    'previousActive',CASE WHEN TG_OP='UPDATE' THEN OLD.active ELSE false END,'sourceSha256',NEW.source_sha256));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.discovery_context_source_changed() FROM PUBLIC;
CREATE TRIGGER discovery_context_source_changed AFTER INSERT OR UPDATE OF active ON rockdev.geology_snapshots
  FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_context_source_changed('GEOLOGY');
CREATE TRIGGER discovery_context_source_changed AFTER INSERT OR UPDATE OF active ON rockdev.geographic_search_snapshots
  FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_context_source_changed('GEOGRAPHIC');

CREATE FUNCTION rockdev.discovery_context_area_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:discovery-context-sources',0));
  INSERT INTO rockdev.discovery_context_epochs(source_kind,source_id,detail)
  VALUES('AREA_EXCLUSION',NEW.id::text,jsonb_build_object('active',NEW.active,'supersedesId',NEW.supersedes_id));
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.discovery_context_area_changed() FROM PUBLIC;
CREATE TRIGGER discovery_context_area_changed AFTER INSERT ON rockdev.discovery_area_exclusions
  FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_context_area_changed();

-- Normal importers populate inactive snapshots before activation. A reviewed
-- operator append to an already-active snapshot must also invalidate context.
-- Statement triggers keep large staged imports from emitting an event per row.
CREATE FUNCTION rockdev.discovery_context_features_added() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE source record;
BEGIN
  IF TG_TABLE_NAME='geology_units' THEN
    FOR source IN SELECT DISTINCT s.snapshot_id,s.source_sha256 FROM new_context_features n
      JOIN rockdev.geology_snapshots s USING(snapshot_id) WHERE s.active
    LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:discovery-context-sources',0));
      INSERT INTO rockdev.discovery_context_epochs(source_kind,source_id,detail)
      VALUES('GEOLOGY',source.snapshot_id,jsonb_build_object('reason','ACTIVE_FEATURES_APPENDED','sourceSha256',source.source_sha256));
    END LOOP;
  ELSE
    FOR source IN SELECT DISTINCT s.snapshot_id,s.source_sha256 FROM new_context_features n
      JOIN rockdev.geographic_search_snapshots s USING(snapshot_id) WHERE s.active
    LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:discovery-context-sources',0));
      INSERT INTO rockdev.discovery_context_epochs(source_kind,source_id,detail)
      VALUES('GEOGRAPHIC',source.snapshot_id,jsonb_build_object('reason','ACTIVE_FEATURES_APPENDED','sourceSha256',source.source_sha256));
    END LOOP;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION rockdev.discovery_context_features_added() FROM PUBLIC;
CREATE TRIGGER discovery_context_features_added AFTER INSERT ON rockdev.geology_units
  REFERENCING NEW TABLE AS new_context_features FOR EACH STATEMENT EXECUTE FUNCTION rockdev.discovery_context_features_added();
CREATE TRIGGER discovery_context_features_added AFTER INSERT ON rockdev.discovery_exclusion_features
  REFERENCING NEW TABLE AS new_context_features FOR EACH STATEMENT EXECUTE FUNCTION rockdev.discovery_context_features_added();

CREATE TRIGGER discovery_context_epoch_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_context_epochs
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_context_epoch_no_truncate BEFORE TRUNCATE ON rockdev.discovery_context_epochs
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN GRANT SELECT ON rockdev.discovery_context_epochs TO rockdev_api; END IF;
END $$;
