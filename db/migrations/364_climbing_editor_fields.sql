-- The existing field revision is a draft reference, not climbing authority.
-- Retain the exact owner basis so pre-cutover drafts are accepted only when
-- their observed value is still provable. No human credential is retained.
CREATE TABLE rockdev.climbing_field_bases (
 record_kind text NOT NULL CHECK(record_kind IN('PLACE','PROBLEM')),
 record_id uuid NOT NULL, field_key text NOT NULL,
 field_revision bigint NOT NULL CHECK(field_revision BETWEEN 1 AND 9007199254740991),
 canonical_id text NOT NULL, canonical_revision bigint NOT NULL CHECK(canonical_revision>0),
 value jsonb NOT NULL, retained_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(record_kind,record_id,field_key,field_revision)
);
CREATE TABLE rockdev.climbing_field_intents (
 actor_user_id uuid NOT NULL, mutation_id uuid NOT NULL,
 request_sha256 text NOT NULL CHECK(request_sha256~'^[a-f0-9]{64}$'),
 record_kind text NOT NULL CHECK(record_kind IN('PLACE','PROBLEM')),
 record_id uuid NOT NULL, field_key text NOT NULL,
 canonical_id text NOT NULL, command jsonb NOT NULL,
 prepared_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(actor_user_id,mutation_id),
 CHECK(command->>'mutationId'=mutation_id::text)
);
CREATE FUNCTION rockdev.retain_climbing_field_command() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'climbing field basis and intent are immutable'; END $$;
CREATE TRIGGER climbing_field_basis_immutable BEFORE UPDATE OR DELETE ON rockdev.climbing_field_bases
 FOR EACH ROW EXECUTE FUNCTION rockdev.retain_climbing_field_command();
CREATE TRIGGER climbing_field_intent_immutable BEFORE UPDATE OR DELETE ON rockdev.climbing_field_intents
 FOR EACH ROW EXECUTE FUNCTION rockdev.retain_climbing_field_command();
REVOKE ALL ON FUNCTION rockdev.retain_climbing_field_command() FROM PUBLIC;
REVOKE ALL ON rockdev.climbing_field_bases,rockdev.climbing_field_intents FROM PUBLIC;
GRANT SELECT,INSERT ON rockdev.climbing_field_bases,rockdev.climbing_field_intents TO rockdev_api;
GRANT SELECT ON rockdev.climbing_field_bases,rockdev.climbing_field_intents TO rockdev_operator;
