-- The national scanner's stored cells are keyed on one metric grid. Which grid that is belongs to the regional
-- configuration the scanner serves; it used to be written into the selection queries. This row is where the
-- selection reads it from. An installation without a row has no scanner grid until a regional configuration binds one.
CREATE TABLE rockdev.regional_scanner_bindings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  region_id text NOT NULL CHECK (region_id ~ '^[a-z][a-z0-9-]{1,62}$'),
  configuration_revision text CHECK (configuration_revision IS NULL OR length(configuration_revision) BETWEEN 1 AND 80),
  crs text NOT NULL CHECK (crs ~ '^EPSG:[0-9]{4,6}$'),
  srid integer NOT NULL,
  cell_size_metres integer NOT NULL CHECK (cell_size_metres BETWEEN 16 AND 100000),
  acquisition_cell_metres integer NOT NULL CHECK (acquisition_cell_metres >= cell_size_metres AND acquisition_cell_metres <= 1000000),
  territory text NOT NULL CHECK (territory ~ '^[A-Z][A-Z0-9_]{1,62}$'),
  survey_name text NOT NULL CHECK (length(survey_name) BETWEEN 1 AND 120),
  origin text NOT NULL CHECK (origin IN ('EXISTING_CELLS','REGIONAL_CONFIGURATION')),
  bound_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (crs = 'EPSG:' || srid)
);
-- Stored cells mean nothing on another grid: once any exist, the grid they were made on stays.
CREATE FUNCTION rockdev.keep_regional_scanner_grid() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' OR NEW.srid<>OLD.srid OR NEW.cell_size_metres<>OLD.cell_size_metres OR NEW.acquisition_cell_metres<>OLD.acquisition_cell_metres THEN
    IF EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells) OR EXISTS(SELECT 1 FROM rockdev.scanning_manual_cells) THEN
      RAISE EXCEPTION 'The scanner grid cannot change while scanned cells exist' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER regional_scanner_grid_kept BEFORE UPDATE OR DELETE ON rockdev.regional_scanner_bindings
 FOR EACH ROW EXECUTE FUNCTION rockdev.keep_regional_scanner_grid();
-- The DGT integration's own tables are typed for one coordinate system and were always cut into the same cells. Where
-- that integration is in use (it has a reviewed boundary) and nothing is bound yet, its grid is bound, so an
-- installation that already scanned keeps the grid its cells were made on whether or not a regional configuration has
-- been installed. A regional configuration that names this scanner then records itself against the same grid. A new
-- installation elsewhere has no reviewed boundary and gets no row.
CREATE FUNCTION rockdev.bind_existing_scanner_grid() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE storage integer;
BEGIN
  SELECT srid INTO storage FROM public.geometry_columns
   WHERE f_table_schema='rockdev' AND f_table_name='scanning_mainland_fragments' AND f_geometry_column='geometry';
  IF storage IS NOT NULL AND storage>0 THEN
    INSERT INTO rockdev.regional_scanner_bindings(region_id,crs,srid,cell_size_metres,acquisition_cell_metres,territory,survey_name,origin)
    VALUES('portugal','EPSG:'||storage,storage,512,8000,'MAINLAND','mainland Portugal','EXISTING_CELLS') ON CONFLICT(singleton) DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION rockdev.bind_existing_scanner_grid() FROM PUBLIC;
CREATE TRIGGER dgt_boundary_binds_scanner_grid AFTER INSERT ON rockdev.dgt_reviewed_mainland_boundaries
 FOR EACH STATEMENT EXECUTE FUNCTION rockdev.bind_existing_scanner_grid();
INSERT INTO rockdev.regional_scanner_bindings(region_id,crs,srid,cell_size_metres,acquisition_cell_metres,territory,survey_name,origin)
SELECT 'portugal','EPSG:'||g.srid,g.srid,512,8000,'MAINLAND','mainland Portugal','EXISTING_CELLS' FROM public.geometry_columns g
WHERE g.f_table_schema='rockdev' AND g.f_table_name='scanning_mainland_fragments' AND g.f_geometry_column='geometry' AND g.srid>0
  AND (EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells) OR EXISTS(SELECT 1 FROM rockdev.scanning_manual_cells)
   OR EXISTS(SELECT 1 FROM rockdev.dgt_reviewed_mainland_boundaries));
DO $$ DECLARE role text; BEGIN
  FOREACH role IN ARRAY ARRAY['rockdev_api','rockdev_operator'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role) THEN
      EXECUTE format('GRANT SELECT,INSERT,UPDATE ON rockdev.regional_scanner_bindings TO %I',role);
    END IF;
  END LOOP;
END $$;
