-- Native source imports refer to the same owner records as hand-drawn topos.
-- Keep historical identifiers and receipts; the reference table stores no facts.
ALTER TABLE rockdev.source_topo_imports DROP CONSTRAINT source_topo_imports_boulder_id_fkey,
 ADD FOREIGN KEY(boulder_id) REFERENCES rockdev.climbing_media_bindings(id);
CREATE TABLE rockdev.climbing_problem_bindings(id text PRIMARY KEY,canonical_id text);
INSERT INTO rockdev.climbing_problem_bindings(id) SELECT id::text FROM rockdev.undrawn_problems;
INSERT INTO rockdev.climbing_problem_bindings(id,canonical_id)
 SELECT DISTINCT identity,core.id FROM rockdev.climbing_cache core
 CROSS JOIN LATERAL unnest(array_prepend(core.id,core.aliases)) identity WHERE core.record->>'kind'='PROBLEM'
 ON CONFLICT(id) DO UPDATE SET canonical_id=excluded.canonical_id;
ALTER TABLE rockdev.source_topo_import_lines DROP CONSTRAINT source_topo_import_lines_source_problem_id_fkey;
ALTER TABLE rockdev.source_topo_import_lines ALTER COLUMN source_problem_id TYPE text USING source_problem_id::text;
ALTER TABLE rockdev.source_topo_import_lines ADD FOREIGN KEY(source_problem_id) REFERENCES rockdev.climbing_problem_bindings(id);
CREATE INDEX climbing_source_references ON rockdev.climbing_cache USING gin((record->'sources') jsonb_path_ops);
CREATE FUNCTION rockdev.climbing_problem_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.record->>'kind'='PROBLEM' THEN
  INSERT INTO rockdev.climbing_problem_bindings(id,canonical_id)
   SELECT DISTINCT unnest(array_prepend(NEW.id,NEW.aliases)),NEW.id
   ON CONFLICT(id) DO UPDATE SET canonical_id=excluded.canonical_id;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER climbing_problem_binding AFTER INSERT OR UPDATE ON rockdev.climbing_cache
 FOR EACH ROW EXECUTE FUNCTION rockdev.climbing_problem_binding();
CREATE FUNCTION rockdev.legacy_problem_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured) THEN
  INSERT INTO rockdev.climbing_problem_bindings(id) VALUES(NEW.id::text) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER legacy_problem_binding AFTER INSERT ON rockdev.undrawn_problems
 FOR EACH ROW EXECUTE FUNCTION rockdev.legacy_problem_binding();
REVOKE ALL ON rockdev.climbing_problem_bindings FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.climbing_problem_binding(),rockdev.legacy_problem_binding() FROM PUBLIC;
GRANT SELECT ON rockdev.climbing_problem_bindings TO rockdev_api,rockdev_operator;
