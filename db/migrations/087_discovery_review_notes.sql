ALTER TABLE rockdev.discovery_observations DROP CONSTRAINT discovery_observations_method_check;
ALTER TABLE rockdev.discovery_observations ADD CONSTRAINT discovery_observations_method_check
  CHECK(method IN ('FIELD','IMAGERY','TERRAIN','REVIEW'));
ALTER TABLE rockdev.discovery_observations ADD CONSTRAINT discovery_note_is_uncertain
  CHECK(method<>'REVIEW' OR presence='UNCERTAIN');
