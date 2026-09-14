-- Keep every original human approval and request digest intact. A release
-- operator appends its own evidence; it never borrows an earlier person's ID.
CREATE FUNCTION rockdev.valid_dgt_release_approval(value jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE item jsonb; seen text[] := '{}'; kinds text[] := '{}';
BEGIN
  IF jsonb_typeof(value) <> 'object' OR
     NOT value ?& ARRAY['schemaVersion','kind','releaseId','sourceCommit','sourceTree',
       'releaseInventorySha256','previousPolicySha256','reviewSummary','metadataEvidence'] OR
     value - ARRAY['schemaVersion','kind','releaseId','sourceCommit','sourceTree',
       'releaseInventorySha256','previousPolicySha256','reviewSummary','metadataEvidence'] <> '{}'::jsonb OR
     (value->'schemaVersion' = '1'::jsonb) IS NOT TRUE OR (value->>'kind' = 'RELEASE_OPERATOR') IS NOT TRUE OR
     (value->>'releaseId' ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$') IS NOT TRUE OR
     (value->>'sourceCommit' ~ '^[a-f0-9]{40}$') IS NOT TRUE OR
     (value->>'sourceTree' ~ '^[a-f0-9]{40}$') IS NOT TRUE OR
     (value->>'releaseInventorySha256' ~ '^[a-f0-9]{64}$') IS NOT TRUE OR
     (value->'previousPolicySha256' <> 'null'::jsonb AND
       (jsonb_typeof(value->'previousPolicySha256') <> 'string' OR
        (value->>'previousPolicySha256' ~ '^[a-f0-9]{64}$') IS NOT TRUE)) OR
     jsonb_typeof(value->'reviewSummary') <> 'string' OR
     length(btrim(value->>'reviewSummary')) NOT BETWEEN 32 AND 4000 OR
     jsonb_typeof(value->'metadataEvidence') <> 'array' OR
     jsonb_array_length(value->'metadataEvidence') NOT BETWEEN 3 AND 16 THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM unnest(ARRAY['kind','releaseId','sourceCommit','sourceTree','releaseInventorySha256','reviewSummary']) field
    WHERE jsonb_typeof(value->field) <> 'string') THEN RETURN false; END IF;
  FOR item IN SELECT jsonb_array_elements(value->'metadataEvidence') LOOP
    IF jsonb_typeof(item) <> 'object' OR
       NOT item ?& ARRAY['kind','sourceUrl','fileName','sha256','byteSize','observedAt'] OR
       item - ARRAY['kind','sourceUrl','fileName','sha256','byteSize','observedAt'] <> '{}'::jsonb OR
       (item->>'kind' IN ('COLLECTION_METADATA','LICENSE','SAMPLE_ITEM')) IS NOT TRUE OR
       (item->>'fileName' ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$') IS NOT TRUE OR
       item->>'fileName' = ANY(seen) OR
       (item->>'sourceUrl' ~ '^https://[^/@[:space:]]+(/[^[:space:]]*)?$') IS NOT TRUE OR
       length(item->>'sourceUrl') > 2048 OR
       (item->>'sha256' ~ '^[a-f0-9]{64}$') IS NOT TRUE OR
       jsonb_typeof(item->'byteSize') <> 'number' OR
       ((item->>'byteSize')::numeric BETWEEN 1 AND 8388608) IS NOT TRUE OR
       (item->>'byteSize')::numeric <> trunc((item->>'byteSize')::numeric) OR
       (item->>'observedAt' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}') IS NOT TRUE
       THEN RETURN false; END IF;
    IF EXISTS(SELECT 1 FROM unnest(ARRAY['kind','sourceUrl','fileName','sha256','observedAt']) field
      WHERE jsonb_typeof(item->field) <> 'string') THEN RETURN false; END IF;
    seen := array_append(seen,item->>'fileName'); kinds := array_append(kinds,item->>'kind');
  END LOOP;
  RETURN kinds @> ARRAY['COLLECTION_METADATA','LICENSE','SAMPLE_ITEM'];
EXCEPTION WHEN others THEN RETURN false;
END $$;

ALTER TABLE rockdev.dgt_collection_policies
  ALTER COLUMN approved_by DROP NOT NULL,
  ADD COLUMN approval_evidence jsonb,
  ADD COLUMN previous_policy_sha256 text GENERATED ALWAYS AS (approval_evidence->>'previousPolicySha256') STORED
    REFERENCES rockdev.dgt_collection_policies(policy_sha256) ON DELETE RESTRICT,
  ADD CONSTRAINT dgt_policy_approval_attribution CHECK (
    (approved_by IS NOT NULL AND approval_evidence IS NULL) OR
    (approved_by IS NULL AND approval_evidence IS NOT NULL AND rockdev.valid_dgt_release_approval(approval_evidence) IS TRUE)),
  ADD CONSTRAINT dgt_policy_previous_distinct CHECK (previous_policy_sha256 IS NULL OR previous_policy_sha256 <> policy_sha256);
CREATE UNIQUE INDEX dgt_release_policy_mutation_unique ON rockdev.dgt_collection_policies(mutation_id)
  WHERE approved_by IS NULL;
CREATE INDEX dgt_policy_release_image ON rockdev.dgt_collection_policies(collection_key,agent_image_digest,approved_at DESC);
CREATE FUNCTION rockdev.guard_dgt_release_policy_actor() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.approved_by IS NULL AND current_user NOT IN ('rockdev_owner','rockdev_operator') THEN
    RAISE EXCEPTION 'release policy evidence requires the Rockdev release operator' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dgt_release_policy_actor BEFORE INSERT ON rockdev.dgt_collection_policies
  FOR EACH ROW EXECUTE FUNCTION rockdev.guard_dgt_release_policy_actor();
-- Existing immutable evidence triggers and SELECT/INSERT-only role grants apply.
