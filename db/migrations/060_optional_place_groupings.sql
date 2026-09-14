-- Optional groupings. Historical identities, memberships and evidence stay intact.
DO $$ DECLARE item record; found_count integer := 0; BEGIN
  FOR item IN SELECT conname FROM pg_constraint WHERE conrelid='rockdev.development_place_containers'::regclass
    AND contype='c' AND pg_get_constraintdef(oid) LIKE '%kind%REGION%parent_id%depth%'
  LOOP
    EXECUTE format('ALTER TABLE rockdev.development_place_containers DROP CONSTRAINT %I',item.conname);
    found_count := found_count+1;
  END LOOP;
  IF found_count <> 1 THEN RAISE EXCEPTION 'expected one retained hierarchy shape constraint'; END IF;
END $$;
ALTER TABLE rockdev.development_place_containers ADD CONSTRAINT place_optional_parent_shape CHECK (
  (parent_id IS NULL AND depth=0) OR (parent_id IS NOT NULL AND kind<>'REGION' AND depth>0)
);
ALTER TABLE rockdev.boulders DROP CONSTRAINT rockdev_boulder_epoch_shape,
  ADD CONSTRAINT rockdev_boulder_epoch_shape CHECK (
    (place_epoch=1 AND site_id IS NOT NULL AND parent_place_id IS NULL AND creation_origin='LEGACY') OR
    (place_epoch=2 AND site_id IS NULL AND creation_origin<>'LEGACY')
  ),
  ADD COLUMN standalone_lifecycle rockdev.place_lifecycle NOT NULL DEFAULT 'POTENTIAL_UNVISITED';
ALTER TABLE rockdev.boulder_place_actions ALTER COLUMN parent_place_id DROP NOT NULL;
ALTER TABLE rockdev.boulder_place_actions DROP CONSTRAINT boulder_place_actions_action_kind_check,
  ADD CONSTRAINT boulder_place_actions_action_kind_check CHECK (action_kind IN (
    'BOULDER_CREATED','BOULDER_POSITIONED','BOULDER_RELOCATED','BOULDER_REPARENTED','LIFECYCLE_TRANSITION'
  ));

CREATE OR REPLACE FUNCTION rockdev.validate_place_container_hierarchy()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  parent_kind rockdev.place_kind;
  parent_depth smallint;
BEGIN
  IF NEW.parent_id IS NULL THEN
    IF NEW.depth <> 0 THEN
      RAISE EXCEPTION 'root place must have depth zero';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.kind = 'REGION' THEN RAISE EXCEPTION 'Region cannot have a parent'; END IF;
  SELECT kind, depth INTO parent_kind, parent_depth
  FROM rockdev.development_place_containers
  WHERE id = NEW.parent_id AND tombstoned_at IS NULL
  FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'place parent does not exist or is deleted';
  END IF;
  IF NEW.kind = 'AREA' AND parent_kind NOT IN ('REGION', 'AREA') THEN
    RAISE EXCEPTION 'Area parent must be a Region or Area';
  END IF;
  IF NEW.kind = 'SECTOR' AND parent_kind NOT IN ('AREA', 'SECTOR') THEN
    RAISE EXCEPTION 'Sector parent must be an Area or Sector';
  END IF;
  IF NEW.depth <> parent_depth + 1 OR NEW.depth > 31 THEN
    RAISE EXCEPTION 'place depth does not match its parent or exceeds the Boulder-safe limit';
  END IF;
  IF NEW.parent_id = NEW.id OR EXISTS (
    WITH RECURSIVE ancestors(id, parent_id, depth) AS (
      SELECT place.id, place.parent_id, 1
      FROM rockdev.development_place_containers AS place
      WHERE place.id = NEW.parent_id
      UNION ALL
      SELECT place.id, place.parent_id, ancestors.depth + 1
      FROM rockdev.development_place_containers AS place
      JOIN ancestors ON place.id = ancestors.parent_id
      WHERE ancestors.depth <= 32
    )
    SELECT 1 FROM ancestors WHERE id = NEW.id OR depth > 32
  ) THEN
    RAISE EXCEPTION 'place hierarchy cycle or excessive depth';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.validate_v2_boulder_parent()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  parent_kind rockdev.place_kind;
  parent_depth smallint;
BEGIN
  IF NEW.place_epoch <> 2 OR NEW.parent_place_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT kind, depth INTO parent_kind, parent_depth
  FROM rockdev.development_place_containers
  WHERE id = NEW.parent_place_id AND tombstoned_at IS NULL
  FOR KEY SHARE;
  IF NOT FOUND OR parent_kind <> 'SECTOR' THEN
    RAISE EXCEPTION 'v2 Boulder parent must be an active Sector';
  END IF;
  IF parent_depth + 1 > 32 THEN
    RAISE EXCEPTION 'v2 Boulder depth exceeds 32';
  END IF;
  RETURN NEW;
END;
$$;

-- Existing media admission still checks the place and every present ancestor.
CREATE OR REPLACE FUNCTION rockdev.lock_current_media_boulder(target_boulder_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  boulder rockdev.boulders%ROWTYPE;
  ancestor rockdev.development_place_containers%ROWTYPE;
  next_parent_id uuid;
  seen uuid[] := ARRAY[]::uuid[];
BEGIN
  SELECT * INTO boulder FROM rockdev.boulders
  WHERE id = target_boulder_id FOR UPDATE;
  IF NOT FOUND OR boulder.place_epoch <> 2
     OR boulder.archived_at IS NOT NULL OR boulder.tombstoned_at IS NOT NULL
     OR (boulder.parent_place_id IS NULL AND boulder.standalone_lifecycle IN ('BUSTED','ARCHIVED')) THEN
    RETURN false;
  END IF;
  next_parent_id := boulder.parent_place_id;
  WHILE next_parent_id IS NOT NULL LOOP
    IF cardinality(seen) >= 32 OR next_parent_id = ANY(seen) THEN RETURN false; END IF;
    SELECT * INTO ancestor FROM rockdev.development_place_containers
    WHERE id = next_parent_id FOR SHARE;
    IF NOT FOUND OR ancestor.lifecycle IN ('BUSTED','ARCHIVED')
       OR ancestor.tombstoned_at IS NOT NULL THEN RETURN false; END IF;
    seen := array_append(seen,next_parent_id);
    next_parent_id := ancestor.parent_id;
  END LOOP;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION rockdev.lock_current_media_boulder(uuid) FROM PUBLIC;


CREATE OR REPLACE FUNCTION rockdev.reject_boulder_work_on_busted_site()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.place_epoch <> 2
     OR (NEW.parent_place_id IS NOT NULL AND rockdev.v2_place_has_blocked_ancestor(NEW.parent_place_id)) THEN
    RAISE EXCEPTION 'retired or unavailable place cannot accept Boulder work' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
