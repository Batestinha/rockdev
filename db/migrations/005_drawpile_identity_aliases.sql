-- Authorization is decided by the Platform provider before this function is
-- called. Rockdev retains only opaque actor identity and exact local evidence.
CREATE SEQUENCE rockdev.drawpile_identity_alias_sequence AS bigint
  START WITH 1
  INCREMENT BY 1
  NO CYCLE;

CREATE TABLE rockdev.drawpile_identity_aliases (
  user_id uuid PRIMARY KEY,
  alias text NOT NULL CHECK (
    alias ~ '^[a-z0-9_-]{22}$' AND alias = lower(alias)
  ),
  alias_casefolded text GENERATED ALWAYS AS (lower(alias)) STORED,
  provisioned_by_user_id uuid NOT NULL,
  provisioning_audit_event_id bigint NOT NULL UNIQUE
    REFERENCES rockdev.audit_events(id) ON DELETE RESTRICT,
  provisioned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (alias_casefolded)
);

CREATE FUNCTION rockdev.validate_drawpile_identity_alias_audit()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM rockdev.audit_events AS event
    WHERE event.id = NEW.provisioning_audit_event_id
      AND event.actor_user_id = NEW.provisioned_by_user_id
      AND event.action = 'drawpile.identity.provisioned'
      AND event.target_type = 'drawpile.identity'
      AND event.target_id = NEW.user_id::text
      AND event.detail ->> 'alias' = NEW.alias
      AND event.detail ->> 'method' = 'SEQUENCE_V1'
  ) THEN
    RAISE EXCEPTION 'Drawpile identity alias lacks its exact provisioning audit';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER rockdev_drawpile_identity_alias_requires_audit
BEFORE INSERT ON rockdev.drawpile_identity_aliases
FOR EACH ROW EXECUTE FUNCTION rockdev.validate_drawpile_identity_alias_audit();

CREATE TRIGGER rockdev_drawpile_identity_aliases_immutable
BEFORE UPDATE OR DELETE ON rockdev.drawpile_identity_aliases
FOR EACH ROW EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE TRIGGER rockdev_drawpile_identity_aliases_reject_truncate
BEFORE TRUNCATE ON rockdev.drawpile_identity_aliases
FOR EACH STATEMENT EXECUTE FUNCTION rockdev.reject_immutable_row_change();

CREATE FUNCTION rockdev.provision_drawpile_identity_alias(
  target_user_id uuid,
  provisioner_user_id uuid
)
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  resolved_alias text;
  candidate_alias text;
  provisioning_event_id bigint;
BEGIN
  IF target_user_id IS NULL OR provisioner_user_id IS NULL THEN
    RAISE EXCEPTION 'Drawpile target and provisioner actor UUIDs are required';
  END IF;

  SELECT aliases.alias
  INTO resolved_alias
  FROM rockdev.drawpile_identity_aliases AS aliases
  WHERE aliases.user_id = target_user_id;

  IF resolved_alias IS NOT NULL THEN
    RETURN resolved_alias;
  END IF;

  LOOP
    candidate_alias := 'tm_' || lpad(
      to_hex(nextval('rockdev.drawpile_identity_alias_sequence')),
      19,
      '0'
    );

    BEGIN
      INSERT INTO rockdev.audit_events (
        actor_user_id, action, target_type, target_id, detail
      ) VALUES (
        provisioner_user_id,
        'drawpile.identity.provisioned',
        'drawpile.identity',
        target_user_id::text,
        jsonb_build_object('alias', candidate_alias, 'method', 'SEQUENCE_V1')
      )
      RETURNING id INTO provisioning_event_id;

      INSERT INTO rockdev.drawpile_identity_aliases (
        user_id, alias, provisioned_by_user_id, provisioning_audit_event_id
      ) VALUES (
        target_user_id, candidate_alias, provisioner_user_id, provisioning_event_id
      )
      RETURNING alias INTO resolved_alias;
    EXCEPTION WHEN unique_violation THEN
      resolved_alias := NULL;
    END;

    IF resolved_alias IS NOT NULL THEN
      RETURN resolved_alias;
    END IF;

    SELECT aliases.alias
    INTO resolved_alias
    FROM rockdev.drawpile_identity_aliases AS aliases
    WHERE aliases.user_id = target_user_id;

    IF resolved_alias IS NOT NULL THEN
      RETURN resolved_alias;
    END IF;
  END LOOP;
END;
$$;

COMMENT ON TABLE rockdev.drawpile_identity_aliases IS
  'Immutable local Drawpile aliases keyed by opaque Platform user UUID.';
