-- LiDAR pipeline health (2026-11-08). Canary cells are 512 m scan cells with many
-- precisely placed climbing boulders (or known lookalike terrain without any). A
-- scanner revision is judged by how many of those known boulders it finds there, so
-- a revision that finds nothing (as the 2026-10-14 revision did over Cabo Espichel)
-- is visible at once. Canary cells are never learning examples: a ranker that learnt
-- them would make the check meaningless.
CREATE INDEX IF NOT EXISTS discovery_scan_resolution_assessed
  ON rockdev.discovery_scan_resolutions USING gist (assessed) WHERE kind='SCAN';

CREATE TABLE rockdev.discovery_canary_cells (
  cell_x integer NOT NULL CHECK (cell_x BETWEEN -4000 AND 4000),
  cell_y integer NOT NULL CHECK (cell_y BETWEEN -4000 AND 4000),
  kind text NOT NULL CHECK (kind IN ('KNOWN_BOULDERS','NEGATIVE')),
  note text NOT NULL DEFAULT '' CHECK (length(note)<=500),
  chosen_by uuid,
  chosen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (cell_x,cell_y)
);
GRANT SELECT,INSERT,DELETE ON rockdev.discovery_canary_cells TO rockdev_api;
GRANT SELECT ON rockdev.discovery_canary_cells TO rockdev_operator;

-- Whether a point (EPSG:4326) falls in a canary cell of the national 512 m grid (EPSG:3763).
CREATE FUNCTION rockdev.discovery_in_canary_cell(location public.geometry) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT location IS NOT NULL AND EXISTS(SELECT 1 FROM rockdev.discovery_canary_cells c
    WHERE c.cell_x=floor(public.ST_X(public.ST_Transform(location,3763))/512)::int
      AND c.cell_y=floor(public.ST_Y(public.ST_Transform(location,3763))/512)::int)
$$;
GRANT EXECUTE ON FUNCTION rockdev.discovery_in_canary_cell(public.geometry) TO rockdev_api,rockdev_operator;
