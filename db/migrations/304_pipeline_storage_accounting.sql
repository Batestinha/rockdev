-- Account from retained object identities and exact staging reservations. No
-- directory walk is part of admission. Derived point preparation has a separate
-- 8 GiB ledger and its entire allowance is reserved here conservatively.
CREATE TABLE rockdev.dgt_staging_reservations(
 job_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_jobs(id),item_ordinal integer NOT NULL,
 byte_size bigint NOT NULL CHECK(byte_size BETWEEN 1 AND 68719476736),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(job_id,item_ordinal));
INSERT INTO rockdev.dgt_staging_reservations(job_id,item_ordinal,byte_size)
 SELECT DISTINCT e.job_id,e.item_ordinal,i.estimated_bytes FROM rockdev.dgt_acquisition_job_events e
 JOIN rockdev.dgt_acquisition_jobs j ON j.id=e.job_id
 JOIN rockdev.dgt_acquisition_inventory i ON i.preview_id=j.preview_id AND i.ordinal=e.item_ordinal
 WHERE e.state='DOWNLOADING' AND e.item_ordinal IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_publication_intents p WHERE p.job_id=e.job_id AND p.item_ordinal=e.item_ordinal)
 AND NOT EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_retention_ledger l WHERE l.job_id=e.job_id AND l.action='PURGE_ACKNOWLEDGED');
CREATE FUNCTION rockdev.managed_geodata_accounted_bytes() RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 WITH objects AS(
  SELECT 'raw:'||sha256 identity,byte_size bytes FROM rockdev.national_raw_cache raw WHERE present OR NOT EXISTS(SELECT 1 FROM rockdev.national_raw_events e WHERE e.sha256=raw.sha256 AND e.event='REMOVED' AND e.recorded_at>=raw.last_used_at)
  UNION ALL
  SELECT 'raw:'||p.content_sha256,p.byte_size FROM rockdev.dgt_acquisition_publication_intents p
   WHERE NOT EXISTS(SELECT 1 FROM rockdev.national_raw_cache r WHERE r.sha256=p.content_sha256)
  UNION ALL
  SELECT 'source:'||s.manifest_sha256||':'||(a->>'fileName'),(a->>'byteSize')::bigint
   FROM rockdev.discovery_sources s CROSS JOIN LATERAL jsonb_array_elements(s.manifest->'assets') a
   WHERE NOT a ? 'acquisitionObjectKey'
  UNION ALL
  SELECT 'artifact:'||(a->>'key'),(a->>'byteSize')::bigint
   FROM rockdev.discovery_receipts r CROSS JOIN LATERAL jsonb_path_query(r.receipt,'$.** ? (exists(@.key) && exists(@.byteSize))') a
   WHERE a->>'key' LIKE 'discovery/%' AND (a->>'byteSize')~'^[0-9]+$'
  UNION ALL
  SELECT 'map:'||(a->>'archiveSha256'),(a->>'archiveByteSize')::bigint
   FROM rockdev.national_source_releases r CROSS JOIN LATERAL jsonb_path_query(r.manifest,'$.** ? (exists(@.archiveSha256) && exists(@.archiveByteSize))') a
 ),unique_objects AS(SELECT identity,max(bytes) bytes FROM objects GROUP BY identity)
 SELECT coalesce((SELECT sum(bytes) FROM unique_objects),0)::bigint+
   coalesce((SELECT sum(byte_size) FROM rockdev.dgt_staging_reservations),0)::bigint+8589934592
$$;
REVOKE ALL ON FUNCTION rockdev.managed_geodata_accounted_bytes() FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 GRANT SELECT,INSERT,DELETE ON rockdev.dgt_staging_reservations TO rockdev_api;
 GRANT EXECUTE ON FUNCTION rockdev.managed_geodata_accounted_bytes() TO rockdev_api;
END IF;END $$;

-- Maintenance reads at most four 64 MiB chunks per acquisition admission.
CREATE TABLE rockdev.dgt_raw_scrubs(
 sha256 text PRIMARY KEY REFERENCES rockdev.national_raw_cache(sha256),
 verification_sha256 text NOT NULL REFERENCES rockdev.dgt_raw_verifications(receipt_sha256),
 next_chunk integer NOT NULL DEFAULT 0 CHECK(next_chunk BETWEEN 0 AND 1024),
 next_at timestamptz NOT NULL,lease_id uuid,lease_until timestamptz,
 outcome text CHECK(outcome IN('VERIFIED','CORRUPT')),
 CHECK((lease_id IS NULL)=(lease_until IS NULL)));
CREATE TABLE rockdev.dgt_raw_scrub_receipts(
 id uuid PRIMARY KEY,sha256 text NOT NULL REFERENCES rockdev.national_raw_cache(sha256),
 evidence jsonb NOT NULL,recorded_at timestamptz NOT NULL DEFAULT clock_timestamp());
CREATE TRIGGER immutable_record BEFORE UPDATE OR DELETE ON rockdev.dgt_raw_scrub_receipts
 FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON rockdev.dgt_raw_scrub_receipts
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 GRANT SELECT,INSERT,UPDATE ON rockdev.dgt_raw_scrubs TO rockdev_api;
 GRANT SELECT,INSERT ON rockdev.dgt_raw_scrub_receipts TO rockdev_api;
END IF;END $$;
