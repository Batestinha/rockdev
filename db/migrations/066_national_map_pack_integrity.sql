-- Bind publication to the originally admitted catalog/selection and every
-- retained file receipt. Download evidence also survives TRUNCATE attempts.
CREATE FUNCTION rockdev.guard_national_map_pack_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.plan->'request'->>'requestId' IS DISTINCT FROM NEW.request_id::text
    OR rockdev.canonical_json_sha256(NEW.plan->'request') IS DISTINCT FROM NEW.request_sha256 THEN
    RAISE EXCEPTION 'national map request identity differs from its frozen plan';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_national_map_pack_request BEFORE INSERT ON rockdev.national_map_pack_requests
FOR EACH ROW EXECUTE FUNCTION rockdev.guard_national_map_pack_request();

CREATE FUNCTION rockdev.guard_national_map_pack_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE admitted jsonb;
BEGIN
  SELECT plan INTO STRICT admitted FROM rockdev.national_map_pack_requests WHERE id=NEW.pack_id;
  IF NEW.ordinal>=jsonb_array_length(admitted->'files') THEN
    RAISE EXCEPTION 'national map file receipt is outside the admitted plan';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_national_map_pack_receipt BEFORE INSERT ON rockdev.national_map_pack_file_receipts
FOR EACH ROW EXECUTE FUNCTION rockdev.guard_national_map_pack_receipt();

CREATE FUNCTION rockdev.guard_national_map_pack_publication() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE admitted rockdev.national_map_pack_requests; file_count integer;
BEGIN
  SELECT * INTO STRICT admitted FROM rockdev.national_map_pack_requests WHERE id=NEW.pack_id;
  file_count=jsonb_array_length(admitted.plan->'files');
  IF NEW.manifest->'plan' IS DISTINCT FROM admitted.plan
    OR NEW.manifest->>'planSha256' IS DISTINCT FROM admitted.plan_sha256
    OR rockdev.canonical_json_sha256(NEW.manifest-'manifestSha256') IS DISTINCT FROM NEW.manifest_sha256
    OR jsonb_array_length(NEW.manifest->'files') IS DISTINCT FROM file_count
    OR file_count IS DISTINCT FROM (SELECT count(*)::integer FROM rockdev.national_map_pack_file_receipts WHERE pack_id=NEW.pack_id)
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(NEW.manifest->'files') WITH ORDINALITY AS f(value,ordinal)
      LEFT JOIN rockdev.national_map_pack_file_receipts r ON r.pack_id=NEW.pack_id AND r.ordinal=f.ordinal-1
      WHERE f.value-'sha256'-'byteSize' IS DISTINCT FROM admitted.plan->'files'->(f.ordinal-1)::integer
        OR f.value->>'sha256' IS DISTINCT FROM r.sha256
        OR f.value->>'byteSize' IS DISTINCT FROM r.byte_size::text) THEN
    RAISE EXCEPTION 'national map publication differs from its immutable plan and file receipts';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_national_map_pack_publication BEFORE INSERT ON rockdev.national_map_pack_publications
FOR EACH ROW EXECUTE FUNCTION rockdev.guard_national_map_pack_publication();

DO $$ DECLARE table_name text; BEGIN
  FOREACH table_name IN ARRAY ARRAY['national_map_pack_requests','national_map_pack_work','national_map_pack_file_receipts','national_map_pack_publications','national_map_pack_events'] LOOP
    EXECUTE format('CREATE TRIGGER retain_national_map_pack_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.retain_national_map_pack_evidence()',table_name);
  END LOOP;
END $$;
