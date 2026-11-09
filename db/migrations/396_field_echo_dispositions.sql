-- The field-v5 native echo cursor stopped at v92 on 2026-09-26: the old retry path recorded
-- the entry Mergin committed as v93 against v94, so no verified entry claimed v93 and every
-- later echo waited behind it. By 2026-11-09 about 9,000 versions had no echo. Mergin keeps a
-- GeoPackage version's original bytes for 48 hours (FILE_EXPIRATION) and rebuilds older ones
-- from diffs, and a rebuild is not byte-identical to the upload, so the byte-exact echo can
-- never verify those versions again.
--
-- A version the echo cannot verify is recorded here with an explicit disposition instead of
-- being recorded as verified, and the cursor moves past it in the same transaction:
--   EXPIRED_UNVERIFIABLE  the original bytes are gone; only Mergin's metadata was checked.
--   REPLAY_VERIFIED       verified offline with the same byte comparison as the echo (the
--                         snapshots applied to version N-1's original bytes equal version N's
--                         original bytes), for versions whose ledger rows the echo cannot read
--                         (a wrong recorded version, or a receipt lost when the entry was
--                         superseded after its push committed).
-- Rows are append-only, and every recording names its own audit event.
CREATE TABLE rockdev.mergin_echo_dispositions (
  project_id text NOT NULL REFERENCES rockdev.mergin_projects(id) ON DELETE RESTRICT,
  project_version bigint NOT NULL CHECK (project_version >= 1),
  disposition text NOT NULL CHECK (disposition IN ('EXPIRED_UNVERIFIABLE','REPLAY_VERIFIED')),
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence)='object'),
  audit_event_id bigint NOT NULL REFERENCES rockdev.audit_events(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (project_id, project_version)
);

CREATE FUNCTION rockdev.reject_mergin_echo_disposition_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Mergin echo dispositions are append-only';
END $$;
CREATE TRIGGER mergin_echo_dispositions_append_only
  BEFORE UPDATE OR DELETE ON rockdev.mergin_echo_dispositions
  FOR EACH ROW EXECUTE FUNCTION rockdev.reject_mergin_echo_disposition_change();
CREATE TRIGGER mergin_echo_dispositions_reject_truncate
  BEFORE TRUNCATE ON rockdev.mergin_echo_dispositions
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_mergin_echo_disposition_change();

-- Records one disposition for every version from the cursor's next version through p_through,
-- with no gap, and moves the cursor to p_through. p_versions is a JSON array of
-- {"version":N,"disposition":"...","evidence":{...}}; p_evidence_sha256 is the digest of the
-- complete audit report kept outside the database.
CREATE FUNCTION rockdev.record_mergin_echo_dispositions(p_project text, p_through bigint,
  p_versions jsonb, p_reason text, p_evidence_sha256 text, p_actor_service text)
RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE registered rockdev.mergin_projects%ROWTYPE; audit_id bigint; expected bigint;
  item jsonb; counts jsonb;
BEGIN
  IF p_evidence_sha256 !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'evidence digest is invalid'; END IF;
  IF jsonb_typeof(p_versions)<>'array' OR jsonb_array_length(p_versions)<1 THEN
    RAISE EXCEPTION 'no versions to record'; END IF;
  SELECT * INTO registered FROM rockdev.mergin_projects WHERE id=p_project FOR UPDATE;
  IF NOT FOUND OR NOT registered.enabled THEN RAISE EXCEPTION 'Mergin project is unavailable'; END IF;
  IF p_through<>registered.last_reconciled_version+jsonb_array_length(p_versions) THEN
    RAISE EXCEPTION 'dispositions must cover exactly versions % through %',
      registered.last_reconciled_version+1,p_through;
  END IF;
  SELECT jsonb_object_agg(disposition,total) INTO counts FROM (
    SELECT value->>'disposition' AS disposition,count(*) AS total
    FROM jsonb_array_elements(p_versions) GROUP BY 1) grouped;
  INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail)
  VALUES(p_actor_service,'rockdev.mergin.echo_dispositions_recorded','rockdev.mergin_project',p_project,
    jsonb_build_object('fromVersion',registered.last_reconciled_version+1,'throughVersion',p_through,
      'previousCursor',registered.last_reconciled_version,'dispositions',counts,'reason',p_reason,
      'evidenceSha256',p_evidence_sha256))
  RETURNING id INTO audit_id;
  expected:=registered.last_reconciled_version+1;
  FOR item IN SELECT value FROM jsonb_array_elements(p_versions) WITH ORDINALITY ORDER BY ordinality LOOP
    IF (item->>'version')::bigint<>expected THEN
      RAISE EXCEPTION 'disposition for version % arrived where % was expected',item->>'version',expected;
    END IF;
    INSERT INTO rockdev.mergin_echo_dispositions(project_id,project_version,disposition,reason,evidence,audit_event_id)
    VALUES(p_project,expected,item->>'disposition',p_reason,coalesce(item->'evidence','{}'::jsonb),audit_id);
    expected:=expected+1;
  END LOOP;
  UPDATE rockdev.mergin_projects SET last_reconciled_version=p_through,
    last_changeset_sha256=p_evidence_sha256,last_reconciled_at=clock_timestamp()
  WHERE id=p_project;
  RETURN audit_id;
END $$;
REVOKE ALL ON FUNCTION rockdev.record_mergin_echo_dispositions(text,bigint,jsonb,text,text,text) FROM PUBLIC;
GRANT SELECT ON rockdev.mergin_echo_dispositions TO rockdev_api,rockdev_operator;
