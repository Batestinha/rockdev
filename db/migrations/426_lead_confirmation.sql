-- Leads confirmed or linked from Explore.
--
-- A person may confirm a single-object lead as a new climbing place, or say that it is a place the catalogue already
-- has. Leads that came from the detector or an import keep the writer they always had (the opportunity consumption);
-- leads people reported have no opportunity behind them, so their receipt is written here and the new place is told
-- where it came from through an outbox, like every other discovery origin.

-- 1. The opportunity map follows every decision recorded on the lead itself, also a link to a known place.
DROP TRIGGER opportunity_outcome ON rockdev.lead_resolutions;
CREATE OR REPLACE FUNCTION rockdev.opportunity_outcome_from_resolution() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog AS $$
BEGIN
  INSERT INTO rockdev.opportunity_outcomes(object_id,outcome,basis,receipt_id,decided_at)
  SELECT l.legacy_object_id,CASE NEW.resolution WHEN 'OPEN' THEN NULL WHEN 'BUSTED' THEN 'BUSTED' ELSE 'SUCCEEDED' END,'LEAD_RESOLUTION',NEW.id,clock_timestamp()
  FROM rockdev.lead_family(ARRAY[NEW.lead_id]) f JOIN rockdev.leads l ON l.id=f.member_id WHERE l.legacy_object_id IS NOT NULL
  ON CONFLICT(object_id) DO UPDATE SET outcome=EXCLUDED.outcome,basis=EXCLUDED.basis,receipt_id=EXCLUDED.receipt_id,decided_at=EXCLUDED.decided_at;
  RETURN NULL;
END $$;
CREATE TRIGGER opportunity_outcome AFTER INSERT ON rockdev.lead_resolutions
  FOR EACH ROW WHEN (NEW.basis IN ('REOPENED','PROGRESSIVE_REOPEN') OR (NEW.basis IN ('EXPLICIT','LINK','CONVERSION') AND NEW.source_table IS NULL))
  EXECUTE FUNCTION rockdev.opportunity_outcome_from_resolution();
REVOKE ALL ON FUNCTION rockdev.opportunity_outcome_from_resolution() FROM PUBLIC;

-- 2. The origin a confirmed lead hands to its new place. Written once; only its delivery is recorded afterwards.
CREATE TABLE rockdev.lead_origin_outbox (
  lead_id uuid NOT NULL REFERENCES rockdev.leads(id),
  place_id text NOT NULL,
  origin jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivered_at timestamptz,
  PRIMARY KEY(lead_id,place_id)
);
CREATE INDEX lead_origin_outbox_pending ON rockdev.lead_origin_outbox(lead_id) WHERE delivered_at IS NULL;
CREATE TRIGGER lead_origin_outbox_kept BEFORE UPDATE OR DELETE ON rockdev.lead_origin_outbox
  FOR EACH ROW EXECUTE FUNCTION rockdev.area_discovery_delivery_only();
CREATE TRIGGER lead_origin_outbox_no_truncate BEFORE TRUNCATE ON rockdev.lead_origin_outbox
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();

DO $$ DECLARE role text; BEGIN
  FOREACH role IN ARRAY ARRAY['rockdev_api','rockdev_operator'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role) THEN
      EXECUTE format('GRANT SELECT,INSERT ON rockdev.lead_origin_outbox TO %I',role);
      EXECUTE format('GRANT UPDATE(delivered_at) ON rockdev.lead_origin_outbox TO %I',role);
    END IF;
  END LOOP;
END $$;
