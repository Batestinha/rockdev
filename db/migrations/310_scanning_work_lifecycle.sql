-- Operational retirement is append-only. Completed evidence and requests are
-- never rewritten, and pause is deliberately absent from ownership decisions.
CREATE TABLE rockdev.scanning_work_retirements (
 kind text NOT NULL CHECK(kind IN('ACQUISITION','SCAN')),job_id uuid NOT NULL,
 reason text NOT NULL CHECK(reason IN('scanner_revision_replaced','no_current_consumer')),
 scanner_revision text,queue_generation bigint NOT NULL,policy text NOT NULL DEFAULT 'consumer-lifecycle-v1',
 retired_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(kind,job_id)
);
CREATE TABLE rockdev.dgt_claim_outcomes (
 claim_id uuid PRIMARY KEY REFERENCES rockdev.dgt_acquisition_claims(id),
 job_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_jobs(id),worker_instance_id uuid NOT NULL,
 outcome text NOT NULL CHECK(outcome IN('YIELDED','COMPLETED','FAILED','RETIRED')),
 reason text NOT NULL CHECK(reason ~ '^[a-z][a-z0-9_]{0,127}$'),
 item_ordinal integer CHECK(item_ordinal BETWEEN 0 AND 4999),
 recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.scanning_claim_requests (
 kind text NOT NULL CHECK(kind IN('ACQUISITION','SCAN')),claim_id uuid NOT NULL,job_id uuid NOT NULL,
 selection_id uuid NOT NULL REFERENCES rockdev.scanning_selections(id),
 admitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(kind,claim_id)
);
CREATE INDEX dgt_claim_outcomes_job ON rockdev.dgt_claim_outcomes(job_id,recorded_at DESC);
CREATE TABLE rockdev.scanning_raw_claim_requests (
 operation_id uuid NOT NULL,sha256 text NOT NULL,lease_until timestamptz NOT NULL,
 job_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_jobs(id),
 selection_id uuid REFERENCES rockdev.scanning_selections(id),
 admitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(operation_id,lease_until)
);
CREATE INDEX scanning_raw_claim_job ON rockdev.scanning_raw_claim_requests(job_id,lease_until);
CREATE TABLE rockdev.dgt_staging_purge_leases (
 job_id uuid PRIMARY KEY REFERENCES rockdev.dgt_acquisition_jobs(id),request_id uuid NOT NULL,expires_at timestamptz NOT NULL
);
CREATE TABLE rockdev.scanning_lifecycle_sweeps (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),generation bigint NOT NULL DEFAULT -1,
 scanner_revision text,checked_at timestamptz NOT NULL DEFAULT 'epoch'
);
INSERT INTO rockdev.scanning_lifecycle_sweeps(singleton) VALUES(true);
CREATE INDEX dgt_inventory_identity ON rockdev.dgt_acquisition_inventory(collection_id,item_id,asset_key,stable_metadata_sha256);
CREATE TABLE rockdev.dgt_acquisition_origins (
 job_id uuid NOT NULL REFERENCES rockdev.dgt_acquisition_jobs(id),cell_id uuid NOT NULL,
 plan_id uuid NOT NULL,cell_x integer NOT NULL,cell_y integer NOT NULL,PRIMARY KEY(job_id,cell_id)
);
INSERT INTO rockdev.dgt_acquisition_origins SELECT acquisition_job_id,id,plan_id,cell_x,cell_y
 FROM rockdev.national_acquisition_cells WHERE acquisition_job_id IS NOT NULL;
CREATE FUNCTION rockdev.dgt_record_acquisition_origin() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.acquisition_job_id IS NOT NULL THEN
  INSERT INTO rockdev.dgt_acquisition_origins VALUES(NEW.acquisition_job_id,NEW.id,NEW.plan_id,NEW.cell_x,NEW.cell_y) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER dgt_acquisition_origin AFTER INSERT OR UPDATE OF acquisition_job_id ON rockdev.national_acquisition_cells
 FOR EACH ROW EXECUTE FUNCTION rockdev.dgt_record_acquisition_origin();

