-- Reviewed objects keep their evidence after later scans find nothing. Readers
-- need the identity binding, not the actor's review notes or response snapshot.
CREATE VIEW rockdev.discovery_reviewed_objects AS
 SELECT object_id,place_id,place_kind FROM rockdev.discovery_place_reviews;
DO $$ DECLARE reader text; BEGIN
 FOREACH reader IN ARRAY ARRAY['rockdev_api','rockdev_map_pack_worker','rockdev_operator'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=reader) THEN
     EXECUTE format('GRANT SELECT ON rockdev.discovery_reviewed_objects TO %I',reader);
   END IF;
 END LOOP;
END $$;

CREATE OR REPLACE VIEW rockdev.discovery_current_evidence WITH (security_invoker=true) AS
WITH active AS (
  SELECT DISTINCT ON(modality) modality,model_sha256 FROM rockdev.discovery_model_activations
  ORDER BY modality,created_at DESC,id DESC
), scans AS (
  SELECT id,queued_at,completed_at,'LIDAR'::text modality,
    payload->'terrain'->'source'->>'sourceId' source_id,
    payload->'terrain'->'source'->>'nativeCrs' native_crs,
    payload->'terrain'->'cell'->'bounds' cell
  FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='COMPLETED' AND payload ? 'terrain'
  UNION ALL
  SELECT id,queued_at,completed_at,'VISUAL'::text modality,
    payload->'imagery'->'source'->>'sourceId',payload->'imagery'->'source'->>'nativeCrs',
    payload->'imagery'->'cell'->'bounds'
  FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='COMPLETED' AND payload ? 'imagery'
), latest_scans AS (
  SELECT DISTINCT ON(modality,source_id,native_crs,cell) id,modality,source_id
  FROM scans WHERE source_id IS NOT NULL AND native_crs IS NOT NULL AND cell IS NOT NULL
  -- Request order prevents a delayed older scan from restoring an old policy.
  ORDER BY modality,source_id,native_crs,cell,queued_at DESC,completed_at DESC,id DESC
), current_candidates AS MATERIALIZED (
  SELECT c.id,c.object_id FROM rockdev.discovery_candidates c JOIN rockdev.discovery_jobs j ON j.id=c.job_id
  JOIN latest_scans scan ON scan.id=c.job_id AND scan.modality=c.modality AND scan.source_id=c.source_id
  LEFT JOIN active a ON a.modality=c.modality
  WHERE c.engine='GEOMETRY'
    OR (c.engine='OWL_VIT' AND a.model_sha256 IS NULL)
    OR (c.engine='TERRAIN_FCN' AND j.payload->'models'->'lidar'->>'sha256'=a.model_sha256)
    OR (c.engine='VISUAL_DETECTOR' AND j.payload->'models'->'visual'->>'sha256'=a.model_sha256)
), human_objects AS (
  SELECT object_id FROM rockdev.discovery_observations
  UNION SELECT object_id FROM rockdev.discovery_reviewed_objects
  UNION SELECT o.id FROM rockdev.discovery_objects o JOIN rockdev.boulders b ON b.id=o.boulder_id WHERE b.tombstoned_at IS NULL
  UNION SELECT link.object_id FROM rockdev.discovery_boulder_links link JOIN rockdev.boulders b ON b.id=link.boulder_id WHERE b.tombstoned_at IS NULL
), retained AS (
  SELECT * FROM current_candidates
  UNION ALL
  -- Human-reviewed objects survive a detector miss or model change. Historical
  -- inference is only a fallback when that object has no current scan evidence;
  -- it neither invents absence nor contributes obsolete scores to a new result.
  SELECT c.id,c.object_id FROM rockdev.discovery_candidates c JOIN rockdev.discovery_jobs j ON j.id=c.job_id
  JOIN human_objects h ON h.object_id=c.object_id
  WHERE j.state='COMPLETED' AND NOT EXISTS(SELECT 1 FROM current_candidates n WHERE n.object_id=c.object_id)
), chosen AS (
  SELECT DISTINCT ON(c.object_id,c.modality,c.engine,c.source_id) c.id
  FROM retained r JOIN rockdev.discovery_candidates c ON c.id=r.id
  ORDER BY c.object_id,c.modality,c.engine,c.source_id,c.created_at DESC,c.id DESC
)
SELECT c.* FROM chosen s JOIN rockdev.discovery_candidates c ON c.id=s.id;


-- A later correction of the linked Boulder invalidates its source-bound learning.
CREATE OR REPLACE FUNCTION rockdev.discovery_record_boulder_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE changed_object uuid;
BEGIN
  IF coalesce(public.ST_Equals(OLD.location,NEW.location),OLD.location IS NULL AND NEW.location IS NULL)
    AND (OLD.tombstoned_at IS NULL)=(NEW.tombstoned_at IS NULL) THEN RETURN NEW; END IF;
  FOR changed_object IN
    SELECT object_id FROM rockdev.discovery_reviewed_objects WHERE place_id=NEW.id AND place_kind='BOULDER'
    UNION SELECT id FROM rockdev.discovery_objects WHERE boulder_id=NEW.id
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
