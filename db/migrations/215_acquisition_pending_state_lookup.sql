-- Interactive readiness checks probe in-flight cells before evaluating the
-- national geographic frontier.
CREATE INDEX national_acquisition_pending_state_lookup
  ON rockdev.national_acquisition_cells(state,retry_after,lease_until)
  WHERE state IN ('QUEUED','PREVIEW','DOWNLOAD','REGISTER');