CREATE FUNCTION rockdev.dgt_claim_live(claim_uuid uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_claims c WHERE c.id=claim_uuid
  AND NOT EXISTS(SELECT 1 FROM rockdev.dgt_claim_outcomes ended WHERE ended.claim_id=c.id)
  AND greatest(c.lease_expires_at,coalesce((SELECT max(h.lease_expires_at)
    FROM rockdev.dgt_acquisition_claim_heartbeats h WHERE h.claim_id=c.id),c.lease_expires_at))>now())
$$;

-- Every current request, including later and individually paused requests,
-- owns its inputs. A download frontier is an admission limit, not retention.
CREATE FUNCTION rockdev.dgt_acquisition_needed(job_uuid uuid,ordinal integer DEFAULT NULL) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT job_uuid IS NOT NULL AND (NOT EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_origins a WHERE a.job_id=job_uuid)
 OR EXISTS(
  SELECT 1 FROM rockdev.dgt_acquisition_origins a
  JOIN rockdev.national_acquisition_plans p ON p.id=a.plan_id
  JOIN rockdev.discovery_processing_policy policy ON policy.singleton
  WHERE a.job_id=job_uuid
   AND coalesce(p.configuration->>'engine','RASTER_V1')=policy.engine
   AND (EXISTS(SELECT 1 FROM rockdev.scanning_selections s
     JOIN rockdev.scanning_selection_batches link ON link.selection_id=s.id AND link.active
     JOIN rockdev.scanning_manual_batches b ON b.id=link.batch_id AND b.inputs->>'acquisitionPlanId'=a.plan_id::text
     JOIN rockdev.scanning_selection_cells m ON m.selection_id=s.id
     LEFT JOIN rockdev.scanning_manual_cells prepared ON prepared.request_id=b.id AND prepared.cell_x=m.cell_x AND prepared.cell_y=m.cell_y
     WHERE s.state IN('QUEUED','PAUSED') AND coalesce(prepared.state,'PENDING') IN('PENDING','BLOCKED')
      AND NOT coalesce((prepared.mask->>'fullyExcluded')::boolean,false)
      AND a.cell_x*8000<(m.cell_x+1)*512+256 AND (a.cell_x+1)*8000>m.cell_x*512-256
      AND a.cell_y*8000<(m.cell_y+1)*512+256 AND (a.cell_y+1)*8000>m.cell_y*512-256
      AND (ordinal IS NULL OR EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_jobs j
       JOIN rockdev.dgt_acquisition_inventory i ON i.preview_id=j.preview_id AND i.ordinal=$2
       WHERE j.id=job_uuid AND ST_Intersects(i.footprint,ST_Transform(ST_Segmentize(
        ST_MakeEnvelope(m.cell_x*512-256,m.cell_y*512-256,(m.cell_x+1)*512+256,(m.cell_y+1)*512+256,3763),64),4326)))))
    OR rockdev.discovery_automatic_scanning() AND EXISTS(SELECT 1 FROM rockdev.scanning_control c
     JOIN rockdev.scanning_plan_revisions r ON r.revision=c.revision
     WHERE c.execution_id IS NOT NULL AND r.inputs->>'acquisitionPlanId'=a.plan_id::text))))
$$;

