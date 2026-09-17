-- A finished publication with no usable pixels is terminal, but never Ready.
CREATE OR REPLACE FUNCTION rockdev.discovery_cell_status(x integer,y integer,request uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  WITH scans AS MATERIALIZED (SELECT * FROM rockdev.discovery_cell_work(x,y,request)),
  publications AS MATERIALIZED (SELECT p.* FROM rockdev.discovery_jobs p JOIN scans s ON p.payload->>'scanJobId'=s.id::text
    WHERE p.kind='PUBLISH_MAP_LAYERS' AND p.state<>'CANCELLED'),
  facts AS (SELECT rockdev.discovery_scan_gate(jsonb_build_object('terrain',jsonb_build_object(
      'source',jsonb_build_object('nativeCrs','EPSG:3763'),'cell',jsonb_build_object('bounds',jsonb_build_array(x*512,y*512,(x+1)*512,(y+1)*512)))),'MAINLAND') gate,
    (SELECT count(*) FROM scans) total,
    (SELECT count(*) FROM scans WHERE state='COMPLETED') completed,
    (SELECT count(*) FROM scans s JOIN rockdev.discovery_map_publications p ON p.scan_job_id=s.id WHERE p.valid_core_pixels>0) usable,
    (SELECT count(*) FROM scans WHERE state='SKIPPED') skipped,
    (SELECT count(*) FROM scans WHERE state='NO_DATA') empty,
    EXISTS(SELECT 1 FROM scans WHERE state='RUNNING' AND lease_until>clock_timestamp()) scanning,
    EXISTS(SELECT 1 FROM scans WHERE state IN ('QUEUED','RUNNING')) scan_pending,
    EXISTS(SELECT 1 FROM publications WHERE state='RUNNING' AND lease_until>clock_timestamp()) publishing,
    (SELECT count(*) FROM scans s WHERE s.state='COMPLETED' AND NOT EXISTS(
      SELECT 1 FROM rockdev.discovery_map_publications p WHERE p.scan_job_id=s.id)) unpublished,
    EXISTS(SELECT 1 FROM scans s WHERE s.state='COMPLETED' AND NOT EXISTS(
      SELECT 1 FROM rockdev.discovery_map_publications p WHERE p.scan_job_id=s.id) AND NOT EXISTS(
      SELECT 1 FROM rockdev.discovery_receipts r, jsonb_array_elements(coalesce(r.receipt->'artifacts','[]')) a
      WHERE r.job_id=s.id AND a->>'mediaType'='image/tiff')) missing_raster,
    EXISTS(SELECT 1 FROM publications WHERE state IN ('QUEUED','RUNNING')) publication_pending,
    (SELECT count(*) FROM publications WHERE state='COMPLETED') published,
    (SELECT count(*) FROM publications) publication_total,
    (SELECT min(retry_after) FROM (SELECT * FROM scans UNION ALL SELECT * FROM publications) j
      WHERE state IN ('QUEUED','RUNNING') AND failure_code IS NOT NULL) retry_at,
    (SELECT failure_code FROM (SELECT * FROM scans UNION ALL SELECT * FROM publications) j
      WHERE state IN ('QUEUED','RUNNING') AND failure_code IS NOT NULL ORDER BY retry_after LIMIT 1) failure,
    (SELECT min(failure_code) FROM scans WHERE state='SKIPPED') skip_reason,
    EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells a WHERE x*512<(a.cell_x+1)*8000 AND (x+1)*512>a.cell_x*8000
      AND y*512<(a.cell_y+1)*8000 AND (y+1)*512>a.cell_y*8000 AND a.state='FAILED') failed,
    EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells a WHERE x*512<(a.cell_x+1)*8000 AND (x+1)*512>a.cell_x*8000
      AND y*512<(a.cell_y+1)*8000 AND (y+1)*512>a.cell_y*8000 AND a.state<>'EMPTY'
      AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_source_acquisitions s WHERE s.cell_id=a.id)) waiting),
  status AS (SELECT *,CASE WHEN publishing THEN 'PUBLISHING' WHEN scanning THEN 'RUNNING'
    WHEN publication_pending THEN 'WAITING_PUBLICATION' WHEN scan_pending THEN 'QUEUED'
    WHEN total=0 AND gate->>'decision'='SKIP' THEN 'SKIPPED'
    WHEN failed THEN 'NEEDS_ATTENTION' WHEN waiting THEN 'WAITING_DATA'
    WHEN missing_raster THEN 'NEEDS_ATTENTION' WHEN unpublished>0 THEN 'WAITING_PUBLICATION'
    WHEN completed>0 AND usable>0 THEN 'READY' WHEN completed>0 THEN 'NO_DATA' WHEN skipped>0 AND skipped=total THEN 'SKIPPED' ELSE 'NO_DATA' END state FROM facts)
  SELECT jsonb_build_object('state',state,'reason',coalesce(failure,CASE WHEN failed THEN 'SOURCE_ACQUISITION_FAILED'
    WHEN missing_raster THEN 'SCAN_RASTER_UNAVAILABLE' WHEN state='SKIPPED' THEN coalesce(skip_reason,gate->>'reason')
    WHEN state='NO_DATA' THEN 'NO_VALID_SOURCE_PIXELS' WHEN state='READY' AND skipped+empty>0 THEN 'PARTIAL_USABLE_DATA' END),
    'retryAt',retry_at,'published',published,'publicationTotal',greatest(publication_total,published+unpublished)) FROM status
$$;

