-- Scientific withdrawals are append-only. Receipts, masks and completion events
-- stay immutable; only scheduling and rebuildable evidence projections change.
CREATE TABLE rockdev.discovery_scanner_withdrawals (
 revision_id text PRIMARY KEY REFERENCES rockdev.discovery_scanner_revisions(id),
 replacement_revision_id text NOT NULL REFERENCES rockdev.discovery_scanner_revisions(id),
 recovery_id uuid NOT NULL UNIQUE,snapshot_sha256 text NOT NULL CHECK(snapshot_sha256~'^[a-f0-9]{64}$'),
 reason text NOT NULL CHECK(length(reason) BETWEEN 1 AND 2000),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),CHECK(revision_id<>replacement_revision_id)
);
CREATE TABLE rockdev.scanning_revision_recoveries (
 id uuid PRIMARY KEY,request_sha256 text NOT NULL CHECK(request_sha256~'^[a-f0-9]{64}$'),
 request jsonb NOT NULL,receipt jsonb NOT NULL,recorded_by text NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DO $$ DECLARE name text; BEGIN
 FOREACH name IN ARRAY ARRAY['discovery_scanner_withdrawals','scanning_revision_recoveries'] LOOP
  EXECUTE format('CREATE TRIGGER immutable_record BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',name);
  EXECUTE format('CREATE TRIGGER no_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',name);
 END LOOP;
END $$;
CREATE FUNCTION rockdev.discovery_scan_evidence_valid(payload jsonb) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT NOT EXISTS(SELECT 1 FROM rockdev.discovery_scanner_withdrawals WHERE revision_id=$1#>>'{configuration,scannerRevision}')
$$;
CREATE FUNCTION rockdev.discovery_resolution_valid(resolution rockdev.discovery_scan_resolutions) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT CASE WHEN $1.job_id IS NOT NULL THEN
  EXISTS(SELECT 1 FROM rockdev.discovery_jobs j WHERE j.id=$1.job_id AND rockdev.discovery_scan_evidence_valid(j.payload))
 ELSE EXISTS(SELECT 1 FROM rockdev.scanning_manual_batches b WHERE b.id=$1.batch_id AND rockdev.discovery_scan_evidence_valid(b.inputs)) END
$$;
ALTER FUNCTION rockdev.scanning_payload_compatible(jsonb,jsonb,jsonb) RENAME TO scanning_payload_compatible_v306;
CREATE FUNCTION rockdev.scanning_payload_compatible(payload jsonb,inputs jsonb,mask jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT rockdev.discovery_scan_evidence_valid(payload) AND rockdev.discovery_scan_evidence_valid(inputs)
  AND rockdev.scanning_payload_compatible_v306(payload,inputs,mask)
$$;

CREATE FUNCTION rockdev.recover_scanner_revision(request jsonb,apply_changes boolean DEFAULT false) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE key uuid;sha text;prior rockdev.scanning_revision_recoveries;control rockdev.scanning_selection_control;
 faulty text;replacement text;item record;selected rockdev.scanning_selections;old_batch rockdev.scanning_manual_batches;
 new_batch uuid;inputs jsonb;result jsonb;before_state jsonb;restored jsonb:='[]';cancelled jsonb;
 ordered uuid[];water_id text;scope public.geometry;actor uuid;
BEGIN
 IF request->>'contract' IS DISTINCT FROM 'topomare.rockdev.scanner-recovery.v1'
  OR request->>'snapshotSha256' !~ '^[a-f0-9]{64}$' OR jsonb_typeof(request->'selections') IS DISTINCT FROM 'array'
  OR jsonb_array_length(request->'selections') NOT BETWEEN 1 AND 1000 THEN
  RAISE EXCEPTION 'RECOVERY_MANIFEST_REQUIRED: provide retained snapshot and bounded audited order';
 END IF;
 key:=(request->>'requestId')::uuid;faulty:=request->>'faultyRevision';replacement:=request->>'replacementRevision';
 sha:=encode(digest(convert_to(request::text,'UTF8'),'sha256'),'hex');
 PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:scanning-plan',0));
 SELECT * INTO prior FROM rockdev.scanning_revision_recoveries WHERE id=key;
 IF FOUND THEN
  IF prior.request_sha256<>sha THEN RAISE EXCEPTION 'RECOVERY_ID_CONFLICT: request identity was already used'; END IF;
  RETURN prior.receipt||jsonb_build_object('replayed',true);
 END IF;
 SELECT * INTO control FROM rockdev.scanning_selection_control FOR UPDATE;
 IF NOT control.paused OR control.queue_generation IS DISTINCT FROM (request->>'expectedQueueGeneration')::bigint THEN
  RAISE EXCEPTION 'RECOVERY_QUEUE_CHANGED: pause the queue and refresh its recovery snapshot';
 END IF;
 IF faulty IS NULL OR replacement IS NULL OR faulty=replacement OR
  NOT EXISTS(SELECT 1 FROM rockdev.discovery_scanner_revisions WHERE id=faulty) THEN
  RAISE EXCEPTION 'RECOVERY_REVISION_REQUIRED: bind different faulty and corrected revisions';
 END IF;
 IF apply_changes AND (replacement IS DISTINCT FROM rockdev.discovery_current_scanner_revision() OR
   NOT EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE singleton AND paused)) OR
   EXISTS(SELECT 1 FROM rockdev.discovery_jobs WHERE state='RUNNING') THEN
  RAISE EXCEPTION 'WORKER_BOUNDARY_REQUIRED: activate the corrected revision at a paused worker boundary';
 END IF;
 SELECT array_agg((v->>'selectionId')::uuid ORDER BY ordinal) INTO ordered
  FROM jsonb_array_elements(request->'selections') WITH ORDINALITY e(v,ordinal);
 IF cardinality(ordered)<>(SELECT count(DISTINCT id) FROM unnest(ordered)id) OR EXISTS(
  SELECT 1 FROM rockdev.scanning_selections WHERE state IN('QUEUED','PAUSED') AND NOT id=ANY(ordered)) THEN
  RAISE EXCEPTION 'RECOVERY_ORDER_INCOMPLETE: preserve the complete current queue';
 END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(request->'selections') WITH ORDINALITY e(v,ordinal)
  WHERE NOT EXISTS(SELECT 1 FROM rockdev.scanning_selection_audit a WHERE a.selection_id=(v->>'selectionId')::uuid
   AND a.action='REORDER' AND a.detail->>'requestId'=request->>'orderRequestId'
   AND (a.detail->>'position')::bigint=ordinal-1)) THEN
  RAISE EXCEPTION 'RECOVERY_ORDER_UNPROVEN: order must match the retained pre-scan reorder audit';
 END IF;
 SELECT w.snapshot_id INTO water_id FROM rockdev.discovery_water_snapshots w
 JOIN rockdev.geographic_search_snapshots s USING(snapshot_id) WHERE s.active AND s.coverage->>'state'='READY'
  AND w.source_sha256=s.source_sha256 AND 'MAINLAND'=ANY(w.territories) ORDER BY w.snapshot_id LIMIT 1;
 IF water_id IS NULL THEN RAISE EXCEPTION 'WATER_SNAPSHOT_REQUIRED: verify mandatory water data'; END IF;
 SELECT jsonb_agg(to_jsonb(j) ORDER BY j.queued_at,j.id) INTO cancelled FROM rockdev.discovery_jobs j
  WHERE j.kind='SCAN' AND j.payload#>>'{configuration,scannerRevision}'=faulty AND j.state IN('QUEUED','SKIPPED');
 FOR item IN SELECT v,ordinal FROM jsonb_array_elements(request->'selections') WITH ORDINALITY e(v,ordinal) LOOP
  SELECT * INTO selected FROM rockdev.scanning_selections WHERE id=(item.v->>'selectionId')::uuid FOR UPDATE;
  IF NOT FOUND OR selected.revision IS DISTINCT FROM (item.v->>'revision')::bigint OR selected.state NOT IN('QUEUED','PAUSED','COMPLETED') THEN
   RAISE EXCEPTION 'RECOVERY_SELECTION_CHANGED: a request changed after the snapshot';
  END IF;
  SELECT b.* INTO old_batch FROM rockdev.scanning_selection_batches l JOIN rockdev.scanning_manual_batches b ON b.id=l.batch_id
   WHERE l.selection_id=selected.id ORDER BY l.active DESC,l.created_at DESC,l.batch_id LIMIT 1;
  IF old_batch.inputs#>>'{configuration,scannerRevision}' IS DISTINCT FROM faulty THEN
   RAISE EXCEPTION 'RECOVERY_UNRELATED_REQUEST: preserve requests belonging to other revisions';
  END IF;
  before_state:=jsonb_build_object('selection',to_jsonb(selected),'batchId',old_batch.id,
    'cellCounts',(SELECT jsonb_object_agg(state,n) FROM(SELECT state,count(*) n FROM rockdev.scanning_manual_cells WHERE request_id=old_batch.id GROUP BY state)c));
  IF apply_changes THEN
   new_batch:=gen_random_uuid();
   inputs:=old_batch.inputs||jsonb_build_object('frozenAt',clock_timestamp(),'waterSnapshotId',water_id,
    'geologySnapshotIds',coalesce((SELECT jsonb_agg(snapshot_id ORDER BY snapshot_id) FROM rockdev.geology_snapshots WHERE active AND metadata->>'exclusionAllowed' IS DISTINCT FROM 'false'),'[]'::jsonb),
    'settlementSnapshotId',(SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active ORDER BY snapshot_id LIMIT 1),
    'configuration',(old_batch.inputs->'configuration')||jsonb_build_object('scannerRevision',replacement,
      'pointPolicy','point-prominence-faces-v2','resultGeneration',nextval('rockdev.discovery_result_generation')));
   UPDATE rockdev.scanning_selection_batches SET active=false WHERE selection_id=selected.id AND active;
   UPDATE rockdev.scanning_manual_progress SET completed_at=coalesce(completed_at,clock_timestamp()) WHERE request_id=old_batch.id;
   UPDATE rockdev.scanning_selections SET state=CASE WHEN selected.state='PAUSED' THEN 'PAUSED' ELSE 'QUEUED' END,
     completed_at=NULL,queue_position=item.ordinal-1,revision=revision+1,updated_at=clock_timestamp() WHERE id=selected.id;
   INSERT INTO rockdev.scanning_manual_batches(id,actor_user_id,request_sha256,pause_after_completion,inputs)
    VALUES(new_batch,selected.actor_user_id,encode(digest(convert_to(jsonb_build_array(key,selected.id,inputs)::text,'UTF8'),'sha256'),'hex'),selected.pause_after_completion,inputs);
   INSERT INTO rockdev.scanning_manual_progress(request_id) VALUES(new_batch);
   UPDATE rockdev.scanning_manual_order SET follows_default=false,after_stage_id=NULL,position=item.ordinal-1 WHERE request_id=new_batch;
   INSERT INTO rockdev.scanning_selection_batches(selection_id,batch_id,active,prepared,selection_revision)
    VALUES(selected.id,new_batch,true,false,selected.revision+1);
   INSERT INTO rockdev.scanning_selection_audit(selection_id,revision,actor_user_id,action,detail)
    VALUES(selected.id,selected.revision+1,selected.actor_user_id,'RECOVER_REVISION',
      jsonb_build_object('recoveryId',key,'position',item.ordinal-1,'previousBatchId',old_batch.id,'batchId',new_batch,'faultyRevision',faulty,'replacementRevision',replacement));
  ELSE new_batch:=NULL; END IF;
  restored:=restored||jsonb_build_array(before_state||jsonb_build_object('newBatchId',new_batch,'position',item.ordinal-1,
    'selectedCells',(SELECT count(*) FROM rockdev.scanning_selection_cells WHERE selection_id=selected.id)));
 END LOOP;
 IF apply_changes THEN
  INSERT INTO rockdev.discovery_scanner_withdrawals(revision_id,replacement_revision_id,recovery_id,snapshot_sha256,reason)
   VALUES(faulty,replacement,key,request->>'snapshotSha256',request->>'reason');
  UPDATE rockdev.discovery_jobs SET state='CANCELLED',lease_id=NULL,lease_until=NULL,finished_at=clock_timestamp(),failure_code='SCANNER_REVISION_WITHDRAWN'
   WHERE kind='SCAN' AND payload#>>'{configuration,scannerRevision}'=faulty AND state IN('QUEUED','SKIPPED');
  INSERT INTO rockdev.scanning_dirty_cells(cell_x,cell_y)
   SELECT DISTINCT cell_x,cell_y FROM rockdev.scanning_selection_cells WHERE selection_id=ANY(ordered)
   ON CONFLICT(cell_x,cell_y) DO UPDATE SET changed_at=clock_timestamp();
  FOR scope IN SELECT ST_Envelope(ST_Collect(c.footprint)) FROM rockdev.discovery_candidate_coverage p
   JOIN rockdev.discovery_candidates c ON c.id=p.candidate_id
   WHERE EXISTS(SELECT 1 FROM rockdev.discovery_scan_resolutions r WHERE r.id=ANY(p.resolution_ids) AND NOT rockdev.discovery_resolution_valid(r))
   GROUP BY floor(ST_X(ST_Transform(c.location,3763))/512),floor(ST_Y(ST_Transform(c.location,3763))/512) LOOP
   PERFORM rockdev.reconcile_discovery_candidate_coverage(scope);
  END LOOP;
  UPDATE rockdev.scanning_selection_control SET queue_generation=queue_generation+1,updated_at=clock_timestamp() WHERE singleton;
 END IF;
 result:=jsonb_build_object('contract','topomare.rockdev.scanner-recovery-receipt.v1','applied',apply_changes,'replayed',false,
  'requestId',key,'snapshotSha256',request->>'snapshotSha256','faultyRevision',faulty,'replacementRevision',replacement,
  'paused',true,'queueGeneration',control.queue_generation+apply_changes::integer,'restored',restored,'retiredJobs',coalesce(cancelled,'[]'));
 IF apply_changes THEN INSERT INTO rockdev.scanning_revision_recoveries(id,request_sha256,request,receipt,recorded_by) VALUES(key,sha,request,result,session_user); END IF;
 RETURN result;
END $$;
REVOKE ALL ON rockdev.discovery_scanner_withdrawals,rockdev.scanning_revision_recoveries FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.recover_scanner_revision(jsonb,boolean),rockdev.discovery_scan_evidence_valid(jsonb),rockdev.discovery_resolution_valid(rockdev.discovery_scan_resolutions) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION rockdev.recover_scanner_revision(jsonb,boolean) TO rockdev_operator;
GRANT SELECT ON rockdev.scanning_revision_recoveries,rockdev.discovery_scanner_withdrawals TO rockdev_operator;
DO $$ DECLARE role text; BEGIN
 FOREACH role IN ARRAY ARRAY['rockdev_api','rockdev_operator','rockdev_map_pack_worker','rockdev_mergin_worker'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.discovery_scan_evidence_valid(jsonb),rockdev.discovery_resolution_valid(rockdev.discovery_scan_resolutions),rockdev.scanning_payload_compatible(jsonb,jsonb,jsonb) TO %I',role);
  END IF;
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION rockdev.reconcile_discovery_candidate_coverage(scope public.geometry) RETURNS void
LANGUAGE sql SET search_path=pg_catalog,public AS $$
 WITH candidates AS MATERIALIZED (
   SELECT c.id,c.footprint,j.payload,rockdev.discovery_evidence_generation(j.payload) generation
   FROM rockdev.discovery_candidates c JOIN rockdev.discovery_jobs j ON j.id=c.job_id
   WHERE c.modality='LIDAR' AND j.state='COMPLETED' AND c.footprint && scope AND ST_Intersects(c.footprint,scope)
 ), relevant AS MATERIALIZED (
   SELECT c.id candidate_id,s.* FROM candidates c JOIN rockdev.discovery_scan_resolutions s
     ON s.generation>c.generation AND s.core && c.footprint AND ST_Intersects(s.core,c.footprint)
   WHERE rockdev.discovery_resolution_valid(s) AND NOT (s.kind='POLICY' AND rockdev.scanning_payload_compatible(c.payload,s.provenance->'inputs',s.provenance->'mask'))
 ), decisions AS (
   SELECT c.id,r.generation,r.ids,CASE WHEN policy.excluded THEN 'EXCLUDED'
     WHEN ST_CoveredBy(c.footprint,r.assessed) THEN 'REPLACED' ELSE 'STALE' END state
   FROM candidates c
   CROSS JOIN LATERAL (
     SELECT max(s.generation) generation,array_agg(s.id ORDER BY s.id) ids,ST_UnaryUnion(ST_Collect(s.assessed)) assessed
     FROM relevant s WHERE s.candidate_id=c.id
   ) r
   CROSS JOIN LATERAL (
     SELECT coalesce(bool_or(ST_Area(ST_Intersection(latest.excluded,c.footprint))>0),false) excluded
     FROM (SELECT DISTINCT ON(s.native_crs,s.cell_x,s.cell_y) s.excluded FROM relevant s WHERE s.candidate_id=c.id
       ORDER BY s.native_crs,s.cell_x,s.cell_y,s.generation DESC,s.id DESC) latest
   ) policy WHERE r.generation IS NOT NULL
 ), cleared AS (
   DELETE FROM rockdev.discovery_candidate_coverage old USING candidates c
   WHERE old.candidate_id=c.id AND NOT EXISTS(SELECT 1 FROM decisions d WHERE d.id=c.id)
 ) INSERT INTO rockdev.discovery_candidate_coverage(candidate_id,state,generation,resolution_ids)
 SELECT id,state,generation,ids FROM decisions
 ON CONFLICT(candidate_id) DO UPDATE SET state=excluded.state,generation=excluded.generation,
   resolution_ids=excluded.resolution_ids,updated_at=clock_timestamp()
$$;

CREATE OR REPLACE FUNCTION rockdev.discovery_candidate_is_superseded(candidate_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM rockdev.discovery_candidate_coverage WHERE candidate_id=$1 AND state='REPLACED')
 OR EXISTS(SELECT 1 FROM rockdev.discovery_candidates c JOIN rockdev.discovery_candidate_removals r ON r.object_id=c.object_id WHERE c.id=$1)
 OR EXISTS(SELECT 1 FROM rockdev.discovery_candidates old JOIN rockdev.discovery_jobs oj ON oj.id=old.job_id
   JOIN rockdev.discovery_candidates newer ON newer.object_id=old.object_id
   JOIN rockdev.discovery_jobs nj ON nj.id=newer.job_id AND nj.state='COMPLETED' AND rockdev.discovery_scan_evidence_valid(nj.payload)
   WHERE old.id=$1 AND rockdev.discovery_evidence_generation(nj.payload)>rockdev.discovery_evidence_generation(oj.payload))
 OR EXISTS(SELECT 1 FROM rockdev.discovery_candidates old JOIN rockdev.discovery_jobs oj ON oj.id=old.job_id
   JOIN rockdev.discovery_jobs nj ON nj.kind='SCAN' AND nj.state='COMPLETED' AND rockdev.discovery_scan_evidence_valid(nj.payload)
   WHERE old.id=$1 AND rockdev.discovery_evidence_generation(oj.payload)=0 AND rockdev.discovery_evidence_generation(nj.payload)=0
     AND nj.payload#>>'{terrain,source,sourceId}'=oj.payload#>>'{terrain,source,sourceId}'
     AND nj.payload#>>'{terrain,source,nativeCrs}'=oj.payload#>>'{terrain,source,nativeCrs}'
     AND nj.payload#>'{terrain,cell,bounds}'=oj.payload#>'{terrain,cell,bounds}'
     AND (nj.queued_at,nj.completed_at,nj.id)>(oj.queued_at,oj.completed_at,oj.id))
$$;
REVOKE ALL ON FUNCTION rockdev.scanning_payload_compatible(jsonb,jsonb,jsonb) FROM PUBLIC;
