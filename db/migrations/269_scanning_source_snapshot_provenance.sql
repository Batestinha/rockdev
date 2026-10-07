-- Freeze the adapter configuration which produced each attempt. Updating a
-- package never reinterprets an already requested or completed snapshot.
ALTER TABLE rockdev.scanning_source_snapshots ADD COLUMN source_revision bigint,
  ADD COLUMN adapter jsonb,ADD COLUMN acquisition jsonb,ADD COLUMN normalized_sha256 text,
  ADD COLUMN claim_token uuid,ADD COLUMN claim_until timestamptz,
  ADD COLUMN claim_attempts integer NOT NULL DEFAULT 0 CHECK(claim_attempts>=0),
  ADD CONSTRAINT scanning_source_claim_pair CHECK((claim_token IS NULL)=(claim_until IS NULL)),
  ADD CONSTRAINT scanning_source_normalized_digest CHECK(normalized_sha256 IS NULL OR normalized_sha256~'^[a-f0-9]{64}$');
UPDATE rockdev.scanning_source_snapshots s SET source_revision=p.revision,
  adapter=jsonb_build_object('key',p.adapter_key,'kind',p.adapter_kind,'config',p.adapter_config)
  FROM rockdev.scanning_source_packages p WHERE p.id=s.source_id AND s.state='PENDING';
-- Terminal snapshots already carry immutable provenance in their receipts.
-- Their newly added fields remain null, rather than rewriting that evidence.
CREATE FUNCTION rockdev.scanning_source_snapshot_configuration() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT p.revision,jsonb_build_object('key',p.adapter_key,'kind',p.adapter_kind,'config',p.adapter_config)
      INTO NEW.source_revision,NEW.adapter FROM rockdev.scanning_source_packages p WHERE p.id=NEW.source_id FOR SHARE;
  ELSIF (NEW.source_id,NEW.source_revision,NEW.adapter,NEW.created_at,NEW.reason,NEW.requested_by)
    IS DISTINCT FROM (OLD.source_id,OLD.source_revision,OLD.adapter,OLD.created_at,OLD.reason,OLD.requested_by) THEN
    RAISE EXCEPTION 'source refresh provenance is immutable' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scanning_source_snapshot_configuration BEFORE INSERT OR UPDATE ON rockdev.scanning_source_snapshots
  FOR EACH ROW EXECUTE FUNCTION rockdev.scanning_source_snapshot_configuration();
CREATE FUNCTION rockdev.scanning_source_feature_pending() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE status text;
BEGIN
  SELECT state INTO status FROM rockdev.scanning_source_snapshots WHERE id=NEW.snapshot_id FOR UPDATE;
  IF status IS DISTINCT FROM 'PENDING' THEN
    RAISE EXCEPTION 'features can only be inserted into a pending source snapshot' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER scanning_source_feature_pending BEFORE INSERT ON rockdev.scanning_source_features
  FOR EACH ROW EXECUTE FUNCTION rockdev.scanning_source_feature_pending();
CREATE TRIGGER scanning_source_snapshots_no_truncate BEFORE TRUNCATE ON rockdev.scanning_source_snapshots
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();

-- Existing operator-selected boundary datasets become ordinary configured file
-- packages. No dataset identifier participates in application policy. Keep the
-- exact feature geometries/properties and bind the original manifest digest.
INSERT INTO rockdev.scanning_source_packages(id,key,label,adapter_key,adapter_kind,adapter_config,created_by)
SELECT md5('legacy-boundary-package:'||s.dataset)::uuid,'legacy.'||s.dataset,min(s.name),
  'geojson-file','STRUCTURED_FILE',jsonb_build_object('legacyDataset',s.dataset),
  '00000000-0000-5000-8000-000000000268'::uuid
FROM rockdev.discovery_boundary_snapshots s JOIN rockdev.discovery_boundary_imports i ON i.id=s.id AND i.status='COMPLETE'
GROUP BY s.dataset;
INSERT INTO rockdev.scanning_source_snapshots(id,source_id,state,reason,acquired_at,source_version,requested_by)
SELECT s.id,md5('legacy-boundary-package:'||s.dataset)::uuid,'PENDING','ON_DEMAND',s.created_at,
  'migrated:'||s.id::text,'00000000-0000-5000-8000-000000000268'::uuid
FROM rockdev.discovery_boundary_snapshots s
WHERE s.id IN (SELECT DISTINCT ON (b.dataset) b.id FROM rockdev.discovery_boundary_snapshots b
  JOIN rockdev.discovery_boundary_imports i ON i.id=b.id AND i.status='COMPLETE'
  ORDER BY b.dataset,b.created_at DESC,b.id);
INSERT INTO rockdev.scanning_source_features(snapshot_id,feature_key,name,properties,geometry)
SELECT f.import_id,f.feature_id,coalesce(nullif(f.properties->>'name',''),nullif(f.properties->>'nome',''),
  nullif(f.properties->>'designacao',''),f.feature_id),f.properties,f.geometry
FROM rockdev.discovery_boundary_features f JOIN rockdev.scanning_source_snapshots s ON s.id=f.import_id;
UPDATE rockdev.scanning_source_snapshots s SET state='COMPLETE',completed_at=clock_timestamp(),sha256=b.sha256,
  feature_count=(SELECT count(*) FROM rockdev.scanning_source_features f WHERE f.snapshot_id=s.id)
FROM rockdev.discovery_boundary_snapshots b WHERE b.id=s.id AND s.state='PENDING';
UPDATE rockdev.scanning_source_packages p SET active_snapshot_id=s.id,last_complete_at=s.completed_at,
  next_refresh_at=s.completed_at+make_interval(days=>p.refresh_days)
FROM rockdev.scanning_source_snapshots s WHERE s.source_id=p.id AND p.key LIKE 'legacy.%' AND s.state='COMPLETE';

REVOKE ALL ON FUNCTION rockdev.scanning_source_snapshot_configuration(),rockdev.scanning_source_feature_pending() FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
  GRANT EXECUTE ON FUNCTION rockdev.scanning_source_snapshot_configuration(),rockdev.scanning_source_feature_pending() TO rockdev_api;
END IF;END $$;
