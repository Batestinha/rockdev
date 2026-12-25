-- Progressive exploration: an area lead holds many discoveries, and searched ground is recorded, never inferred.
--
-- Additive. opportunity_consumptions keeps every receipt it has; nothing in it is changed or removed.
--   opportunity_outcomes       what holds for an object now: closed by a find or completed, busted, or open again.
--                              The opportunity map reads it where it used to read the receipts directly.
--   area_discoveries           a place found inside an area that stays open (no consumption is written for it).
--   lead_searched_patches      ground a person recorded as searched: a drawn patch, or the whole area.
--   lead_reopen_first_finds()  opens again, once, every area that only its first find had closed.

-- 1. The outcome in force. NULL means open again; the row is kept so readers see that something changed.
CREATE TABLE rockdev.opportunity_outcomes (
  object_id uuid PRIMARY KEY REFERENCES rockdev.discovery_objects(id),
  outcome text CHECK(outcome IN ('SUCCEEDED','BUSTED')),
  basis text NOT NULL CHECK(basis IN ('CONSUMPTION','LEAD_RESOLUTION')),
  receipt_id uuid,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX opportunity_outcomes_time ON rockdev.opportunity_outcomes(decided_at DESC);
INSERT INTO rockdev.opportunity_outcomes(object_id,outcome,basis,decided_at)
SELECT object_id,outcome,'CONSUMPTION',consumed_at FROM rockdev.opportunity_consumptions;

CREATE FUNCTION rockdev.opportunity_outcome_from_consumption() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog AS $$
BEGIN
  -- A receipt decides an object nothing has decided yet, or one that was opened again.
  INSERT INTO rockdev.opportunity_outcomes(object_id,outcome,basis,decided_at) VALUES(NEW.object_id,NEW.outcome,'CONSUMPTION',clock_timestamp())
  ON CONFLICT(object_id) DO UPDATE SET outcome=EXCLUDED.outcome,basis=EXCLUDED.basis,receipt_id=NULL,decided_at=EXCLUDED.decided_at
    WHERE rockdev.opportunity_outcomes.outcome IS NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER opportunity_outcome AFTER INSERT ON rockdev.opportunity_consumptions
  FOR EACH ROW EXECUTE FUNCTION rockdev.opportunity_outcome_from_consumption();

-- Completing, busting and reopening are recorded on the lead. They decide every object the lead stands for.
CREATE FUNCTION rockdev.opportunity_outcome_from_resolution() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog AS $$
BEGIN
  INSERT INTO rockdev.opportunity_outcomes(object_id,outcome,basis,receipt_id,decided_at)
  SELECT l.legacy_object_id,CASE NEW.resolution WHEN 'COMPLETED' THEN 'SUCCEEDED' WHEN 'BUSTED' THEN 'BUSTED' END,'LEAD_RESOLUTION',NEW.id,clock_timestamp()
  FROM rockdev.lead_family(ARRAY[NEW.lead_id]) f JOIN rockdev.leads l ON l.id=f.member_id WHERE l.legacy_object_id IS NOT NULL
  ON CONFLICT(object_id) DO UPDATE SET outcome=EXCLUDED.outcome,basis=EXCLUDED.basis,receipt_id=EXCLUDED.receipt_id,decided_at=EXCLUDED.decided_at;
  RETURN NULL;
END $$;
CREATE TRIGGER opportunity_outcome AFTER INSERT ON rockdev.lead_resolutions
  FOR EACH ROW WHEN (NEW.resolution IN ('OPEN','COMPLETED','BUSTED')
    AND (NEW.basis IN ('REOPENED','PROGRESSIVE_REOPEN') OR (NEW.basis='EXPLICIT' AND NEW.source_table IS NULL)))
  EXECUTE FUNCTION rockdev.opportunity_outcome_from_resolution();
REVOKE ALL ON FUNCTION rockdev.opportunity_outcome_from_consumption(),rockdev.opportunity_outcome_from_resolution() FROM PUBLIC;

-- 2. A find inside an area that stays open. Also the outbox that hands the place its discovery origin.
CREATE TABLE rockdev.area_discoveries (
  object_id uuid NOT NULL REFERENCES rockdev.discovery_objects(id),
  place_id text NOT NULL,
  place_kind text NOT NULL CHECK(place_kind IN ('BOULDER','CLIFF')),
  candidate_id uuid NOT NULL REFERENCES rockdev.discovery_candidates(id),
  origin jsonb NOT NULL,
  evidence jsonb NOT NULL,
  discovered_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivered_at timestamptz,
  PRIMARY KEY(object_id,place_id)
);
CREATE INDEX area_discoveries_place ON rockdev.area_discoveries(place_id);
CREATE INDEX area_discoveries_pending ON rockdev.area_discoveries(object_id) WHERE delivered_at IS NULL;
CREATE FUNCTION rockdev.area_discovery_delivery_only() RETURNS trigger LANGUAGE plpgsql SET search_path TO pg_catalog AS $$
BEGIN
  IF TG_OP='UPDATE' AND (to_jsonb(NEW)-'delivered_at')=(to_jsonb(OLD)-'delivered_at') AND OLD.delivered_at IS NULL THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'A recorded discovery is kept as it was recorded' USING ERRCODE='integrity_constraint_violation';
END $$;
CREATE TRIGGER area_discoveries_kept BEFORE UPDATE OR DELETE ON rockdev.area_discoveries
  FOR EACH ROW EXECUTE FUNCTION rockdev.area_discovery_delivery_only();
CREATE TRIGGER area_discoveries_no_truncate BEFORE TRUNCATE ON rockdev.area_discoveries
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER lead_projection_queue AFTER INSERT ON rockdev.area_discoveries REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.lead_queue_changed_objects();

-- 3. Searched ground. A patch is a statement by a person about ground they looked at; nothing else writes here.
CREATE TABLE rockdev.lead_searched_patches (
  id uuid PRIMARY KEY,
  lead_id uuid NOT NULL REFERENCES rockdev.leads(id),
  whole boolean NOT NULL,
  geometry geometry(MultiPolygon,4326) CHECK(geometry IS NULL OR ST_IsValid(geometry)),
  actor_id text NOT NULL,
  searched_at timestamptz NOT NULL,
  -- The lead and its exploration as they stood when the patch was recorded.
  lead_revision integer NOT NULL CHECK(lead_revision>0),
  exploration_revision integer NOT NULL CHECK(exploration_revision>0),
  note text NOT NULL DEFAULT '',
  mutation_id uuid NOT NULL UNIQUE,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(whole=(geometry IS NULL))
);
CREATE INDEX lead_searched_patches_lead ON rockdev.lead_searched_patches(lead_id,recorded_at,id);
CREATE INDEX lead_searched_patches_geometry ON rockdev.lead_searched_patches USING gist(geometry) WHERE geometry IS NOT NULL;
CREATE TABLE rockdev.lead_searched_withdrawals (
  patch_id uuid PRIMARY KEY REFERENCES rockdev.lead_searched_patches(id),
  reason text NOT NULL DEFAULT '',
  actor_id text NOT NULL,
  mutation_id uuid NOT NULL UNIQUE,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DO $$ DECLARE name text; BEGIN
  FOREACH name IN ARRAY ARRAY['lead_searched_patches','lead_searched_withdrawals'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',name||'_immutable',name);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',name||'_no_truncate',name);
  END LOOP;
END $$;

-- NULL is "nobody recorded any searched ground", never zero. A find says nothing about ground looked at.
ALTER TABLE rockdev.leads
  ADD COLUMN searched_share double precision CHECK(searched_share BETWEEN 0 AND 1),
  ADD COLUMN searched_square_metres double precision CHECK(searched_square_metres>=0),
  ADD COLUMN searched_patches integer NOT NULL DEFAULT 0 CHECK(searched_patches>=0),
  ADD COLUMN exploration_revision integer NOT NULL DEFAULT 1 CHECK(exploration_revision>0);

-- The searched share is the union of the patches in force, clipped to the lead's shape as it stands now: overlapping
-- patches count once and a hole of the shape never counts. Returns how many leads changed.
CREATE FUNCTION rockdev.lead_refresh_exploration(p_leads uuid[]) RETURNS integer LANGUAGE plpgsql SET search_path TO pg_catalog,public AS $$
DECLARE changed integer;
BEGIN
  WITH family AS MATERIALIZED (SELECT lead_id,member_id FROM rockdev.lead_family(p_leads)),
  patches AS (
    SELECT f.lead_id,count(*)::int patches,bool_or(p.whole) whole,ST_Union(p.geometry) FILTER(WHERE p.geometry IS NOT NULL) searched
    FROM family f JOIN rockdev.lead_searched_patches p ON p.lead_id=f.member_id
    WHERE NOT EXISTS(SELECT 1 FROM rockdev.lead_searched_withdrawals w WHERE w.patch_id=p.id)
    GROUP BY f.lead_id
  ), reopened AS (
    SELECT f.lead_id,count(*)::int times FROM family f JOIN rockdev.lead_resolutions r ON r.lead_id=f.member_id
    WHERE r.basis IN ('REOPENED','PROGRESSIVE_REOPEN') GROUP BY f.lead_id
  ), shaped AS (
    SELECT l.id,coalesce(p.patches,0) patches,1+coalesce(r.times,0) exploration_revision,
      CASE WHEN GeometryType(l.geometry)<>'POINT' THEN ST_Area(l.geometry::geography) END area,
      CASE WHEN GeometryType(l.geometry)='POINT' OR p.patches IS NULL THEN NULL
        WHEN p.whole THEN ST_Area(l.geometry::geography)
        ELSE ST_Area(ST_CollectionExtract(ST_Intersection(ST_MakeValid(p.searched),l.geometry),3)::geography) END searched
    FROM rockdev.leads l LEFT JOIN patches p ON p.lead_id=l.id LEFT JOIN reopened r ON r.lead_id=l.id
    WHERE l.id=ANY(p_leads)
  ), measured AS (
    -- least() skips a NULL, and unknown must stay unknown.
    SELECT id,patches,exploration_revision,CASE WHEN searched IS NOT NULL THEN least(searched,area) END searched,
      CASE WHEN searched IS NULL OR area IS NULL OR area<=0 THEN NULL ELSE least(1,greatest(0,searched/area)) END share
    FROM shaped
  )
  UPDATE rockdev.leads lead SET searched_patches=m.patches,searched_square_metres=m.searched,searched_share=m.share,
    exploration_revision=m.exploration_revision,revision=lead.revision+1,updated_at=clock_timestamp()
  FROM measured m WHERE lead.id=m.id AND (lead.searched_patches,lead.exploration_revision,round(lead.searched_square_metres::numeric,2))
    IS DISTINCT FROM (m.patches,m.exploration_revision,round(m.searched::numeric,2));
  GET DIAGNOSTICS changed=ROW_COUNT;
  RETURN changed;
END $$;

-- 4. Step one of the projection, for what this migration adds: the places found inside areas that stayed open.
CREATE FUNCTION rockdev.lead_project_exploration(p_objects uuid[]) RETURNS integer LANGUAGE plpgsql SET search_path TO pg_catalog,public AS $$
DECLARE added integer;
BEGIN
  INSERT INTO rockdev.lead_discoveries(lead_id,place_id,place_kind,origin,source,recorded_at)
  SELECT rockdev.lead_current(d.object_id),d.place_id,d.place_kind,d.origin,'area_discoveries',d.discovered_at
  FROM rockdev.area_discoveries d WHERE d.object_id=ANY(p_objects) AND EXISTS(SELECT 1 FROM rockdev.leads l WHERE l.id=d.object_id)
  ON CONFLICT(lead_id,place_id) DO NOTHING;
  GET DIAGNOSTICS added=ROW_COUNT;
  RETURN added;
END $$;

-- 5. Areas a first find closed are opened again, once each. The first-find receipt stays as it is; the new receipt
-- names it. Busted outcomes, direct confirmations and removed objects are not touched. The receipt's identity comes
-- from the object, so running this again adds nothing.
CREATE FUNCTION rockdev.lead_first_finds_to_reopen() RETURNS TABLE(object_id uuid,receipt_id uuid,lead_id uuid) LANGUAGE sql STABLE SET search_path TO pg_catalog AS $$
  SELECT c.object_id,r.id,rockdev.lead_current(c.object_id)
  FROM rockdev.opportunity_consumptions c
  JOIN rockdev.lead_resolutions r ON r.source_table='opportunity_consumptions' AND r.source_key=c.object_id::text
  WHERE c.outcome='SUCCEEDED' AND c.scope='AREA'
    AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_candidate_removals removed WHERE removed.object_id=c.object_id)
    AND NOT EXISTS(SELECT 1 FROM rockdev.lead_resolutions again WHERE again.source_table='progressive_reopen' AND again.source_key=c.object_id::text)
$$;
CREATE FUNCTION rockdev.lead_reopen_first_finds(p_limit integer) RETURNS uuid[] LANGUAGE plpgsql SET search_path TO pg_catalog,public AS $$
DECLARE reopened uuid[];
BEGIN
  WITH due AS MATERIALIZED (SELECT * FROM rockdev.lead_first_finds_to_reopen() ORDER BY object_id LIMIT greatest(p_limit,0)),
  written AS (
    INSERT INTO rockdev.lead_resolutions(id,lead_id,resolution,basis,actor_id,source_table,source_key,supersedes,detail)
    SELECT rockdev.lead_uuid('progressive-reopen:'||d.object_id::text),d.lead_id,'OPEN','PROGRESSIVE_REOPEN','service:rockdev.progressive-exploration',
      'progressive_reopen',d.object_id::text,d.receipt_id,
      jsonb_build_object('closedBy','FIRST_FIND','consumptionRequestId',c.request_id,'consumedAt',c.consumed_at,'firstPlaceId',c.place_id)
    FROM due d JOIN rockdev.opportunity_consumptions c ON c.object_id=d.object_id
    ON CONFLICT DO NOTHING RETURNING lead_id
  ) SELECT coalesce(array_agg(DISTINCT lead_id),'{}') INTO reopened FROM written;
  IF cardinality(reopened)>0 THEN
    PERFORM rockdev.lead_refresh(reopened);
    PERFORM rockdev.lead_refresh_exploration(reopened);
  END IF;
  -- The caller assesses these leads again.
  RETURN reopened;
END $$;

DO $$ DECLARE role text; BEGIN
  FOREACH role IN ARRAY ARRAY['rockdev_api','rockdev_operator'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role) THEN
      EXECUTE format('GRANT SELECT ON rockdev.opportunity_outcomes TO %I',role);
      EXECUTE format('GRANT SELECT,INSERT ON rockdev.area_discoveries,rockdev.lead_searched_patches,rockdev.lead_searched_withdrawals TO %I',role);
      EXECUTE format('GRANT UPDATE(delivered_at) ON rockdev.area_discoveries TO %I',role);
      EXECUTE format('GRANT EXECUTE ON FUNCTION rockdev.lead_refresh_exploration(uuid[]),rockdev.lead_project_exploration(uuid[]),
        rockdev.lead_first_finds_to_reopen(),rockdev.lead_reopen_first_finds(integer) TO %I',role);
    END IF;
  END LOOP;
END $$;
