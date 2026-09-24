-- A replacement photo is working media until Catalog publication and local
-- finalization both complete. The source photo and every source line remain
-- immutable historical evidence.
CREATE TABLE rockdev.photo_replacements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_photo_id uuid NOT NULL REFERENCES rockdev.protected_photos(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  mutation_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN
    ('AWAITING_UPLOAD','REDRAWING','PUBLISHING','CATALOG_PUBLISHED','COMPLETED','CANCELLED')),
  source_snapshot jsonb NOT NULL CHECK (jsonb_typeof(source_snapshot)='object'),
  source_snapshot_sha256 text NOT NULL CHECK (source_snapshot_sha256 ~ '^[a-f0-9]{64}$'),
  candidate_photo_id uuid UNIQUE REFERENCES rockdev.protected_photos(id) ON DELETE RESTRICT,
  candidate_drawing_id uuid UNIQUE REFERENCES rockdev.drawing_documents(id) ON DELETE RESTRICT,
  catalog_link_id uuid,
  catalog_request jsonb CHECK (catalog_request IS NULL OR jsonb_typeof(catalog_request)='object'),
  catalog_request_sha256 text CHECK (catalog_request_sha256 IS NULL OR catalog_request_sha256 ~ '^[a-f0-9]{64}$'),
  catalog_receipt jsonb CHECK (catalog_receipt IS NULL OR jsonb_typeof(catalog_receipt)='object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz,
  cancelled_at timestamptz,
  UNIQUE(actor_user_id,mutation_id),
  CHECK (candidate_drawing_id IS NULL OR candidate_photo_id IS NOT NULL),
  CHECK ((catalog_request IS NULL)=(catalog_request_sha256 IS NULL)),
  CHECK ((state='CATALOG_PUBLISHED' OR (state='COMPLETED' AND catalog_link_id IS NOT NULL))
    =(catalog_receipt IS NOT NULL)),
  CHECK ((state='COMPLETED')=(completed_at IS NOT NULL)),
  CHECK ((state='CANCELLED')=(cancelled_at IS NOT NULL))
);
CREATE UNIQUE INDEX rockdev_photo_one_pending_replacement
  ON rockdev.photo_replacements(source_photo_id)
  WHERE state IN ('AWAITING_UPLOAD','REDRAWING','PUBLISHING','CATALOG_PUBLISHED');

ALTER TABLE rockdev.photo_upload_intents
  ADD COLUMN replacement_id uuid REFERENCES rockdev.photo_replacements(id) ON DELETE RESTRICT;
CREATE INDEX rockdev_photo_replacement_upload_intent
  ON rockdev.photo_upload_intents(replacement_id) WHERE replacement_id IS NOT NULL;
ALTER TABLE rockdev.protected_photos
  ADD COLUMN replacement_id uuid UNIQUE REFERENCES rockdev.photo_replacements(id) ON DELETE RESTRICT,
  ADD COLUMN publication_state text NOT NULL DEFAULT 'ACTIVE'
    CHECK (publication_state IN ('ACTIVE','PENDING_REPLACEMENT','CANCELLED_REPLACEMENT'));

CREATE TABLE rockdev.photo_replacement_line_versions (
  replacement_id uuid NOT NULL REFERENCES rockdev.photo_replacements(id) ON DELETE RESTRICT,
  source_line_id uuid NOT NULL REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  candidate_line_id uuid NOT NULL UNIQUE REFERENCES rockdev.topo_lines(id) ON DELETE RESTRICT,
  stable_code text NOT NULL CHECK (stable_code ~ '^R[0-9]{3,}$'),
  source_metadata_revision bigint NOT NULL CHECK (source_metadata_revision>0),
  source_lifecycle_revision bigint NOT NULL CHECK (source_lifecycle_revision>0),
  PRIMARY KEY(replacement_id,source_line_id),
  UNIQUE(replacement_id,stable_code)
);

ALTER TABLE rockdev.managed_catalog_links
  DROP CONSTRAINT managed_catalog_links_state_check,
  ADD CONSTRAINT managed_catalog_links_state_check
    CHECK(state IN ('ACTIVE','REPLACING','PAUSED_CONFLICT','DISCONNECTED'));

