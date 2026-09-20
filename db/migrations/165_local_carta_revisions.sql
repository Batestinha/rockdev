ALTER TABLE rockdev.lneg_carta_releases ADD COLUMN revision bigserial UNIQUE;
CREATE TABLE rockdev.lneg_carta_activations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,release_id uuid NOT NULL REFERENCES rockdev.lneg_carta_releases,
  actor_user_id uuid NOT NULL,created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TRIGGER lneg_carta_activations_immutable BEFORE UPDATE OR DELETE ON rockdev.lneg_carta_activations
  FOR EACH ROW EXECUTE FUNCTION rockdev.national_immutable_record();
CREATE TRIGGER lneg_carta_activations_no_truncate BEFORE TRUNCATE ON rockdev.lneg_carta_activations
  FOR EACH STATEMENT EXECUTE FUNCTION rockdev.national_immutable_record();
DO $$ BEGIN
IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 GRANT SELECT,INSERT ON rockdev.lneg_carta_activations TO rockdev_api;
 GRANT USAGE,SELECT ON SEQUENCE rockdev.lneg_carta_releases_revision_seq,rockdev.lneg_carta_activations_id_seq TO rockdev_api;
END IF;
END $$;
