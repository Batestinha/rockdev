-- Freeze a complete mainland grid from the selected reviewed boundary. The old
-- priority grid can be only partly seeded and is not evidence of national extent.
CREATE TABLE rockdev.scanning_mainland_cells (
 boundary_id uuid NOT NULL REFERENCES rockdev.dgt_reviewed_mainland_boundaries(id),cell_x integer NOT NULL,cell_y integer NOT NULL,
 PRIMARY KEY(boundary_id,cell_x,cell_y)
);
CREATE TABLE rockdev.scanning_mainland_grid_snapshots (
 boundary_id uuid PRIMARY KEY REFERENCES rockdev.dgt_reviewed_mainland_boundaries(id),cells integer NOT NULL,
 recipe text NOT NULL DEFAULT 'native-3763-512m-positive-land-v1',created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION rockdev.scanning_capture_mainland_grid(boundary uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE frame public.geometry;captured integer;
BEGIN
 SELECT public.ST_SetSRID(public.ST_Extent(geometry)::public.geometry,3763) INTO frame
   FROM rockdev.scanning_mainland_fragments WHERE boundary_id=$1;
 IF frame IS NULL OR ceil((public.ST_XMax(frame)-public.ST_XMin(frame))/512)*ceil((public.ST_YMax(frame)-public.ST_YMin(frame))/512)>2000000 THEN
   RAISE EXCEPTION 'Reviewed mainland grid exceeds its bounded extent';END IF;
 INSERT INTO rockdev.scanning_mainland_cells(boundary_id,cell_x,cell_y)
 SELECT $1,g.i,g.j FROM public.ST_SquareGrid(512,frame) g WHERE EXISTS(
   SELECT 1 FROM rockdev.scanning_mainland_fragments f WHERE f.boundary_id=$1 AND f.geometry && g.geom
     -- Ignore sub-millimetre overlay roundoff at a shared cell edge, without
     -- expanding any boundary over an actual gap.
     AND (public.ST_Covers(f.geometry,g.geom) OR public.ST_Area(public.ST_Intersection(f.geometry,g.geom))>0.001));
 GET DIAGNOSTICS captured=ROW_COUNT;
 INSERT INTO rockdev.scanning_mainland_grid_snapshots(boundary_id,cells) VALUES($1,captured);
END $$;
CREATE FUNCTION rockdev.scanning_capture_mainland_grid_trigger() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN PERFORM rockdev.scanning_capture_mainland_grid(NEW.id);RETURN NEW;END $$;
-- Alphabetical trigger order places this after scanning_cache_native_mainland.
CREATE TRIGGER scanning_capture_mainland_grid AFTER INSERT ON rockdev.dgt_reviewed_mainland_boundaries
 FOR EACH ROW EXECUTE FUNCTION rockdev.scanning_capture_mainland_grid_trigger();
SELECT rockdev.scanning_capture_mainland_grid(id) FROM rockdev.dgt_reviewed_mainland_boundaries;
DO $$ DECLARE t text;BEGIN
 FOREACH t IN ARRAY ARRAY['scanning_mainland_cells','scanning_mainland_grid_snapshots'] LOOP
  EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_immutable',t);
  EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record()',t||'_no_truncate',t);
  EXECUTE format('REVOKE ALL ON rockdev.%I FROM PUBLIC',t);
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN EXECUTE format('GRANT SELECT ON rockdev.%I TO rockdev_api',t);END IF;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION rockdev.scanning_capture_mainland_grid(uuid),rockdev.scanning_capture_mainland_grid_trigger() FROM PUBLIC;
