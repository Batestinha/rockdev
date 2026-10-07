-- Product quarantine is an append-only visibility boundary. It preserves the
-- place rows and every linked audit/media artifact for retention and review.
CREATE TABLE rockdev.product_place_quarantine (
  id uuid PRIMARY KEY,
  container_place_id uuid REFERENCES rockdev.development_place_containers(id),
  boulder_id uuid REFERENCES rockdev.boulders(id),
  reason text NOT NULL CHECK(length(reason) BETWEEN 10 AND 2000),
  provenance jsonb NOT NULL,
  quarantined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  quarantined_by uuid NOT NULL,
  CHECK(num_nonnulls(container_place_id,boulder_id)=1)
);
CREATE UNIQUE INDEX product_place_quarantine_container_unique
  ON rockdev.product_place_quarantine(container_place_id) WHERE container_place_id IS NOT NULL;
CREATE UNIQUE INDEX product_place_quarantine_boulder_unique
  ON rockdev.product_place_quarantine(boulder_id) WHERE boulder_id IS NOT NULL;

CREATE TABLE rockdev.product_place_quarantine_batches (
  plan_sha256 text PRIMARY KEY CHECK(plan_sha256~'^[a-f0-9]{64}$'),
  plan jsonb NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  applied_by uuid NOT NULL
);

CREATE FUNCTION rockdev.reject_product_place_quarantine_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'product place quarantine records are append-only' USING ERRCODE='55000';
END $$;
CREATE TRIGGER product_place_quarantine_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON rockdev.product_place_quarantine
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_product_place_quarantine_mutation();
CREATE TRIGGER product_place_quarantine_batches_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON rockdev.product_place_quarantine_batches
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_product_place_quarantine_mutation();

CREATE FUNCTION rockdev.product_place_is_quarantined(p_container_place_id uuid,p_boulder_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH RECURSIVE ancestors(id,parent_id) AS (
    SELECT place.id,place.parent_id
    FROM rockdev.development_place_containers place
    WHERE place.id=coalesce(p_container_place_id,
      (SELECT boulder.parent_place_id FROM rockdev.boulders boulder WHERE boulder.id=p_boulder_id))
    UNION ALL
    SELECT parent.id,parent.parent_id
    FROM rockdev.development_place_containers parent JOIN ancestors child ON child.parent_id=parent.id
  )
  SELECT EXISTS(
    SELECT 1 FROM rockdev.product_place_quarantine quarantine
    WHERE quarantine.boulder_id=p_boulder_id
       OR quarantine.container_place_id IN (SELECT id FROM ancestors)
  )
$$;

CREATE FUNCTION rockdev.discovery_object_is_product_quarantined(p_object_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT EXISTS(
    SELECT 1 FROM rockdev.discovery_objects object
    WHERE object.id=p_object_id
      AND rockdev.product_place_is_quarantined(NULL,object.boulder_id)
    UNION ALL
    SELECT 1 FROM rockdev.discovery_boulder_links link
    WHERE link.object_id=p_object_id
      AND rockdev.product_place_is_quarantined(NULL,link.boulder_id)
    UNION ALL
    SELECT 1 FROM rockdev.discovery_place_reviews review
    WHERE review.object_id=p_object_id
      AND rockdev.product_place_is_quarantined(review.place_id,review.place_id)
    UNION ALL
    SELECT 1 FROM rockdev.discovery_observations observation
    WHERE observation.object_id=p_object_id
      AND observation.observation ? 'placeId'
      AND (observation.observation->>'placeId')~*'^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      AND rockdev.product_place_is_quarantined(
        (observation.observation->>'placeId')::uuid,(observation.observation->>'placeId')::uuid)
  )
$$;

-- Product-quarantined fixture decisions are retained as observations, but do
-- not generate new learning delivery work.
CREATE OR REPLACE FUNCTION rockdev.discovery_queue_use_feedback() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.observation->>'kind' IN ('BOULDER','LOW_CLIFF')
     AND NOT rockdev.discovery_object_is_product_quarantined(NEW.object_id) THEN
    INSERT INTO rockdev.discovery_use_feedback(object_id,observation_id) VALUES(NEW.object_id,NEW.id)
    ON CONFLICT(object_id) DO UPDATE SET observation_id=excluded.observation_id,state='QUEUED',updated_at=clock_timestamp(),detail='';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON rockdev.product_place_quarantine,rockdev.product_place_quarantine_batches FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.reject_product_place_quarantine_mutation(),
  rockdev.product_place_is_quarantined(uuid,uuid),rockdev.discovery_object_is_product_quarantined(uuid) FROM PUBLIC;
DO $$ DECLARE reader text; BEGIN
  FOREACH reader IN ARRAY ARRAY['rockdev_api','rockdev_map_pack_worker','rockdev_operator','rockdev_mergin_worker'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=reader) THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.product_place_is_quarantined(uuid,uuid),rockdev.discovery_object_is_product_quarantined(uuid) TO %I',reader);
    END IF;
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN
    GRANT SELECT,INSERT ON rockdev.product_place_quarantine,rockdev.product_place_quarantine_batches TO rockdev_operator;
  END IF;
END $$;
