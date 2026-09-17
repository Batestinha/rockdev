-- Geography is a separate ordering tier, below explicit manual requests and
-- above automatic rule scores. Imported plans cover the reviewed mainland grid.
CREATE TABLE rockdev.discovery_geographic_plans (
  id uuid PRIMARY KEY,sha256 text NOT NULL UNIQUE CHECK(sha256 ~ '^[a-f0-9]{64}$'),
  metadata jsonb NOT NULL,actor_user_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE rockdev.discovery_geographic_cells (
  plan_id uuid NOT NULL REFERENCES rockdev.discovery_geographic_plans(id),
  cell_x integer NOT NULL,cell_y integer NOT NULL,phase smallint NOT NULL CHECK(phase BETWEEN 0 AND 2),
  distance_band integer NOT NULL CHECK(distance_band>=0),regions text[] NOT NULL,
  PRIMARY KEY(plan_id,cell_x,cell_y),CHECK(phase=2 OR distance_band=0)
);
CREATE TABLE rockdev.discovery_geographic_acquisitions (
  plan_id uuid NOT NULL REFERENCES rockdev.discovery_geographic_plans(id),
  cell_x integer NOT NULL,cell_y integer NOT NULL,ordering jsonb NOT NULL,
  PRIMARY KEY(plan_id,cell_x,cell_y)
);
CREATE TABLE rockdev.discovery_geographic_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),plan_id uuid REFERENCES rockdev.discovery_geographic_plans(id)
);
INSERT INTO rockdev.discovery_geographic_control(singleton) VALUES(true);
CREATE FUNCTION rockdev.discovery_geographic_cell_order(x integer,y integer) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT coalesce((SELECT jsonb_build_object('planId',g.plan_id,'phase',g.phase,'band',g.distance_band,'regions',g.regions)
    FROM rockdev.discovery_geographic_cells g JOIN rockdev.discovery_geographic_control p USING(plan_id)
    WHERE g.cell_x=x AND g.cell_y=y),CASE WHEN EXISTS(SELECT 1 FROM rockdev.discovery_geographic_control WHERE plan_id IS NOT NULL) THEN '{"phase":2,"band":999999,"regions":[]}'::jsonb ELSE '{"phase":0,"band":0,"regions":[]}'::jsonb END)
$$;
CREATE FUNCTION rockdev.discovery_geographic_acquisition_order(a rockdev.national_acquisition_cells) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT coalesce((SELECT decision->'geographic' FROM rockdev.discovery_priority_acquisition_cells c
    WHERE c.acquisition_cell_id=a.id AND c.decision->'geographic' ? 'planId'
    ORDER BY (decision->'geographic'->>'phase')::int,(decision->'geographic'->>'band')::int LIMIT 1),
    (SELECT ordering FROM rockdev.discovery_geographic_acquisitions g
    JOIN rockdev.discovery_geographic_control p USING(plan_id) WHERE g.cell_x=a.cell_x AND g.cell_y=a.cell_y),
    rockdev.discovery_geographic_cell_order(4001,4001))
$$;
CREATE FUNCTION rockdev.discovery_geographic_job_order(j rockdev.discovery_jobs) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
DECLARE d jsonb; parent rockdev.discovery_jobs; core jsonb;
BEGIN
  SELECT decision->'geographic' INTO d FROM rockdev.discovery_priority_job_decisions WHERE job_id=j.id;
  IF d IS NOT NULL AND d ? 'planId' THEN RETURN d; END IF;
  IF j.kind='PUBLISH_MAP_LAYERS' THEN
    SELECT * INTO parent FROM rockdev.discovery_jobs WHERE id=(j.payload->>'scanJobId')::uuid;
    RETURN rockdev.discovery_geographic_job_order(parent);
  ELSIF j.kind='REGISTER_SOURCE' THEN
    SELECT rockdev.discovery_geographic_acquisition_order(a) INTO d FROM rockdev.national_acquisition_cells a WHERE a.id::text=j.payload->>'cellId';
  ELSIF j.kind='SCAN' AND j.territory='MAINLAND' THEN
    core:=coalesce(j.payload->'terrain',j.payload->'imagery');
    SELECT c.decision->'geographic' INTO d FROM rockdev.discovery_priority_acquisition_cells c
      JOIN rockdev.discovery_source_acquisitions a ON a.cell_id=c.acquisition_cell_id
      WHERE a.manifest_sha256=core->>'sourceManifestSha256' AND c.cell_x=floor((core->'cell'->'bounds'->>0)::float/512)::int
        AND c.cell_y=floor((core->'cell'->'bounds'->>1)::float/512)::int LIMIT 1;
    IF d IS NULL OR NOT (d ? 'planId') THEN
    d:=rockdev.discovery_geographic_cell_order(floor((core->'cell'->'bounds'->>0)::float/512)::int,floor((core->'cell'->'bounds'->>1)::float/512)::int);
    END IF;
  END IF;
  RETURN coalesce(d,rockdev.discovery_geographic_cell_order(4001,4001));
END $$;
-- Admit one earlier geographic area ahead of a lower-priority scan backlog.
-- Existing acquisition/registration limits still cap downloads. Once that area
-- supplies eligible work at this frontier, ordinary backlog limits apply again.
CREATE FUNCTION rockdev.discovery_acquisition_advances_geography(a rockdev.national_acquisition_cells) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT EXISTS(SELECT 1 FROM rockdev.discovery_geographic_control WHERE plan_id IS NOT NULL)
    AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_jobs j
      WHERE j.territory='MAINLAND' AND j.kind IN ('SCAN','REGISTER_SOURCE','PUBLISH_MAP_LAYERS')
        AND j.state IN ('QUEUED','RUNNING') AND (j.state='RUNNING' OR j.retry_after<=clock_timestamp())
        AND (rockdev.discovery_manual_job(j) OR
          ((rockdev.discovery_geographic_job_order(j)->>'phase')::int,(rockdev.discovery_geographic_job_order(j)->>'band')::int)
          <= ((rockdev.discovery_geographic_acquisition_order(a)->>'phase')::int,(rockdev.discovery_geographic_acquisition_order(a)->>'band')::int)))
$$;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['discovery_geographic_plans','discovery_geographic_cells','discovery_geographic_acquisitions'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_immutable',t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_no_truncate',t);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.discovery_geographic_plans,rockdev.discovery_geographic_cells,rockdev.discovery_geographic_acquisitions TO rockdev_api;
    GRANT SELECT,UPDATE ON rockdev.discovery_geographic_control TO rockdev_api;
    GRANT EXECUTE ON FUNCTION rockdev.discovery_geographic_cell_order(integer,integer),rockdev.discovery_geographic_acquisition_order(rockdev.national_acquisition_cells),rockdev.discovery_geographic_job_order(rockdev.discovery_jobs),rockdev.discovery_acquisition_advances_geography(rockdev.national_acquisition_cells) TO rockdev_api;
  END IF;
END $$;
REVOKE ALL ON FUNCTION rockdev.discovery_geographic_cell_order(integer,integer),rockdev.discovery_geographic_acquisition_order(rockdev.national_acquisition_cells),rockdev.discovery_geographic_job_order(rockdev.discovery_jobs),rockdev.discovery_acquisition_advances_geography(rockdev.national_acquisition_cells) FROM PUBLIC;
