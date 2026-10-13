-- Scanner revisions identify implementations; result generations identify area
-- requests. Neither one rewrites historical detector receipts.
CREATE TABLE rockdev.discovery_scanner_revisions (
 id text PRIMARY KEY CHECK(id ~ '^[a-z0-9:_-]{1,100}$'),
 engine text NOT NULL,label text NOT NULL,implementation_sha256 text,
 first_seen_at timestamptz NOT NULL,provenance jsonb NOT NULL
);
CREATE TABLE rockdev.discovery_scan_revision_bindings (
 job_id uuid PRIMARY KEY REFERENCES rockdev.discovery_jobs(id),
 revision_id text NOT NULL REFERENCES rockdev.discovery_scanner_revisions(id)
);
CREATE INDEX discovery_scan_revision_id ON rockdev.discovery_scan_revision_bindings(revision_id,job_id);
DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['discovery_scanner_revisions','discovery_scan_revision_bindings'] LOOP
  EXECUTE format('CREATE TRIGGER scanner_revision_immutable BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',name);
  EXECUTE format('CREATE TRIGGER scanner_revision_no_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',name);
 END LOOP;
END $$;
CREATE FUNCTION rockdev.discovery_current_scanner_revision() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT coalesce(p.activation_receipt->>'scannerRevision',b.receipt->>'implementationSha256',q.receipt->>'implementationSha256')
 FROM rockdev.discovery_processing_policy p LEFT JOIN rockdev.discovery_point_bootstrap_receipts b
 ON b.sha256=p.activation_receipt->>'qualitySha256' LEFT JOIN rockdev.discovery_point_quality_receipts q ON q.sha256=p.activation_receipt->>'qualitySha256' WHERE p.singleton AND p.engine='POINT_CLOUD_V1'
$$;
CREATE FUNCTION rockdev.discovery_register_active_scanner_revision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE revision text;
BEGIN
 revision:=rockdev.discovery_current_scanner_revision();
 IF revision IS NOT NULL THEN
  INSERT INTO rockdev.discovery_scanner_revisions(id,engine,label,implementation_sha256,first_seen_at,provenance)
   VALUES(revision,'POINT_CLOUD_V1','Point cloud',revision,NEW.activated_at,NEW.activation_receipt) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER discovery_register_active_scanner_revision AFTER UPDATE ON rockdev.discovery_processing_policy
 FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_register_active_scanner_revision();
INSERT INTO rockdev.discovery_scanner_revisions(id,engine,label,implementation_sha256,first_seen_at,provenance)
 SELECT rockdev.discovery_current_scanner_revision(),'POINT_CLOUD_V1','Point cloud',rockdev.discovery_current_scanner_revision(),
 p.activated_at,p.activation_receipt FROM rockdev.discovery_processing_policy p
 WHERE p.engine='POINT_CLOUD_V1' AND rockdev.discovery_current_scanner_revision() IS NOT NULL;
