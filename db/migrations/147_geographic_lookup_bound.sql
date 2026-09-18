-- The control relation has exactly one row. A scalar plan ID makes every grid
-- lookup use its complete primary key even before autovacuum has collected
-- statistics (notably after an import or restore). The former join could scan
-- the entire national grid for each queued job and exhaust the pending probe.
CREATE OR REPLACE FUNCTION rockdev.discovery_geographic_cell_order(x integer,y integer) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT coalesce((SELECT jsonb_build_object('planId',g.plan_id,'phase',g.phase,'band',g.distance_band,'regions',g.regions)
    FROM rockdev.discovery_geographic_cells g
    WHERE g.plan_id=(SELECT plan_id FROM rockdev.discovery_geographic_control WHERE singleton)
      AND g.cell_x=x AND g.cell_y=y),
    CASE WHEN (SELECT plan_id IS NOT NULL FROM rockdev.discovery_geographic_control WHERE singleton)
      THEN '{"phase":2,"band":999999,"regions":[]}'::jsonb ELSE '{"phase":0,"band":0,"regions":[]}'::jsonb END)
$$;
CREATE OR REPLACE FUNCTION rockdev.discovery_geographic_acquisition_order(a rockdev.national_acquisition_cells) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT coalesce((SELECT decision->'geographic' FROM rockdev.discovery_priority_acquisition_cells c
    WHERE c.acquisition_cell_id=a.id AND c.decision->'geographic' ? 'planId'
    ORDER BY (decision->'geographic'->>'phase')::int,(decision->'geographic'->>'band')::int LIMIT 1),
    (SELECT ordering FROM rockdev.discovery_geographic_acquisitions g
    WHERE g.plan_id=(SELECT plan_id FROM rockdev.discovery_geographic_control WHERE singleton)
      AND g.cell_x=a.cell_x AND g.cell_y=a.cell_y),
    rockdev.discovery_geographic_cell_order(4001,4001))
$$;
