-- A polygon that is valid in the retained WGS84 source can become invalid
-- after projection. Repair only the derived EPSG:3763 cache so the immutable
-- source geometry remains exact and ST_Subdivide cannot fail on ring noding.
CREATE OR REPLACE FUNCTION rockdev.scanning_cache_native_geology()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path=pg_catalog,public
AS $$
DECLARE
  projected public.geometry;
BEGIN
  projected:=public.ST_CollectionExtract(
    public.ST_MakeValid(public.ST_Transform(NEW.geometry,3763)),3
  );
  IF projected IS NULL OR public.ST_IsEmpty(projected) OR NOT public.ST_IsValid(projected) THEN
    RAISE EXCEPTION 'geology unit has no valid projected polygon area';
  END IF;
  INSERT INTO rockdev.scanning_geology_fragments
  SELECT NEW.snapshot_id,NEW.unit_id,ordinality::int,g
  FROM public.ST_Subdivide(projected,512) WITH ORDINALITY p(g,ordinality);
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION rockdev.scanning_cache_native_geology() FROM PUBLIC;