REVOKE ALL ON FUNCTION rockdev.discovery_register_active_scanner_revision() FROM PUBLIC;
CREATE FUNCTION rockdev.discovery_bind_scanner_revision(scan_job uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE job rockdev.discovery_jobs;revision text;image text;scanner_engine text;implementation text;
BEGIN
 SELECT * INTO job FROM rockdev.discovery_jobs WHERE id=scan_job;
 IF job.kind<>'SCAN' OR NOT job.payload ? 'terrain' THEN RETURN; END IF;
 revision:=job.payload#>>'{configuration,scannerRevision}';
 scanner_engine:=CASE WHEN job.payload#>>'{configuration,engine}'='POINT_CLOUD_V1' THEN 'POINT_CLOUD_V1' ELSE 'LEGACY_RASTER' END;
 SELECT receipt->>'imageDigest' INTO image FROM rockdev.discovery_receipts WHERE job_id=scan_job AND completed ORDER BY created_at,id LIMIT 1;
 IF revision IS NULL THEN
  IF scanner_engine='POINT_CLOUD_V1' THEN
   SELECT receipt->>'implementationSha256' INTO implementation FROM rockdev.discovery_point_bootstrap_receipts
    WHERE receipt->>'workerImageDigest'=image ORDER BY created_at,sha256 LIMIT 1;
  END IF;
  revision:=coalesce(implementation,'historical-'||encode(sha256(convert_to(jsonb_build_array(scanner_engine,job.payload#>>'{configuration,policyVersion}',image)::text,'UTF8')),'hex'));
  INSERT INTO rockdev.discovery_scanner_revisions(id,engine,label,implementation_sha256,first_seen_at,provenance)
   VALUES(revision,scanner_engine,CASE WHEN scanner_engine='POINT_CLOUD_V1' THEN 'Point cloud' ELSE 'Legacy raster' END,implementation,job.queued_at,
     jsonb_build_object('policyVersion',job.payload#>>'{configuration,policyVersion}','workerImageDigest',image,'historical',true)) ON CONFLICT DO NOTHING;
 ELSE
  IF NOT EXISTS(SELECT 1 FROM rockdev.discovery_scanner_revisions r WHERE r.id=revision AND r.engine=scanner_engine) THEN
    RAISE EXCEPTION 'SCANNER_REVISION_REQUIRED: issue work from a retained scanner revision';
  END IF;
 END IF;
 INSERT INTO rockdev.discovery_scan_revision_bindings(job_id,revision_id) VALUES(scan_job,revision) ON CONFLICT DO NOTHING;
END $$;
SELECT rockdev.discovery_bind_scanner_revision(id) FROM rockdev.discovery_jobs WHERE kind='SCAN' AND payload ? 'terrain' ORDER BY queued_at,id;
CREATE FUNCTION rockdev.discovery_bind_scanner_revision_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN PERFORM rockdev.discovery_bind_scanner_revision(NEW.id);RETURN NEW;END $$;
CREATE TRIGGER discovery_bind_scanner_revision AFTER INSERT ON rockdev.discovery_jobs
 FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_bind_scanner_revision_trigger();
-- Omitted selection means the active scanner; an explicit empty list hides all. An explicit bounded list
-- enables historical comparison only in that request's database transaction.
CREATE FUNCTION rockdev.discovery_visible_scanner_revision(revision text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT CASE WHEN nullif(current_setting('rockdev.scanner_revisions',true),'') IS NOT NULL THEN
   current_setting('rockdev.scanner_revisions',true)::jsonb ? revision
 ELSE rockdev.discovery_current_scanner_revision() IS NULL OR revision=rockdev.discovery_current_scanner_revision() END
$$;
CREATE FUNCTION rockdev.discovery_candidate_is_superseded(candidate_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM rockdev.discovery_candidate_coverage WHERE candidate_id=$1 AND state='REPLACED')
 OR EXISTS(SELECT 1 FROM rockdev.discovery_candidates c JOIN rockdev.discovery_candidate_removals r ON r.object_id=c.object_id WHERE c.id=$1)
 OR EXISTS(SELECT 1 FROM rockdev.discovery_candidates old JOIN rockdev.discovery_jobs oj ON oj.id=old.job_id
   JOIN rockdev.discovery_candidates newer ON newer.object_id=old.object_id
   JOIN rockdev.discovery_jobs nj ON nj.id=newer.job_id AND nj.state='COMPLETED'
   WHERE old.id=$1 AND rockdev.discovery_evidence_generation(nj.payload)>rockdev.discovery_evidence_generation(oj.payload))
 OR EXISTS(SELECT 1 FROM rockdev.discovery_candidates old JOIN rockdev.discovery_jobs oj ON oj.id=old.job_id
   JOIN rockdev.discovery_jobs nj ON nj.kind='SCAN' AND nj.state='COMPLETED'
   WHERE old.id=$1 AND rockdev.discovery_evidence_generation(oj.payload)=0 AND rockdev.discovery_evidence_generation(nj.payload)=0
     AND nj.payload#>>'{terrain,source,sourceId}'=oj.payload#>>'{terrain,source,sourceId}'
     AND nj.payload#>>'{terrain,source,nativeCrs}'=oj.payload#>>'{terrain,source,nativeCrs}'
     AND nj.payload#>'{terrain,cell,bounds}'=oj.payload#>'{terrain,cell,bounds}'
     AND (nj.queued_at,nj.completed_at,nj.id)>(oj.queued_at,oj.completed_at,oj.id))
$$;
REVOKE ALL ON rockdev.discovery_scanner_revisions,rockdev.discovery_scan_revision_bindings FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.discovery_current_scanner_revision(),rockdev.discovery_bind_scanner_revision(uuid),
 rockdev.discovery_bind_scanner_revision_trigger(),rockdev.discovery_visible_scanner_revision(text),rockdev.discovery_candidate_is_superseded(uuid) FROM PUBLIC;
DO $$ DECLARE reader text; BEGIN
 FOREACH reader IN ARRAY ARRAY['rockdev_api','rockdev_map_pack_worker','rockdev_operator','rockdev_mergin_worker'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=reader) THEN
   EXECUTE format('GRANT SELECT ON rockdev.discovery_scanner_revisions,rockdev.discovery_scan_revision_bindings TO %I',reader);
   EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.discovery_current_scanner_revision(),rockdev.discovery_visible_scanner_revision(text),rockdev.discovery_candidate_is_superseded(uuid) TO %I',reader);
  END IF;
 END LOOP;
END $$;