CREATE FUNCTION rockdev.guard_publishing_photo_replacement() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE target_photo_id uuid;
BEGIN
  IF TG_TABLE_NAME='topo_lines' THEN
    SELECT document.photo_id INTO target_photo_id FROM rockdev.drawing_documents document
    WHERE document.id=CASE WHEN TG_OP='DELETE' THEN OLD.drawing_document_id ELSE NEW.drawing_document_id END;
  ELSIF TG_TABLE_NAME='drawing_documents' THEN
    target_photo_id:=CASE WHEN TG_OP='DELETE' THEN OLD.photo_id ELSE NEW.photo_id END;
  ELSIF TG_TABLE_NAME='protected_photos' THEN
    target_photo_id:=CASE WHEN TG_OP='DELETE' THEN OLD.id ELSE NEW.id END;
  ELSIF TG_TABLE_NAME='subject_characteristics' THEN
    SELECT document.photo_id INTO target_photo_id
    FROM rockdev.topo_lines line
    JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
    WHERE line.id=CASE WHEN TG_OP='DELETE' THEN OLD.topo_line_id ELSE NEW.topo_line_id END;
  ELSE
    SELECT photo.id INTO target_photo_id FROM rockdev.protected_photos photo
    WHERE photo.submission_id=CASE WHEN TG_OP='DELETE' THEN OLD.id ELSE NEW.id END;
  END IF;
  IF EXISTS(SELECT 1 FROM rockdev.photo_replacements replacement
    WHERE (replacement.source_photo_id=target_photo_id OR replacement.candidate_photo_id=target_photo_id)
      AND replacement.state IN ('PUBLISHING','CATALOG_PUBLISHED')) THEN
    RAISE EXCEPTION 'photo replacement publication has frozen this photo and drawing'
      USING ERRCODE='23514',CONSTRAINT='rockdev_photo_replacement_publishing_guard';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER rockdev_photo_replacement_line_guard
BEFORE INSERT OR UPDATE OR DELETE ON rockdev.topo_lines
FOR EACH ROW EXECUTE FUNCTION rockdev.guard_publishing_photo_replacement();
CREATE TRIGGER rockdev_photo_replacement_drawing_guard
BEFORE UPDATE OR DELETE ON rockdev.drawing_documents
FOR EACH ROW EXECUTE FUNCTION rockdev.guard_publishing_photo_replacement();
CREATE TRIGGER rockdev_photo_replacement_photo_guard
BEFORE UPDATE OR DELETE ON rockdev.protected_photos
FOR EACH ROW EXECUTE FUNCTION rockdev.guard_publishing_photo_replacement();
CREATE TRIGGER rockdev_photo_replacement_submission_guard
BEFORE UPDATE OR DELETE ON rockdev.photo_submissions
FOR EACH ROW EXECUTE FUNCTION rockdev.guard_publishing_photo_replacement();
CREATE TRIGGER rockdev_photo_replacement_characteristic_guard
BEFORE INSERT OR UPDATE OR DELETE ON rockdev.subject_characteristics
FOR EACH ROW EXECUTE FUNCTION rockdev.guard_publishing_photo_replacement();

DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.photo_replacements,rockdev.photo_replacement_line_versions TO rockdev_api;
    GRANT UPDATE(state,candidate_photo_id,candidate_drawing_id,catalog_link_id,catalog_request,
      catalog_request_sha256,catalog_receipt,updated_at,completed_at,cancelled_at)
      ON rockdev.photo_replacements TO rockdev_api;
    GRANT UPDATE(replacement_id,publication_state) ON rockdev.protected_photos TO rockdev_api;
    GRANT UPDATE(replacement_id) ON rockdev.photo_upload_intents TO rockdev_api;
    GRANT UPDATE(drawing_document_id,state) ON rockdev.managed_catalog_links TO rockdev_api;
    GRANT UPDATE(topo_line_id) ON rockdev.managed_catalog_problem_mappings TO rockdev_api;
  END IF;
END $$;
