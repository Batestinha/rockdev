-- Migration 191 introduced reversible topo archives. The provisioning trigger
-- from 013 still treated every archive as terminal. Admit only the revisioned
-- lifecycle transitions while retaining provisioning and immutable identity.
ALTER TABLE rockdev.drawing_documents
  DROP CONSTRAINT rockdev_drawing_provisioning_shape,
  ADD CONSTRAINT rockdev_drawing_provisioning_shape CHECK (
    ((state = 'ARCHIVED' AND archived_at IS NOT NULL AND pre_archive_state IS NOT NULL)
      OR (state <> 'ARCHIVED' AND archived_at IS NULL))
    AND CASE WHEN state = 'ARCHIVED' THEN pre_archive_state ELSE state END IN ('PENDING_PROVISION','ACTIVE','FAILED')
    AND (
      (CASE WHEN state = 'ARCHIVED' THEN pre_archive_state ELSE state END = 'ACTIVE'
        AND drawpile_session_ulid IS NOT NULL AND drawpile_photo_layer_id IS NOT NULL
        AND provisioned_at IS NOT NULL AND failure_detail IS NULL)
      OR
      (CASE WHEN state = 'ARCHIVED' THEN pre_archive_state ELSE state END = 'PENDING_PROVISION'
        AND drawpile_session_ulid IS NULL AND drawpile_photo_layer_id IS NULL
        AND provisioned_at IS NULL AND failure_detail IS NULL)
      OR
      (CASE WHEN state = 'ARCHIVED' THEN pre_archive_state ELSE state END = 'FAILED'
        AND drawpile_session_ulid IS NULL AND drawpile_photo_layer_id IS NULL AND provisioned_at IS NULL
        AND failure_detail IS NOT NULL AND failure_detail = btrim(failure_detail)
        AND length(failure_detail) BETWEEN 1 AND 255)
    )
  );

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
  IF OLD.state IN ('ARCHIVED','FAILED') AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'terminal Drawpile document state is immutable';
  END IF;
  RETURN NEW;
END;
$function$;
