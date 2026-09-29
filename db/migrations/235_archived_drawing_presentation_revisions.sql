-- Archived drawings keep their lifecycle and contents immutable. A verified
-- presentation revision may still advance their preview pointer.
CREATE OR REPLACE FUNCTION rockdev.prevent_drawing_provisioning_regression()
RETURNS trigger LANGUAGE plpgsql AS $function$
DECLARE
  lifecycle_fields constant text[] := ARRAY['state','archived_at','archived_by','archive_reason',
    'pre_archive_state','lifecycle_revision','restored_at'];
BEGIN
  IF NEW.state = 'ARCHIVED' AND OLD.state IN ('PENDING_PROVISION','ACTIVE','FAILED') THEN
    IF NEW.pre_archive_state IS DISTINCT FROM OLD.state
      OR NEW.lifecycle_revision <> OLD.lifecycle_revision + 1
      OR NEW.archived_at IS NULL OR NEW.archived_by IS NULL
      OR NEW.archive_reason IS NULL OR length(btrim(NEW.archive_reason)) NOT BETWEEN 1 AND 2000
      OR NEW.restored_at IS DISTINCT FROM OLD.restored_at
      OR (to_jsonb(NEW) - lifecycle_fields) IS DISTINCT FROM (to_jsonb(OLD) - lifecycle_fields) THEN
      RAISE EXCEPTION 'invalid revisioned topo archive';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.state = 'ARCHIVED' AND NEW.state = OLD.pre_archive_state THEN
    IF NEW.lifecycle_revision <> OLD.lifecycle_revision + 1
      OR NEW.archived_at IS NOT NULL OR NEW.archived_by IS NOT NULL OR NEW.archive_reason IS NOT NULL
      OR NEW.pre_archive_state IS NOT NULL OR NEW.restored_at IS NULL
      OR NEW.restored_at < OLD.archived_at
      OR (to_jsonb(NEW) - lifecycle_fields) IS DISTINCT FROM (to_jsonb(OLD) - lifecycle_fields) THEN
      RAISE EXCEPTION 'invalid revisioned topo restore';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.state = 'PENDING_PROVISION' AND NEW.state NOT IN ('PENDING_PROVISION','ACTIVE','FAILED') THEN
    RAISE EXCEPTION 'invalid pending Drawpile provisioning transition';
  END IF;
  IF OLD.state = 'ACTIVE' AND NEW.state <> 'ACTIVE' THEN
    RAISE EXCEPTION 'active Drawpile documents cannot regress';
  END IF;
  IF OLD.state = 'ARCHIVED' AND NEW.state = 'ARCHIVED'
     AND NEW.latest_verified_revision_id IS DISTINCT FROM OLD.latest_verified_revision_id
     AND NEW.latest_verified_revision_id IS NOT NULL
     AND (to_jsonb(NEW) - 'latest_verified_revision_id')
       = (to_jsonb(OLD) - 'latest_verified_revision_id')
     AND EXISTS (
       SELECT 1 FROM rockdev.drawing_revisions revision
       WHERE revision.id=NEW.latest_verified_revision_id
         AND revision.drawing_document_id=OLD.id AND revision.verified
         AND revision.revision_number > coalesce((
           SELECT previous.revision_number FROM rockdev.drawing_revisions previous
           WHERE previous.id=OLD.latest_verified_revision_id
         ),0)
     ) THEN
    RETURN NEW;
  END IF;
  IF OLD.state IN ('ARCHIVED','FAILED') AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'terminal Drawpile document state is immutable';
  END IF;
  RETURN NEW;
END;
$function$;
