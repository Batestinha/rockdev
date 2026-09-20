CREATE FUNCTION rockdev.boundary_import_write_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE i rockdev.discovery_boundary_imports;
BEGIN
  SELECT * INTO i FROM rockdev.discovery_boundary_imports WHERE id=NEW.import_id FOR UPDATE;
  IF i.status='COMPLETE' THEN RAISE EXCEPTION 'Complete boundary imports are sealed'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER discovery_boundary_features_sealed BEFORE INSERT ON rockdev.discovery_boundary_features
  FOR EACH ROW EXECUTE FUNCTION rockdev.boundary_import_write_guard();
CREATE TRIGGER discovery_boundary_pages_sealed BEFORE INSERT ON rockdev.discovery_boundary_pages
  FOR EACH ROW EXECUTE FUNCTION rockdev.boundary_import_write_guard();
CREATE FUNCTION rockdev.boundary_snapshot_complete_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE i rockdev.discovery_boundary_imports; n bigint; pages bigint;
BEGIN
  SELECT * INTO i FROM rockdev.discovery_boundary_imports WHERE id=NEW.id FOR UPDATE;
  SELECT count(*) INTO n FROM rockdev.discovery_boundary_features WHERE import_id=NEW.id;
  SELECT sum(feature_count) INTO pages FROM rockdev.discovery_boundary_pages WHERE import_id=NEW.id;
  IF i.status<>'COMPLETE' OR i.expected_features<>n OR n<>NEW.feature_count OR pages IS DISTINCT FROM n OR i.sha256<>NEW.sha256
    THEN RAISE EXCEPTION 'Boundary snapshot requires verified complete pagination'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER discovery_boundary_snapshot_complete BEFORE INSERT ON rockdev.discovery_boundary_snapshots
  FOR EACH ROW EXECUTE FUNCTION rockdev.boundary_snapshot_complete_guard();
