-- Reacquirable byte bookkeeping may change; its original source identity may not.
CREATE FUNCTION rockdev.national_raw_identity_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP<>'UPDATE' OR (NEW.sha256,NEW.byte_size,NEW.acquisition_job_id)
      IS DISTINCT FROM (OLD.sha256,OLD.byte_size,OLD.acquisition_job_id) THEN
    RAISE EXCEPTION 'native byte source identity is immutable';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.national_raw_identity_guard() FROM PUBLIC;
CREATE TRIGGER national_raw_identity BEFORE UPDATE OR DELETE ON rockdev.national_raw_cache
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_raw_identity_guard();
CREATE TRIGGER national_no_truncate BEFORE TRUNCATE ON rockdev.national_raw_cache
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();

CREATE FUNCTION rockdev.national_source_receipt_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM rockdev.national_source_releases s
      JOIN rockdev.national_acquisition_cells cell ON cell.id=NEW.cell_id
      JOIN rockdev.dgt_acquisition_receipts r ON r.job_id=NEW.acquisition_job_id
      WHERE s.manifest_sha256=NEW.source_manifest_sha256 AND cell.acquisition_job_id=r.job_id
        AND r.receipt_sha256=NEW.receipt_sha256) THEN
    RAISE EXCEPTION 'national source must retain its exact acquisition receipt';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.national_source_receipt_guard() FROM PUBLIC;
CREATE TRIGGER national_source_receipt BEFORE INSERT ON rockdev.national_source_acquisitions
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_source_receipt_guard();

CREATE FUNCTION rockdev.national_field_template_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_TABLE_NAME='field_template_publication_intents' THEN
    IF NEW.manifest_sha256 !~ '^[a-f0-9]{64}$' OR
      NEW.manifest_sha256<>rockdev.canonical_json_sha256(NEW.manifest) OR
      NOT EXISTS(SELECT 1 FROM rockdev.mergin_projects p WHERE p.id=NEW.project_id
        AND p.id='rockdev-field-v3' AND p.project_path='topomare/rockdev-field-v3'
        AND p.upstream_project_id=NEW.upstream_project_id AND p.field_schema_version=NEW.field_schema_version AND p.enabled) THEN
      RAISE EXCEPTION 'field template intent differs from the distinct registered native project';
    END IF;
  ELSE
    IF NEW.native_manifest_sha256 !~ '^[a-f0-9]{64}$' OR NOT EXISTS(
      SELECT 1 FROM rockdev.field_template_publication_intents i
      WHERE i.project_id=NEW.project_id AND i.manifest_sha256=NEW.manifest_sha256) THEN
      RAISE EXCEPTION 'field template publication differs from its immutable intent';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.national_field_template_guard() FROM PUBLIC;
CREATE TRIGGER national_field_template BEFORE INSERT ON rockdev.field_template_publication_intents
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_field_template_guard();
CREATE TRIGGER national_field_template BEFORE INSERT ON rockdev.field_template_publications
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_field_template_guard();
