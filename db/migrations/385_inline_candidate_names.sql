-- Candidate display names are computed for every candidate row of a list
-- page (116k rows). Both SQL functions carried SET search_path=pg_catalog,
-- and PostgreSQL never inlines a SQL function that has a SET clause: every
-- row paid a function call with a configuration save and restore, about
-- 10 s per candidate list page (2026-11-08). The bodies are unchanged. They
-- are not SECURITY DEFINER, and pg_catalog is searched before any schema a
-- role lists unless the role names it explicitly later, so operator
-- resolution is unchanged and the expression index from migration 344 stays
-- valid. Same list, same order: 2.6 s.
ALTER FUNCTION rockdev.discovery_area_type(text,jsonb) RESET search_path;
ALTER FUNCTION rockdev.discovery_candidate_display_name(text,jsonb) RESET search_path;
