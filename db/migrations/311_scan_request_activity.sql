-- One revision-aware cell projection for the request panel and Hub provider.
CREATE VIEW rockdev.scanning_request_progress AS
SELECT s.id,s.name,s.kind,s.state,s.actor_user_id,s.queue_position,s.created_at,s.updated_at,s.completed_at,
 b.id batch_id,b.inputs#>>'{configuration,scannerRevision}' scanner_revision,coalesce(link.prepared,false) prepared,
 coalesce(control.paused,false) OR s.state='PAUSED' OR EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused) queue_paused,
 totals.total,least(totals.total,coalesce(progress.scanned,0)) scanned,
 least(totals.total,coalesce(progress.skipped,0)) skipped,
 least(totals.total,coalesce(progress.unavailable,0)) unavailable,coalesce(progress.blocked,0) blocked,
 least(totals.total,coalesce(progress.scanned,0)+coalesce(progress.skipped,0)+coalesce(progress.unavailable,0)) resolved
FROM rockdev.scanning_selections s CROSS JOIN rockdev.scanning_selection_control control
LEFT JOIN LATERAL(SELECT l.* FROM rockdev.scanning_selection_batches l WHERE l.selection_id=s.id
 ORDER BY l.active DESC,l.created_at DESC,l.batch_id DESC LIMIT 1)link ON true
LEFT JOIN rockdev.scanning_manual_batches b ON b.id=link.batch_id
JOIN LATERAL(SELECT count(*)::int total FROM rockdev.scanning_selection_cells m WHERE m.selection_id=s.id)totals ON true
LEFT JOIN LATERAL(SELECT count(*) FILTER(WHERE m.state='SCANNED')::int scanned,
 count(*) FILTER(WHERE m.state='SKIPPED')::int skipped,count(*) FILTER(WHERE m.state='UNAVAILABLE')::int unavailable,
 count(*) FILTER(WHERE m.state='BLOCKED')::int blocked FROM rockdev.scanning_manual_cells m
 WHERE m.request_id=b.id AND (s.state IN('COMPLETED','CANCELLED') OR
   b.inputs#>>'{configuration,scannerRevision}'=rockdev.discovery_current_scanner_revision()))progress ON true;

CREATE VIEW rockdev.scanning_request_jobs AS
SELECT DISTINCT s.id selection_id,j.id job_id
FROM rockdev.scanning_request_progress s
JOIN rockdev.scanning_selection_cells m ON m.selection_id=s.id
JOIN rockdev.discovery_scan_revision_bindings revision ON revision.revision_id=s.scanner_revision
JOIN rockdev.discovery_jobs j ON j.id=revision.job_id AND j.kind='SCAN'
 AND m.cell_x=floor((coalesce(j.payload->'terrain',j.payload->'imagery')#>>'{cell,bounds,0}')::float/512)::int
 AND m.cell_y=floor((coalesce(j.payload->'terrain',j.payload->'imagery')#>>'{cell,bounds,1}')::float/512)::int;

CREATE VIEW rockdev.scanning_request_acquisitions AS
SELECT DISTINCT s.id selection_id,a.job_id
FROM rockdev.scanning_request_progress s
JOIN rockdev.scanning_manual_batches b ON b.id=s.batch_id
JOIN rockdev.scanning_selection_cells m ON m.selection_id=s.id
JOIN rockdev.dgt_acquisition_origins a ON a.plan_id::text=b.inputs->>'acquisitionPlanId'
 AND a.cell_x*8000<(m.cell_x+1)*512+256 AND (a.cell_x+1)*8000>m.cell_x*512-256
 AND a.cell_y*8000<(m.cell_y+1)*512+256 AND (a.cell_y+1)*8000>m.cell_y*512-256;

DO $$ DECLARE role text;BEGIN
 FOREACH role IN ARRAY ARRAY['rockdev_api','rockdev_operator'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role) THEN
   EXECUTE format('GRANT SELECT ON rockdev.scanning_request_progress,rockdev.scanning_request_jobs,rockdev.scanning_request_acquisitions TO %I',role);
  END IF;
 END LOOP;
END $$;

-- Freeze the request which admitted a claim. Other overlapping requests remain
-- consumers but do not appear to be running because they share an input.
CREATE FUNCTION rockdev.record_scanning_claim_request() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF TG_TABLE_NAME='dgt_acquisition_claims' THEN
  INSERT INTO rockdev.scanning_claim_requests(kind,claim_id,job_id,selection_id)
   SELECT 'ACQUISITION',NEW.id,NEW.job_id,s.id FROM rockdev.scanning_request_acquisitions a
   JOIN rockdev.scanning_request_progress s ON s.id=a.selection_id
   WHERE a.job_id=NEW.job_id AND rockdev.scanning_manual_ready(s.batch_id)
   ORDER BY CASE s.kind WHEN 'FRESH' THEN 0 ELSE 1 END,s.queue_position,s.id LIMIT 1 ON CONFLICT DO NOTHING;
 ELSIF NEW.kind='SCAN' AND NEW.lease_id IS NOT NULL AND NEW.lease_id IS DISTINCT FROM OLD.lease_id THEN
  INSERT INTO rockdev.scanning_claim_requests(kind,claim_id,job_id,selection_id)
   SELECT 'SCAN',NEW.lease_id,NEW.id,s.id FROM rockdev.scanning_request_jobs a
   JOIN rockdev.scanning_request_progress s ON s.id=a.selection_id
   WHERE a.job_id=NEW.id AND rockdev.scanning_manual_ready(s.batch_id)
   ORDER BY CASE s.kind WHEN 'FRESH' THEN 0 ELSE 1 END,s.queue_position,s.id LIMIT 1 ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER dgt_claim_request AFTER INSERT ON rockdev.dgt_acquisition_claims
 FOR EACH ROW EXECUTE FUNCTION rockdev.record_scanning_claim_request();
CREATE TRIGGER scan_claim_request AFTER UPDATE OF lease_id ON rockdev.discovery_jobs
 FOR EACH ROW EXECUTE FUNCTION rockdev.record_scanning_claim_request();
REVOKE ALL ON FUNCTION rockdev.record_scanning_claim_request() FROM PUBLIC;

CREATE FUNCTION rockdev.record_scanning_raw_claim_request() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.reacquisition_id IS NOT NULL AND NEW.lease_until>clock_timestamp()
  AND NEW.lease_until IS DISTINCT FROM OLD.lease_until THEN
  INSERT INTO rockdev.scanning_raw_claim_requests(operation_id,sha256,lease_until,job_id,selection_id)
   VALUES(NEW.reacquisition_id,NEW.sha256,NEW.lease_until,NEW.acquisition_job_id,
    (SELECT s.id FROM rockdev.scanning_request_acquisitions a
     JOIN rockdev.scanning_request_progress s ON s.id=a.selection_id
     WHERE a.job_id=NEW.acquisition_job_id AND rockdev.scanning_manual_ready(s.batch_id)
     ORDER BY CASE s.kind WHEN 'FRESH' THEN 0 ELSE 1 END,s.queue_position,s.id LIMIT 1));
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER raw_claim_request AFTER UPDATE OF lease_until ON rockdev.national_raw_cache
 FOR EACH ROW EXECUTE FUNCTION rockdev.record_scanning_raw_claim_request();
REVOKE ALL ON FUNCTION rockdev.record_scanning_raw_claim_request() FROM PUBLIC;
