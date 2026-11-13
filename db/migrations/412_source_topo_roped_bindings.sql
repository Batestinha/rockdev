-- Source photos draw boulder problems, routes and pitches. Migration 405
-- admitted all three to native layers; the source-import FK must agree.
-- These bindings retain historical IDs and contain no climbing facts.
CREATE OR REPLACE FUNCTION rockdev.climbing_problem_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.record->>'kind' IN ('PROBLEM','ROUTE','PITCH') THEN
  INSERT INTO rockdev.climbing_problem_bindings(id,canonical_id)
   SELECT DISTINCT unnest(array_prepend(NEW.id,NEW.aliases)),NEW.id
   ON CONFLICT(id) DO UPDATE SET canonical_id=excluded.canonical_id
    WHERE rockdev.climbing_problem_bindings.canonical_id IS DISTINCT FROM excluded.canonical_id;
 END IF;
 RETURN NEW;
END $$;

-- Repair already-replicated climbs without rewriting cache rows or replaying
-- unrelated media/render triggers. Existing matching bindings are untouched.
INSERT INTO rockdev.climbing_problem_bindings(id,canonical_id)
 SELECT DISTINCT identity,core.id FROM rockdev.climbing_cache core
 CROSS JOIN LATERAL unnest(array_prepend(core.id,core.aliases)) identity
 WHERE core.record->>'kind' IN ('PROBLEM','ROUTE','PITCH')
 ON CONFLICT(id) DO UPDATE SET canonical_id=excluded.canonical_id
  WHERE rockdev.climbing_problem_bindings.canonical_id IS DISTINCT FROM excluded.canonical_id;
