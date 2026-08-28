ALTER FUNCTION rockdev.require_mergin_operation_resource_finalization(bigint, bigint, uuid)
  RENAME TO require_mergin_operation_resource_mutation_finalization;

CREATE FUNCTION rockdev.require_mergin_operation_resource_reassertion(
  target_operation_id bigint,
  target_resource_audit_event_id bigint,
  target_actor_user_id uuid
)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_operation rockdev.mergin_provisioning_operations%ROWTYPE;
  target_provider_namespace text;
  selected_operation record;
  target_event rockdev.audit_events%ROWTYPE;
  existing_resource_audit_event_id bigint;
BEGIN
  SELECT operation AS operation_row, run.provider_namespace
    INTO selected_operation
    FROM rockdev.mergin_provisioning_operations AS operation
   JOIN rockdev.mergin_provisioning_runs AS run ON run.id = operation.run_id
   WHERE operation.id = target_operation_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin resource reassertion operation was not found';
  END IF;
  target_operation := selected_operation.operation_row;
  target_provider_namespace := selected_operation.provider_namespace;
  IF target_operation.status <> 'CE_VERIFIED'
     OR target_operation.outcome <> 'APPLIED' THEN
    RAISE EXCEPTION 'Mergin resource reassertion requires an applied CE-verified operation';
  END IF;
  PERFORM rockdev.require_mergin_current_admin(target_actor_user_id);
  SELECT * INTO target_event
    FROM rockdev.audit_events
   WHERE id = target_resource_audit_event_id
     AND actor_user_id = target_actor_user_id
     AND action = 'rockdev.mergin.provisioning_operation.resource_reasserted'
     AND target_type = 'rockdev.mergin_provisioning_operation'
     AND target_id = target_operation.id::text;
  IF NOT FOUND
     OR NOT rockdev.mergin_jsonb_has_exact_keys(
       target_event.detail,
       ARRAY[
         'existingResourceAuditEventId', 'operationKey', 'operationType',
         'providerNamespace', 'provisioningOperationId', 'runId'
       ]
     )
     OR target_event.detail ->> 'runId' IS DISTINCT FROM target_operation.run_id::text
     OR target_event.detail ->> 'operationKey' IS DISTINCT FROM target_operation.operation_key
     OR target_event.detail ->> 'operationType' IS DISTINCT FROM target_operation.operation_type
     OR target_event.detail ->> 'providerNamespace' IS DISTINCT FROM target_provider_namespace
     OR target_event.detail ->> 'provisioningOperationId' IS DISTINCT FROM target_operation.id::text
     OR (target_event.detail ->> 'existingResourceAuditEventId') !~ '^[1-9][0-9]*$' THEN
    RAISE EXCEPTION 'Mergin resource reassertion audit is not exactly bound';
  END IF;
  existing_resource_audit_event_id :=
    (target_event.detail ->> 'existingResourceAuditEventId')::bigint;

  IF target_operation.operation_type = 'ACCOUNT_CREATE' THEN
    IF NOT EXISTS (
      SELECT 1 FROM rockdev.mergin_account_projections AS account
       WHERE account.user_id = target_operation.target_user_id
         AND account.provider_namespace = target_provider_namespace
         AND account.active
         AND account.mergin_username = target_operation.intent ->> 'merginUsername'
         AND account.credential_secret_ref = target_operation.intent ->> 'credentialSecretRef'
         AND account.upstream_user_id::text = target_operation.ce_evidence ->> 'upstreamUserId'
         AND account.provisioning_audit_event_id = existing_resource_audit_event_id
    ) THEN
      RAISE EXCEPTION 'Mergin account creation reassertion conflicts with immutable state';
    END IF;
  ELSIF target_operation.operation_type = 'ACCOUNT_DISABLE' THEN
    IF NOT EXISTS (
      SELECT 1 FROM rockdev.mergin_account_projections AS account
       WHERE account.user_id = target_operation.target_user_id
         AND account.provider_namespace = target_provider_namespace
         AND NOT account.active
         AND account.mergin_username = target_operation.intent ->> 'merginUsername'
         AND account.revocation_reason = target_operation.intent ->> 'reason'
         AND account.upstream_user_id::text = target_operation.ce_evidence ->> 'upstreamUserId'
         AND account.revocation_audit_event_id = existing_resource_audit_event_id
    ) THEN
      RAISE EXCEPTION 'Mergin account disablement reassertion conflicts with immutable state';
    END IF;
  ELSIF target_operation.operation_type = 'PROJECT_CREATE' THEN
    IF NOT EXISTS (
      SELECT 1 FROM rockdev.mergin_projects AS project
       WHERE project.id = target_operation.target_project_id
         AND project.provider_namespace = target_provider_namespace
         AND project.enabled
         AND project.project_path = target_operation.intent ->> 'projectPath'
         AND project.field_schema_version = target_operation.intent ->> 'fieldSchemaVersion'
         AND project.upstream_project_id::text = target_operation.ce_evidence ->> 'upstreamProjectId'
         AND project.registration_audit_event_id = existing_resource_audit_event_id
    ) THEN
      RAISE EXCEPTION 'Mergin project creation reassertion conflicts with immutable state';
    END IF;
  ELSIF target_operation.operation_type = 'MEMBERSHIP_GRANT' THEN
    IF NOT EXISTS (
      SELECT 1
        FROM rockdev.mergin_project_memberships AS membership
        JOIN rockdev.mergin_projects AS project ON project.id = membership.project_id
       WHERE membership.project_id = target_operation.target_project_id
         AND membership.user_id = target_operation.target_user_id
         AND project.provider_namespace = target_provider_namespace
         AND membership.active
         AND membership.mergin_username = target_operation.intent ->> 'merginUsername'
         AND membership.role = target_operation.intent ->> 'role'
         AND membership.upstream_user_id::text = target_operation.ce_evidence ->> 'upstreamUserId'
         AND membership.grant_audit_event_id = existing_resource_audit_event_id
    ) THEN
      RAISE EXCEPTION 'Mergin membership grant reassertion conflicts with immutable state';
    END IF;
  ELSIF target_operation.operation_type = 'MEMBERSHIP_REVOKE' THEN
    IF NOT EXISTS (
      SELECT 1
        FROM rockdev.mergin_project_memberships AS membership
        JOIN rockdev.mergin_projects AS project ON project.id = membership.project_id
       WHERE membership.project_id = target_operation.target_project_id
         AND membership.user_id = target_operation.target_user_id
         AND project.provider_namespace = target_provider_namespace
         AND NOT membership.active
         AND membership.mergin_username = target_operation.intent ->> 'merginUsername'
         AND membership.role = target_operation.intent ->> 'role'
         AND membership.revocation_reason = target_operation.intent ->> 'reason'
         AND membership.upstream_user_id::text = target_operation.ce_evidence ->> 'upstreamUserId'
         AND membership.revocation_audit_event_id = existing_resource_audit_event_id
    ) THEN
      RAISE EXCEPTION 'Mergin membership revocation reassertion conflicts with immutable state';
    END IF;
  ELSE
    RAISE EXCEPTION 'unsupported Mergin resource reassertion operation';
  END IF;