CREATE FUNCTION rockdev.scanning_job_has_consumer(j rockdev.discovery_jobs) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT j.kind<>'SCAN' OR j.payload#>>'{configuration,humanFindBoulderId}' IS NOT NULL
 OR rockdev.discovery_automatic_scanning() OR EXISTS(
  SELECT 1 FROM rockdev.scanning_selections s
  JOIN rockdev.scanning_selection_batches link ON link.selection_id=s.id AND link.active
  JOIN rockdev.scanning_manual_batches b ON b.id=link.batch_id
  JOIN rockdev.scanning_selection_cells m ON m.selection_id=s.id
  LEFT JOIN rockdev.scanning_manual_cells prepared ON prepared.request_id=b.id AND prepared.cell_x=m.cell_x AND prepared.cell_y=m.cell_y
  JOIN rockdev.discovery_scan_revision_bindings revision ON revision.job_id=j.id
  WHERE s.state IN('QUEUED','PAUSED')
   AND rockdev.scanning_source_selected(coalesce(j.payload->'terrain',j.payload->'imagery')->>'sourceManifestSha256',b.inputs)
   AND (NOT link.prepared OR rockdev.scanning_payload_compatible(j.payload,b.inputs,prepared.mask)) AND b.inputs#>>'{configuration,scannerRevision}'=revision.revision_id
   AND m.cell_x=floor((coalesce(j.payload->'terrain',j.payload->'imagery')#>>'{cell,bounds,0}')::float/512)::int
   AND m.cell_y=floor((coalesce(j.payload->'terrain',j.payload->'imagery')#>>'{cell,bounds,1}')::float/512)::int)
$$;

CREATE FUNCTION rockdev.dgt_retired_staging_safe(job_uuid uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements r WHERE r.kind='ACQUISITION' AND r.job_id=job_uuid)
 AND NOT rockdev.dgt_acquisition_needed(job_uuid)
 AND NOT EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_claims c WHERE c.job_id=job_uuid AND rockdev.dgt_claim_live(c.id))
 AND NOT EXISTS(SELECT 1 FROM rockdev.national_raw_cache raw WHERE raw.acquisition_job_id=job_uuid AND raw.lease_until>now())
 AND NOT EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_item_validation_evidence v
  JOIN rockdev.national_raw_holds h ON h.sha256=v.content_sha256
  WHERE v.job_id=job_uuid AND h.released_at IS NULL AND (h.expires_at IS NULL OR h.expires_at>now()))
$$;

-- A checkpoint closes the lease permanently, even if its expiry is in future.
CREATE FUNCTION rockdev.dgt_live_claim_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:dgt:lifecycle:'||NEW.job_id,0));
 IF NOT rockdev.dgt_claim_live(NEW.claim_id) OR EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements r
   WHERE r.kind='ACQUISITION' AND r.job_id=NEW.job_id) THEN
  RAISE EXCEPTION 'acquisition claim ended' USING ERRCODE='55000';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER dgt_claim_heartbeat_live BEFORE INSERT ON rockdev.dgt_acquisition_claim_heartbeats
 FOR EACH ROW EXECUTE FUNCTION rockdev.dgt_live_claim_guard();

DO $$ DECLARE relation text;role text;BEGIN
 FOREACH relation IN ARRAY ARRAY['scanning_work_retirements','dgt_claim_outcomes','dgt_acquisition_origins','scanning_claim_requests','scanning_raw_claim_requests'] LOOP
  EXECUTE format('CREATE TRIGGER immutable_row BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change()',relation);
  EXECUTE format('CREATE TRIGGER immutable_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change()',relation);
 END LOOP;
 FOREACH role IN ARRAY ARRAY['rockdev_api','rockdev_operator'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role) THEN
   EXECUTE format('GRANT SELECT,INSERT ON rockdev.scanning_work_retirements,rockdev.dgt_claim_outcomes,rockdev.dgt_acquisition_origins,rockdev.scanning_claim_requests,rockdev.scanning_raw_claim_requests TO %I',role);
   EXECUTE format('GRANT SELECT,INSERT,UPDATE ON rockdev.scanning_lifecycle_sweeps,rockdev.dgt_staging_purge_leases TO %I',role);
   EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.dgt_claim_live(uuid),rockdev.dgt_acquisition_needed(uuid,integer),rockdev.scanning_job_has_consumer(rockdev.discovery_jobs),rockdev.dgt_retired_staging_safe(uuid) TO %I',role);
  END IF;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION rockdev.dgt_claim_live(uuid),rockdev.dgt_acquisition_needed(uuid,integer),rockdev.scanning_job_has_consumer(rockdev.discovery_jobs),rockdev.dgt_retired_staging_safe(uuid),rockdev.dgt_live_claim_guard() FROM PUBLIC;

ALTER TABLE rockdev.national_raw_events DROP CONSTRAINT national_raw_events_event_check;
ALTER TABLE rockdev.national_raw_events ADD CHECK(event IN
 ('REGISTERED','EVICTION_AUTHORIZED','REMOVED','REACQUISITION_REQUESTED','REACQUIRED','RETRY','REACQUISITION_RETIRED'));
