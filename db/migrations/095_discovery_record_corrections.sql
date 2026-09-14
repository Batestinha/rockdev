-- A corrected physical location invalidates its source-bound labels without inventing
-- a human absence observation. This covers direct and reconciled Mergin mutations.
CREATE TABLE rockdev.discovery_boulder_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  object_id uuid NOT NULL REFERENCES rockdev.discovery_objects(id),
  boulder_id uuid NOT NULL REFERENCES rockdev.boulders(id),
  location public.geometry(Point,4326), tombstoned boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX discovery_boulder_change_object ON rockdev.discovery_boulder_changes(object_id,created_at DESC);
CREATE TABLE rockdev.discovery_snapshot_objects (
  snapshot_id uuid NOT NULL REFERENCES rockdev.discovery_training_snapshots(id),
  object_id uuid NOT NULL REFERENCES rockdev.discovery_objects(id),
  PRIMARY KEY(snapshot_id,object_id)
);
CREATE INDEX discovery_snapshot_object ON rockdev.discovery_snapshot_objects(object_id,snapshot_id);
INSERT INTO rockdev.discovery_snapshot_objects(snapshot_id,object_id)
SELECT DISTINCT s.id,(a->>'objectId')::uuid FROM rockdev.discovery_training_snapshots s
CROSS JOIN LATERAL jsonb_array_elements(s.snapshot->'scenes') scene
CROSS JOIN LATERAL jsonb_array_elements(scene->'annotations') a;
CREATE FUNCTION rockdev.discovery_index_snapshot_objects() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  INSERT INTO rockdev.discovery_snapshot_objects(snapshot_id,object_id)
  SELECT DISTINCT NEW.id,(a->>'objectId')::uuid
  FROM jsonb_array_elements(NEW.snapshot->'scenes') scene
  CROSS JOIN LATERAL jsonb_array_elements(scene->'annotations') a;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.discovery_index_snapshot_objects() FROM PUBLIC;
CREATE TRIGGER discovery_index_snapshot_objects AFTER INSERT ON rockdev.discovery_training_snapshots
FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_index_snapshot_objects();

CREATE FUNCTION rockdev.discovery_record_boulder_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE changed_object uuid;
BEGIN
  IF coalesce(public.ST_Equals(OLD.location,NEW.location),OLD.location IS NULL AND NEW.location IS NULL)
    AND (OLD.tombstoned_at IS NULL)=(NEW.tombstoned_at IS NULL) THEN RETURN NEW; END IF;
  FOR changed_object IN
    SELECT id FROM rockdev.discovery_objects WHERE boulder_id=NEW.id
    UNION SELECT object_id FROM rockdev.discovery_boulder_links WHERE boulder_id=NEW.id
  LOOP
    INSERT INTO rockdev.discovery_boulder_changes(object_id,boulder_id,location,tombstoned)
    VALUES(changed_object,NEW.id,NEW.location,NEW.tombstoned_at IS NOT NULL);
    INSERT INTO rockdev.discovery_model_activations(id,modality,reason)
    SELECT gen_random_uuid(),a.modality,'RECORDED_BOULDER_LOCATION_OR_EXISTENCE_CORRECTED'
    FROM (SELECT DISTINCT ON(modality) * FROM rockdev.discovery_model_activations
      ORDER BY modality,created_at DESC,id DESC) a
    JOIN rockdev.discovery_models m ON m.model_sha256=a.model_sha256
    JOIN rockdev.discovery_snapshot_objects item ON item.snapshot_id=m.snapshot_id AND item.object_id=changed_object;
    UPDATE rockdev.discovery_jobs SET state='CANCELLED',lease_id=NULL,lease_until=NULL,failure_code='recorded_boulder_corrected'
    WHERE kind IN ('TRAIN','EVALUATE') AND state IN ('QUEUED','RUNNING')
      AND (payload->'snapshot'->>'snapshotId')::uuid IN
        (SELECT snapshot_id FROM rockdev.discovery_snapshot_objects WHERE object_id=changed_object);
  END LOOP;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.discovery_record_boulder_change() FROM PUBLIC;
CREATE TRIGGER discovery_record_boulder_change AFTER UPDATE OF location,tombstoned_at ON rockdev.boulders
FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_record_boulder_change();

CREATE OR REPLACE VIEW rockdev.discovery_effective_observations WITH (security_invoker=true) AS
SELECT DISTINCT ON(o.object_id) o.* FROM rockdev.discovery_observations o
WHERE NOT EXISTS(SELECT 1 FROM rockdev.discovery_boulder_changes c
  WHERE c.object_id=o.object_id AND c.created_at>=o.created_at)
ORDER BY o.object_id,o.revision DESC;

CREATE OR REPLACE VIEW rockdev.discovery_current_evidence WITH (security_invoker=true) AS
WITH active AS (
  SELECT DISTINCT ON(modality) modality,model_sha256 FROM rockdev.discovery_model_activations
  ORDER BY modality,created_at DESC,id DESC
)
SELECT DISTINCT ON(c.object_id,c.modality,c.engine,c.source_id) c.*
FROM rockdev.discovery_candidates c JOIN rockdev.discovery_jobs j ON j.id=c.job_id
LEFT JOIN active a ON a.modality=c.modality
WHERE (c.engine='GEOMETRY'
  OR (c.engine='OWL_VIT' AND a.model_sha256 IS NULL)
  OR (c.engine='TERRAIN_FCN' AND j.payload->'models'->'lidar'->>'sha256'=a.model_sha256)
  OR (c.engine='VISUAL_DETECTOR' AND j.payload->'models'->'visual'->>'sha256'=a.model_sha256))
AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_boulder_changes changed
  WHERE changed.object_id=c.object_id AND changed.created_at>=c.created_at)
ORDER BY c.object_id,c.modality,c.engine,c.source_id,c.created_at DESC,c.id DESC;

DO $$ DECLARE object_name text; BEGIN
  FOREACH object_name IN ARRAY ARRAY['discovery_boulder_changes','discovery_snapshot_objects'] LOOP
    EXECUTE format('CREATE TRIGGER discovery_immutable BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',object_name);
    EXECUTE format('CREATE TRIGGER discovery_no_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',object_name);
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
      EXECUTE format('GRANT SELECT ON rockdev.%I TO rockdev_api',object_name);
    END IF;
  END LOOP;
END $$;