END;
$$;

CREATE FUNCTION rockdev.require_mergin_operation_resource_finalization(
  target_operation_id bigint,
  target_resource_audit_event_id bigint,
  target_actor_user_id uuid
)
RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM rockdev.audit_events
     WHERE id = target_resource_audit_event_id
       AND action = 'rockdev.mergin.provisioning_operation.resource_reasserted'
  ) THEN
    PERFORM rockdev.require_mergin_operation_resource_reassertion(
      target_operation_id,
      target_resource_audit_event_id,
      target_actor_user_id
    );
    RETURN;
  END IF;
  PERFORM rockdev.require_mergin_operation_resource_mutation_finalization(
    target_operation_id,
    target_resource_audit_event_id,
    target_actor_user_id
  );
END;
$$;

CREATE FUNCTION rockdev.finalize_mergin_provisioning_reassertion(
  target_operation_id bigint,
  target_actor_user_id uuid
)
RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  target_operation rockdev.mergin_provisioning_operations%ROWTYPE;
  target_provider_namespace text;
  selected_operation record;
  existing_resource_audit_event_id bigint;
  reassertion_event_id bigint;
BEGIN
  SELECT operation AS operation_row, run.provider_namespace
    INTO selected_operation
    FROM rockdev.mergin_provisioning_operations AS operation
    JOIN rockdev.mergin_provisioning_runs AS run ON run.id = operation.run_id
   WHERE operation.id = target_operation_id
   FOR UPDATE OF operation;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Mergin provisioning reassertion operation was not found';
  END IF;
  target_operation := selected_operation.operation_row;
  target_provider_namespace := selected_operation.provider_namespace;
  IF target_operation.status <> 'CE_VERIFIED'
     OR target_operation.outcome <> 'APPLIED' THEN
    RAISE EXCEPTION 'Mergin provisioning reassertion requires an applied CE-verified operation';
  END IF;
  PERFORM rockdev.require_mergin_current_admin(target_actor_user_id);
  existing_resource_audit_event_id := CASE target_operation.operation_type
    WHEN 'ACCOUNT_CREATE' THEN (
      SELECT provisioning_audit_event_id FROM rockdev.mergin_account_projections
       WHERE user_id = target_operation.target_user_id
    )
    WHEN 'ACCOUNT_DISABLE' THEN (
      SELECT revocation_audit_event_id FROM rockdev.mergin_account_projections
       WHERE user_id = target_operation.target_user_id
    )
    WHEN 'PROJECT_CREATE' THEN (
      SELECT registration_audit_event_id FROM rockdev.mergin_projects
       WHERE id = target_operation.target_project_id
    )
    WHEN 'MEMBERSHIP_GRANT' THEN (
      SELECT grant_audit_event_id FROM rockdev.mergin_project_memberships
       WHERE project_id = target_operation.target_project_id
         AND user_id = target_operation.target_user_id
    )
    WHEN 'MEMBERSHIP_REVOKE' THEN (
      SELECT revocation_audit_event_id FROM rockdev.mergin_project_memberships
       WHERE project_id = target_operation.target_project_id
         AND user_id = target_operation.target_user_id
    )
  END;
  IF existing_resource_audit_event_id IS NULL THEN
    RAISE EXCEPTION 'Mergin provisioning reassertion lacks immutable resource evidence';
  END IF;
  INSERT INTO rockdev.audit_events (
    actor_user_id, action, target_type, target_id, detail
  ) VALUES (
    target_actor_user_id,
    'rockdev.mergin.provisioning_operation.resource_reasserted',
    'rockdev.mergin_provisioning_operation',
    target_operation.id::text,
    jsonb_build_object(
      'runId', target_operation.run_id,
      'operationKey', target_operation.operation_key,
      'operationType', target_operation.operation_type,
      'providerNamespace', target_provider_namespace,
      'provisioningOperationId', target_operation.id,
      'existingResourceAuditEventId', existing_resource_audit_event_id
    )
  ) RETURNING id INTO reassertion_event_id;
  PERFORM rockdev.finalize_mergin_provisioning_operation(
    target_operation.id,
    reassertion_event_id,
    target_actor_user_id
  );
  RETURN target_operation.id;
END;
$$;

REVOKE ALL ON FUNCTION
  rockdev.require_mergin_operation_resource_mutation_finalization(bigint, bigint, uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION
  rockdev.require_mergin_operation_resource_reassertion(bigint, bigint, uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION
  rockdev.require_mergin_operation_resource_finalization(bigint, bigint, uuid)
  FROM PUBLIC;
REVOKE ALL ON FUNCTION
  rockdev.finalize_mergin_provisioning_reassertion(bigint, uuid)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  rockdev.finalize_mergin_provisioning_reassertion(bigint, uuid)
  TO rockdev_operator;
