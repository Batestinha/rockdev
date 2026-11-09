-- Scan receipt artifacts as rows (2026-11-09). The heavy-work admission probe asked "is any temporary
-- scan raster still to be removed?" by expanding receipt->'artifacts' for every completed receipt, which
-- de-TOASTs ~70 KB of JSON per receipt (~1.2 s per probe, every 30 s). Receipts are immutable, so each
-- completed receipt's artifacts are copied once, at insert, into this narrow indexed table.
CREATE TABLE rockdev.discovery_receipt_artifacts (
  receipt_id uuid NOT NULL REFERENCES rockdev.discovery_receipts(id),
  ordinal integer NOT NULL CHECK (ordinal >= 1),
  job_id uuid NOT NULL,
  artifact jsonb NOT NULL CHECK (jsonb_typeof(artifact) = 'object'),
  artifact_key text,
  media_type text,
  published_at timestamptz NOT NULL,
  PRIMARY KEY (receipt_id, ordinal)
);
CREATE INDEX discovery_receipt_artifact_media ON rockdev.discovery_receipt_artifacts(media_type, job_id);
CREATE TRIGGER discovery_receipt_artifacts_immutable BEFORE UPDATE OR DELETE ON rockdev.discovery_receipt_artifacts
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER discovery_receipt_artifacts_no_truncate BEFORE TRUNCATE ON rockdev.discovery_receipt_artifacts
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();

CREATE FUNCTION rockdev.discovery_record_receipt_artifacts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.completed THEN
    INSERT INTO rockdev.discovery_receipt_artifacts(receipt_id, ordinal, job_id, artifact, artifact_key, media_type, published_at)
    SELECT NEW.id, a.ordinality::int, NEW.job_id, a.value, a.value->>'key', a.value->>'mediaType', NEW.created_at
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(NEW.receipt->'artifacts') = 'array' THEN NEW.receipt->'artifacts' ELSE '[]'::jsonb END) WITH ORDINALITY a
    WHERE jsonb_typeof(a.value) = 'object';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION rockdev.discovery_record_receipt_artifacts() FROM PUBLIC;
CREATE TRIGGER discovery_receipt_artifacts_record AFTER INSERT ON rockdev.discovery_receipts
  FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_record_receipt_artifacts();

INSERT INTO rockdev.discovery_receipt_artifacts(receipt_id, ordinal, job_id, artifact, artifact_key, media_type, published_at)
SELECT r.id, a.ordinality::int, r.job_id, a.value, a.value->>'key', a.value->>'mediaType', r.created_at
FROM rockdev.discovery_receipts r
CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(r.receipt->'artifacts') = 'array' THEN r.receipt->'artifacts' ELSE '[]'::jsonb END) WITH ORDINALITY a
WHERE r.completed AND jsonb_typeof(a.value) = 'object';

REVOKE ALL ON rockdev.discovery_receipt_artifacts FROM PUBLIC;
GRANT SELECT ON rockdev.discovery_receipt_artifacts TO rockdev_api, rockdev_operator;
