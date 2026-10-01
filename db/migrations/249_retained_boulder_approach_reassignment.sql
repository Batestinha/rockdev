-- Explicit reassignment appends a new receipt. The historical route,
-- migration disposition, source provenance and issued journals stay intact.
CREATE TABLE rockdev.legacy_approach_reassignments(
  route_id uuid PRIMARY KEY REFERENCES rockdev.legacy_approach_migrations(route_id) ON DELETE RESTRICT,
  approach_id uuid NOT NULL UNIQUE REFERENCES rockdev.shared_approaches(id) ON DELETE RESTRICT,
  sector_id uuid NOT NULL REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  actor_user_id uuid NOT NULL,
  mutation_id uuid NOT NULL,
  original_sha256 text NOT NULL CHECK(original_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(route_id=approach_id)
);
CREATE TRIGGER legacy_approach_reassignments_immutable BEFORE UPDATE OR DELETE
  ON rockdev.legacy_approach_reassignments FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();
CREATE TRIGGER legacy_approach_reassignments_no_truncate BEFORE TRUNCATE
  ON rockdev.legacy_approach_reassignments FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
REVOKE ALL ON rockdev.legacy_approach_reassignments FROM PUBLIC;
GRANT SELECT,INSERT ON rockdev.legacy_approach_reassignments TO rockdev_api;

CREATE FUNCTION rockdev.require_explicit_approach_reassignment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE original jsonb; original_sha text; disposition text; saved jsonb; request jsonb;
  coordinates jsonb; previous jsonb; offset_count integer; extra_count integer;
BEGIN
  SELECT m.original_payload,m.original_sha256,m.disposition INTO original,original_sha,disposition
    FROM rockdev.legacy_approach_migrations m WHERE m.route_id=NEW.route_id;
  SELECT r.payload INTO saved FROM rockdev.shared_approach_revisions r
    WHERE r.approach_id=NEW.approach_id AND r.record_revision=1;
  SELECT m.request_payload INTO request FROM rockdev.shared_approach_mutations m
    WHERE m.actor_user_id=NEW.actor_user_id AND m.mutation_id=NEW.mutation_id;
  IF disposition IS DISTINCT FROM 'SECTOR_REASSIGNMENT_REQUIRED' OR original_sha IS DISTINCT FROM NEW.original_sha256
    OR saved IS NULL OR request IS NULL OR request->>'resourceKind' IS DISTINCT FROM 'APPROACH'
    OR request->>'resourceId' IS DISTINCT FROM NEW.approach_id::text
    OR request#>>'{request,legacyRoute,routeId}' IS DISTINCT FROM NEW.route_id::text
    OR (request#>>'{request,legacyRoute,expectedRevision}')::bigint IS DISTINCT FROM (original->>'aggregate_revision')::bigint
    OR saved->>'parkingId' IS DISTINCT FROM original->>'parking_id'
    OR jsonb_array_length(saved->'owners')<>1 OR saved#>>'{owners,0,sectorId}' IS DISTINCT FROM NEW.sector_id::text THEN
    RAISE EXCEPTION 'Historical reassignment requires its original source and an explicit Sector mutation';
  END IF;
  coordinates:=saved#>'{paths,0,coordinates}';previous:=original#>'{geometry,coordinates}';
  offset_count:=CASE WHEN coordinates->0=previous->0 THEN 0 ELSE 1 END;
  extra_count:=jsonb_array_length(coordinates)-offset_count-jsonb_array_length(previous);
  IF extra_count NOT BETWEEN 0 AND 1 OR EXISTS(
    SELECT 1 FROM jsonb_array_elements(previous) WITH ORDINALITY vertex(value,index)
    WHERE coordinates->(vertex.index::integer-1+offset_count) IS DISTINCT FROM vertex.value)
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(saved->'segments') segment
      CROSS JOIN LATERAL jsonb_array_elements(segment->'sections') section WHERE section->>'mode'<>'FREE') THEN
    RAISE EXCEPTION 'Historical reassignment retains exact saved geometry and explicit Free endpoint connectors';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION rockdev.require_explicit_approach_reassignment() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER legacy_approach_reassignment_evidence AFTER INSERT ON rockdev.legacy_approach_reassignments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION rockdev.require_explicit_approach_reassignment();
