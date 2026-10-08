-- A retained container identity must not discard the names of merged groups.
-- Keep components separate from the primary/editable name: punctuation and the
-- final conjunction are a presentation concern, not part of a proper name.
ALTER TABLE rockdev.development_place_containers
  ADD COLUMN name_components text[] NOT NULL DEFAULT '{}'
  CHECK (cardinality(name_components)<=10000 AND array_position(name_components,NULL) IS NULL);

CREATE FUNCTION rockdev.container_name_override() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  -- An explicit rename replaces the composed label. The reconciler changes the
  -- components together with the primary name, and records them in its event.
  IF NEW.name_components IS NOT DISTINCT FROM OLD.name_components THEN
    NEW.name_components:='{}';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER container_name_override BEFORE UPDATE OF name
  ON rockdev.development_place_containers FOR EACH ROW
  EXECUTE FUNCTION rockdev.container_name_override();
