-- Accepted Catalog identities arrive only through the original user's HTTP
-- receipt. Retain every imported receipt and binding version; never replace
-- a resource's canonical identity or rewrite historical release evidence.
CREATE TABLE rockdev.catalog_publication_imports (
  snapshot_id uuid PRIMARY KEY REFERENCES rockdev.place_catalog_submissions_v2(snapshot_id) ON DELETE RESTRICT,
  mutation_id uuid NOT NULL UNIQUE,
  actor_user_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
  receipt jsonb NOT NULL CHECK(octet_length(receipt::text)<=524288),
  receipt_sha256 text NOT NULL CHECK(receipt_sha256=rockdev.canonical_json_sha256(receipt)),
  response jsonb NOT NULL,
  imported_at timestamptz NOT NULL
);
CREATE TABLE rockdev.catalog_entity_binding_history (
  resource_kind text NOT NULL CHECK(resource_kind IN('CONTAINER_PLACE','BOULDER','TOPO_LINE','PARKING','SECTOR_ACCESS_POINT','APPROACH_ROUTE','APPROACH')),
  resource_id uuid NOT NULL,
  catalog_entity_id uuid NOT NULL,
  catalog_version bigint NOT NULL CHECK(catalog_version>0),
  proposal_id uuid NOT NULL,
  proposal_payload_sha256 text NOT NULL CHECK(proposal_payload_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL,
  snapshot_id uuid REFERENCES rockdev.catalog_publication_imports(snapshot_id) ON DELETE RESTRICT,
  local_ref text,
  PRIMARY KEY(resource_kind,resource_id,proposal_id),
  CHECK((snapshot_id IS NULL)=(local_ref IS NULL))
);
INSERT INTO rockdev.catalog_entity_binding_history(resource_kind,resource_id,catalog_entity_id,catalog_version,
  proposal_id,proposal_payload_sha256,recorded_at)
SELECT resource_kind,resource_id,catalog_entity_id,catalog_version,proposal_id,proposal_payload_sha256,recorded_at
FROM rockdev.catalog_entity_bindings_v3;

CREATE FUNCTION rockdev.require_catalog_publication_import() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE original jsonb; original_sha text; actor uuid; proposal uuid;
BEGIN
  SELECT s.canonical_payload,s.snapshot_sha256,s.actor_user_id,r.proposal_id
    INTO original,original_sha,actor,proposal FROM rockdev.place_promotion_snapshots_v2 s
    JOIN rockdev.place_catalog_submissions_v2 r ON r.snapshot_id=s.id WHERE s.id=NEW.snapshot_id;
  IF actor IS NULL OR actor IS DISTINCT FROM NEW.actor_user_id
    OR NEW.receipt->>'schemaVersion' IS DISTINCT FROM '1'
    OR NEW.receipt->>'contract' IS DISTINCT FROM 'topomare.rockdb.publication-receipt.v1'
    OR NEW.receipt->>'sourceSystem' IS DISTINCT FROM 'ROCKDEV'
    OR NEW.receipt->>'submittedByUserId' IS DISTINCT FROM actor::text
    OR NEW.receipt#>>'{result,proposalId}' IS DISTINCT FROM proposal::text
    OR NEW.receipt->>'payloadSha256' IS DISTINCT FROM rockdev.canonical_json_sha256(original->'envelope')
    OR NEW.receipt->>'sourceRecordId' IS DISTINCT FROM original#>>'{envelope,sourceRecordId}'
    OR NEW.receipt->>'sourceVersion' IS DISTINCT FROM original#>>'{envelope,sourceVersion}'
    OR NEW.receipt->>'resultSha256' IS DISTINCT FROM rockdev.canonical_json_sha256(NEW.receipt->'result')
    OR NEW.response->>'snapshotId' IS DISTINCT FROM NEW.snapshot_id::text
    OR NEW.response->>'snapshotSha256' IS DISTINCT FROM original_sha
    OR NEW.response->>'catalogProposalId' IS DISTINCT FROM proposal::text
    OR NEW.response->>'receiptSha256' IS DISTINCT FROM NEW.receipt_sha256
    OR jsonb_array_length(NEW.receipt#>'{result,entities}')<>jsonb_array_length(original#>'{envelope,changes}')
    OR EXISTS(SELECT 1 FROM jsonb_array_elements(original#>'{envelope,changes}') c
      WHERE (SELECT count(*) FROM jsonb_array_elements(NEW.receipt#>'{result,entities}') e
        WHERE e->>'localRef'=c->>'localRef')<>1) THEN
    RAISE EXCEPTION 'Catalog identity import must match its original submitted snapshot and complete verified receipt';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER catalog_publication_import_valid BEFORE INSERT ON rockdev.catalog_publication_imports
FOR EACH ROW EXECUTE FUNCTION rockdev.require_catalog_publication_import();

CREATE FUNCTION rockdev.require_catalog_binding_history() RETURNS trigger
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
  IF kind IS NULL OR NEW.resource_kind IS DISTINCT FROM kind OR NEW.resource_id::text IS DISTINCT FROM resource
    OR NEW.proposal_id::text IS DISTINCT FROM receipt#>>'{result,proposalId}'
    OR NEW.proposal_payload_sha256 IS DISTINCT FROM receipt->>'payloadSha256'
    OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(receipt#>'{result,entities}') e
      WHERE e->>'localRef'=NEW.local_ref AND e->>'entityId'=NEW.catalog_entity_id::text AND (e->>'version')::bigint=NEW.catalog_version) THEN
    RAISE EXCEPTION 'Catalog binding history requires matching original resource and accepted publication evidence';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER catalog_entity_binding_history_valid BEFORE INSERT ON rockdev.catalog_entity_binding_history
FOR EACH ROW EXECUTE FUNCTION rockdev.require_catalog_binding_history();

CREATE FUNCTION rockdev.protect_catalog_entity_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Catalog identities retain their history'; END IF;
  IF TG_OP='UPDATE' THEN
    IF NEW.resource_kind IS DISTINCT FROM OLD.resource_kind OR NEW.resource_id IS DISTINCT FROM OLD.resource_id
      OR NEW.catalog_entity_id IS DISTINCT FROM OLD.catalog_entity_id OR NEW.catalog_version<=OLD.catalog_version THEN
      RAISE EXCEPTION 'Catalog identities are permanent; only accepted versions can advance';
    END IF;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM rockdev.catalog_entity_binding_history h WHERE h.resource_kind=NEW.resource_kind
    AND h.resource_id=NEW.resource_id AND h.catalog_entity_id=NEW.catalog_entity_id AND h.catalog_version=NEW.catalog_version
    AND h.proposal_id=NEW.proposal_id AND h.proposal_payload_sha256=NEW.proposal_payload_sha256 AND h.snapshot_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Catalog identity requires its retained accepted publication receipt';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER catalog_entity_binding_valid BEFORE INSERT OR UPDATE OR DELETE ON rockdev.catalog_entity_bindings_v3
FOR EACH ROW EXECUTE FUNCTION rockdev.protect_catalog_entity_binding();
CREATE TRIGGER catalog_entity_binding_no_truncate BEFORE TRUNCATE ON rockdev.catalog_entity_bindings_v3
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();
DO $$ DECLARE name text; BEGIN
  FOREACH name IN ARRAY ARRAY['catalog_publication_imports','catalog_entity_binding_history'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change()',name||'_immutable',name);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change()',name||'_no_truncate',name);
  END LOOP;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.catalog_publication_imports,rockdev.catalog_entity_binding_history TO rockdev_api;
    GRANT UPDATE(catalog_version,proposal_id,proposal_payload_sha256,recorded_at) ON rockdev.catalog_entity_bindings_v3 TO rockdev_api;
  END IF;
END $$;
REVOKE ALL ON FUNCTION rockdev.require_catalog_publication_import(),rockdev.require_catalog_binding_history(),rockdev.protect_catalog_entity_binding() FROM PUBLIC;
