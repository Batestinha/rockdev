-- Nationwide scans must not make receipt registration search every scan payload.
CREATE INDEX discovery_acquisition_cell ON rockdev.discovery_source_acquisitions(cell_id);
CREATE INDEX discovery_registration_cell ON rockdev.discovery_jobs((payload->>'cellId'))
  WHERE kind='REGISTER_SOURCE' AND state<>'CANCELLED';
