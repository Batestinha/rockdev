-- Migration execution uses the dedicated Rockdev owner role. Reassert the
-- schema-wide closed-function default for that owner and close the two trigger
-- functions created by migration 025.

ALTER DEFAULT PRIVILEGES IN SCHEMA rockdev
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

REVOKE ALL ON FUNCTION
  rockdev.protect_mergin_browser_session_handoff(),
  rockdev.reject_mergin_browser_session_handoff_truncate()
FROM PUBLIC;
