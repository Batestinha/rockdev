-- Migration 195 wrapped the retained native completion functions so the
-- protected photo is frozen only for the duration of each native mutation.
-- Renaming those functions retained their direct worker ACLs.  The wrappers
-- are SECURITY DEFINER and are the only supported worker boundary, so remove
-- direct access to the retained implementations.

REVOKE ALL ON FUNCTION rockdev.complete_drawpile_document_provision_legacy_evidence(
  bigint,text,text,integer,text,uuid,text,bigint,jsonb
) FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.complete_drawpile_route_layer_legacy_evidence(
  bigint,text,text,integer,text,uuid,uuid,text,bigint,jsonb
) FROM PUBLIC;
REVOKE ALL ON FUNCTION rockdev.complete_drawpile_topo_contribution_legacy_evidence(
  bigint,text,text,integer,text,uuid,uuid,bigint,jsonb
) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='rockdev_drawpile_worker') THEN
    REVOKE ALL ON FUNCTION rockdev.complete_drawpile_document_provision_legacy_evidence(
      bigint,text,text,integer,text,uuid,text,bigint,jsonb
    ) FROM rockdev_drawpile_worker;
    REVOKE ALL ON FUNCTION rockdev.complete_drawpile_route_layer_legacy_evidence(
      bigint,text,text,integer,text,uuid,uuid,text,bigint,jsonb
    ) FROM rockdev_drawpile_worker;
    REVOKE ALL ON FUNCTION rockdev.complete_drawpile_topo_contribution_legacy_evidence(
      bigint,text,text,integer,text,uuid,uuid,bigint,jsonb
    ) FROM rockdev_drawpile_worker;
  END IF;
END;
$$;
