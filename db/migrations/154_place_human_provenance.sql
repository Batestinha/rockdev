-- Creation attribution is already immutable on physical places. Record later
-- human edits independently from service-driven grouping and maintenance.
ALTER TABLE rockdev.development_place_containers
  ADD COLUMN last_human_editor_id uuid,
  ADD COLUMN last_human_edit_at timestamptz;
ALTER TABLE rockdev.boulders
  ADD COLUMN last_human_editor_id uuid,
  ADD COLUMN last_human_edit_at timestamptz;

CREATE FUNCTION rockdev.track_place_human_provenance()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actor uuid; human_fields_changed boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.last_human_editor_id := NEW.created_by;
    NEW.last_human_edit_at := NEW.created_at;
    RETURN NEW;
  END IF;
  actor := nullif(current_setting('rockdev.human_actor_id', true), '')::uuid;
  IF TG_TABLE_NAME = 'development_place_containers' THEN
    -- Child stage refreshes also update this row while a human transaction is
    -- active. Its counts, derived lifecycle and revisions are not human edits.
    human_fields_changed :=
      (NEW.name,NEW.parent_id,NEW.label_point,NEW.footprint,NEW.footprint_mode,
       NEW.grouping_mode,NEW.tombstoned_at,NEW.tombstoned_by,NEW.tombstone_reason)
      IS DISTINCT FROM
      (OLD.name,OLD.parent_id,OLD.label_point,OLD.footprint,OLD.footprint_mode,
       OLD.grouping_mode,OLD.tombstoned_at,OLD.tombstoned_by,OLD.tombstone_reason)
      OR (NEW.kind = 'SEARCH_AREA' AND NEW.lifecycle IS DISTINCT FROM OLD.lifecycle);
  ELSE
    human_fields_changed :=
      (NEW.name,NEW.notes,NEW.location,NEW.parent_place_id,NEW.membership_mode,
       NEW.standalone_lifecycle,NEW.feature_kind,NEW.archived_at,NEW.archived_by,
       NEW.tombstoned_at,NEW.tombstoned_by)
      IS DISTINCT FROM
      (OLD.name,OLD.notes,OLD.location,OLD.parent_place_id,OLD.membership_mode,
       OLD.standalone_lifecycle,OLD.feature_kind,OLD.archived_at,OLD.archived_by,
       OLD.tombstoned_at,OLD.tombstoned_by);
  END IF;
  IF actor IS NOT NULL AND human_fields_changed THEN
    NEW.last_human_editor_id := actor;
    NEW.last_human_edit_at := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER zz_place_human_provenance
BEFORE INSERT OR UPDATE ON rockdev.development_place_containers
FOR EACH ROW EXECUTE FUNCTION rockdev.track_place_human_provenance();
CREATE TRIGGER zz_boulder_human_provenance
BEFORE INSERT OR UPDATE ON rockdev.boulders
FOR EACH ROW EXECUTE FUNCTION rockdev.track_place_human_provenance();

-- Historical edits have no complete common actor ledger. Leave these columns
-- null on existing rows rather than claiming that their creator edited last.
