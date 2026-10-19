-- Publication readiness is an explicit, audited curator decision per place, independent of lifecycle.
-- The producer contract mode fences the stage-based v1 projection; once V2 is reached it never returns to V1.
CREATE TABLE rockdev.place_publication_readiness (
  place_id uuid PRIMARY KEY,
  container_place_id uuid REFERENCES rockdev.development_place_containers(id) ON DELETE RESTRICT,
  boulder_id uuid REFERENCES rockdev.boulders(id) ON DELETE RESTRICT,
  state text NOT NULL CHECK(state IN('APPROVED','WITHDRAWN')),
  approval_id uuid NOT NULL UNIQUE,approved_revision bigint NOT NULL CHECK(approved_revision>0),
  approved_by uuid,approved_at timestamptz NOT NULL,origin text NOT NULL CHECK(origin IN('CURATOR','V1_MIGRATION')),
  withdrawn_by uuid,withdrawn_at timestamptz,revision bigint NOT NULL CHECK(revision>0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(num_nonnulls(container_place_id,boulder_id)=1 AND place_id=coalesce(container_place_id,boulder_id)),
  CHECK(origin<>'CURATOR' OR approved_by IS NOT NULL),
  CHECK((state='WITHDRAWN')=(withdrawn_at IS NOT NULL) AND (withdrawn_at IS NULL)=(withdrawn_by IS NULL))
);
CREATE INDEX place_publication_readiness_approved ON rockdev.place_publication_readiness(place_id) WHERE state='APPROVED';
CREATE TABLE rockdev.place_publication_events (
  id uuid PRIMARY KEY,place_id uuid NOT NULL,revision bigint NOT NULL CHECK(revision>0),
  action text NOT NULL CHECK(action IN('APPROVED','WITHDRAWN')),approval_id uuid NOT NULL,
  approved_revision bigint NOT NULL CHECK(approved_revision>0),origin text NOT NULL CHECK(origin IN('CURATOR','V1_MIGRATION')),
  actor_user_id uuid,idempotency_key uuid,cutover_id uuid,occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(place_id,revision),CHECK(actor_user_id IS NOT NULL OR cutover_id IS NOT NULL)
);
CREATE TABLE rockdev.place_publication_mutations (
  idempotency_key uuid PRIMARY KEY,actor_user_id uuid NOT NULL,place_id uuid NOT NULL,
  action text NOT NULL CHECK(action IN('APPROVE','WITHDRAW')),request_sha256 text NOT NULL CHECK(request_sha256~'^[a-f0-9]{64}$'),
  response jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
DO $$ DECLARE name text; BEGIN
  FOREACH name IN ARRAY ARRAY['place_publication_events','place_publication_mutations'] LOOP
    EXECUTE format('CREATE TRIGGER %s_immutable BEFORE UPDATE OR DELETE ON rockdev.%I FOR EACH ROW EXECUTE FUNCTION rockdev.protect_reviewed_fact_evidence()',name,name);
    EXECUTE format('CREATE TRIGGER %s_no_truncate BEFORE TRUNCATE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.protect_reviewed_fact_evidence()',name,name);
  END LOOP;
  FOREACH name IN ARRAY ARRAY['place_publication_readiness','product_place_quarantine'] LOOP
    EXECUTE format('CREATE TRIGGER catalog_projection_changed AFTER INSERT OR UPDATE OR DELETE ON rockdev.%I FOR EACH STATEMENT EXECUTE FUNCTION rockdev.mark_catalog_projection_dirty()',name);
  END LOOP;
END $$;

-- Per-snapshot membership index derived from immutable payloads, so status reads never scan whole snapshots.
CREATE TABLE rockdev.catalog_projection_snapshot_members (
  revision bigint NOT NULL REFERENCES rockdev.catalog_projection_snapshots(revision),node_id uuid NOT NULL,
  context boolean NOT NULL,root_ids uuid[] NOT NULL,node_sha256 text NOT NULL,node_revision bigint NOT NULL,
  pending_media integer NOT NULL,PRIMARY KEY(revision,node_id)
);
CREATE FUNCTION rockdev.index_catalog_projection_snapshot(p_revision bigint) RETURNS void LANGUAGE sql SET search_path=pg_catalog AS $$
  INSERT INTO rockdev.catalog_projection_snapshot_members(revision,node_id,context,root_ids,node_sha256,node_revision,pending_media)
  SELECT s.revision,(n->>'id')::uuid,(n->>'context')::boolean,array(SELECT jsonb_array_elements_text(n->'rootIds'))::uuid[],
    encode(sha256(convert_to(n::text,'UTF8')),'hex'),(n->>'revision')::bigint,
    (SELECT count(*) FROM jsonb_array_elements(n->'media') m WHERE m->>'status'='PENDING')::integer
  FROM rockdev.catalog_projection_snapshots s CROSS JOIN LATERAL jsonb_array_elements(s.payload->'nodes') n
  WHERE s.revision=p_revision ON CONFLICT DO NOTHING
$$;
REVOKE ALL ON FUNCTION rockdev.index_catalog_projection_snapshot(bigint) FROM PUBLIC;
CREATE TRIGGER catalog_projection_snapshot_members_immutable BEFORE UPDATE OR DELETE ON rockdev.catalog_projection_snapshot_members
  FOR EACH ROW EXECUTE FUNCTION rockdev.protect_reviewed_fact_evidence();

-- Producer contract mode and cutover evidence. The outbox stays mutable; superseded v1 rows are retained as evidence.
ALTER TABLE rockdev.catalog_projection_state
  ADD COLUMN contract_mode text NOT NULL DEFAULT 'V1' CHECK(contract_mode IN('V1','PAUSED','V2')),
  ADD COLUMN cutover_id uuid,ADD COLUMN cutover_requested_at timestamptz,ADD COLUMN cutover_receipt jsonb,
  ADD COLUMN confirmed_revision bigint CHECK(confirmed_revision>=0),ADD COLUMN confirmed_sha256 text CHECK(confirmed_sha256~'^[a-f0-9]{64}$'),
  ADD COLUMN cutover_completed_at timestamptz,
  ADD CONSTRAINT catalog_projection_cutover_evidence CHECK(contract_mode<>'V2' OR (cutover_id IS NOT NULL AND cutover_receipt IS NOT NULL
    AND confirmed_revision IS NOT NULL AND cutover_completed_at IS NOT NULL AND (confirmed_revision=0)=(confirmed_sha256 IS NULL)));
ALTER TABLE rockdev.catalog_projection_outbox ADD COLUMN superseded_at timestamptz,ADD COLUMN superseded_by_cutover uuid,
  ADD CONSTRAINT catalog_projection_outbox_superseded CHECK((superseded_at IS NULL)=(superseded_by_cutover IS NULL) AND (superseded_at IS NULL OR delivered_at IS NULL));
CREATE FUNCTION rockdev.guard_catalog_projection_state() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF OLD.contract_mode='V2' AND NEW.contract_mode<>'V2' THEN RAISE EXCEPTION 'catalog projection cannot leave contract v2' USING ERRCODE='55000'; END IF;
  IF OLD.cutover_id IS NOT NULL AND NEW.cutover_id IS DISTINCT FROM OLD.cutover_id THEN RAISE EXCEPTION 'catalog projection cutover id is immutable' USING ERRCODE='55000'; END IF;
  IF OLD.cutover_receipt IS NOT NULL AND (NEW.cutover_receipt IS DISTINCT FROM OLD.cutover_receipt OR NEW.confirmed_revision IS DISTINCT FROM OLD.confirmed_revision
    OR NEW.confirmed_sha256 IS DISTINCT FROM OLD.confirmed_sha256) THEN RAISE EXCEPTION 'catalog projection cutover receipt is immutable' USING ERRCODE='55000'; END IF;
  IF NEW.cutover_id IS NOT NULL AND NEW.contract_mode='V1' THEN RAISE EXCEPTION 'fenced catalog projection cannot resume contract v1' USING ERRCODE='55000'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER catalog_projection_state_guard BEFORE UPDATE ON rockdev.catalog_projection_state FOR EACH ROW EXECUTE FUNCTION rockdev.guard_catalog_projection_state();
CREATE FUNCTION rockdev.guard_catalog_projection_snapshot() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE mode text; expected text; BEGIN
  SELECT contract_mode INTO mode FROM rockdev.catalog_projection_state WHERE singleton FOR SHARE;
  expected:=CASE NEW.payload->>'contract' WHEN 'rockdev.catalog-projection.v1' THEN 'V1' WHEN 'rockdev.catalog-projection.v2' THEN 'V2' END;
  IF mode IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'catalog projection snapshot contract does not match producer mode %',mode USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER catalog_projection_snapshot_contract BEFORE INSERT ON rockdev.catalog_projection_snapshots FOR EACH ROW EXECUTE FUNCTION rockdev.guard_catalog_projection_snapshot();

-- Index only what status reads need: the latest delivered snapshot and the latest captured snapshot.
SELECT rockdev.index_catalog_projection_snapshot(revision) FROM (
  SELECT max(revision) revision FROM rockdev.catalog_projection_outbox WHERE delivered_at IS NOT NULL
  UNION SELECT max(revision) FROM rockdev.catalog_projection_snapshots) r WHERE revision IS NOT NULL;

DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT,UPDATE ON rockdev.place_publication_readiness TO rockdev_api;
    GRANT SELECT,INSERT ON rockdev.place_publication_events,rockdev.place_publication_mutations,rockdev.catalog_projection_snapshot_members TO rockdev_api;
    GRANT EXECUTE ON FUNCTION rockdev.index_catalog_projection_snapshot(bigint) TO rockdev_api;
  END IF;
END $$;

-- Bounded per-actor work feed reads.
CREATE INDEX development_place_containers_last_human_edit ON rockdev.development_place_containers(last_human_editor_id,last_human_edit_at DESC) WHERE last_human_editor_id IS NOT NULL;
CREATE INDEX boulders_last_human_edit ON rockdev.boulders(last_human_editor_id,last_human_edit_at DESC) WHERE last_human_editor_id IS NOT NULL;
CREATE INDEX osm_candidate_events_actor ON rockdev.osm_candidate_events(actor_user_id,candidate_id);
CREATE INDEX osm_change_bundle_events_actor ON rockdev.osm_change_bundle_events(actor_user_id,bundle_id);
