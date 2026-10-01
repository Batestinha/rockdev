-- Preserve the original globally unique Catalog binding and all older receipts.
CREATE OR REPLACE FUNCTION rockdev.require_catalog_binding_history() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE original jsonb; receipt jsonb; change jsonb; kind text; resource text;
BEGIN
  SELECT s.canonical_payload,i.receipt INTO original,receipt FROM rockdev.catalog_publication_imports i
    JOIN rockdev.place_promotion_snapshots_v2 s ON s.id=i.snapshot_id WHERE i.snapshot_id=NEW.snapshot_id;
  SELECT c INTO change FROM jsonb_array_elements(original#>'{envelope,changes}') c WHERE c->>'localRef'=NEW.local_ref;
  IF change->>'entityKind'='PLACE' THEN
    kind:=CASE WHEN change->>'placeKind'='BOULDER' THEN 'BOULDER' ELSE 'CONTAINER_PLACE' END;
    resource:=split_part(NEW.local_ref,':',2);
  ELSIF change->>'entityKind'='PROBLEM' THEN kind:='TOPO_LINE'; resource:=split_part(NEW.local_ref,':',2);
  ELSIF change->>'entityKind'='ACCESS_FEATURE' THEN
    kind:=CASE change->>'featureKind' WHEN 'PARKING' THEN 'PARKING' WHEN 'SECTOR_MARKER' THEN 'SECTOR_ACCESS_POINT'
      WHEN 'APPROACH' THEN CASE WHEN change ? 'approachId' THEN 'APPROACH' ELSE 'APPROACH_ROUTE' END END;
    resource:=coalesce(change->>'approachId',split_part(NEW.local_ref,':',3));
  END IF;
  -- A converted or explicitly reassigned route keeps its original unique
  -- binding namespace. The v5 receipt still identifies the same native UUID.
  IF kind='APPROACH' AND NEW.resource_kind='APPROACH_ROUTE'
    AND NEW.resource_id::text=resource AND (
      EXISTS(SELECT 1 FROM rockdev.legacy_approach_migrations m
        WHERE m.approach_id=NEW.resource_id AND m.disposition='CONVERTED')
      OR EXISTS(SELECT 1 FROM rockdev.legacy_approach_reassignments r WHERE r.approach_id=NEW.resource_id)) THEN
    kind:='APPROACH_ROUTE';
  END IF;
  IF kind IS NULL OR NEW.resource_kind IS DISTINCT FROM kind OR NEW.resource_id::text IS DISTINCT FROM resource
    OR NEW.proposal_id::text IS DISTINCT FROM receipt#>>'{result,proposalId}'
    OR NEW.proposal_payload_sha256 IS DISTINCT FROM receipt->>'payloadSha256'
    OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(receipt#>'{result,entities}') e
      WHERE e->>'localRef'=NEW.local_ref AND e->>'entityId'=NEW.catalog_entity_id::text AND (e->>'version')::bigint=NEW.catalog_version) THEN
    RAISE EXCEPTION 'Catalog binding history requires matching original resource and accepted publication evidence';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.require_catalog_binding_history() FROM PUBLIC;
