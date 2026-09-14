CREATE FUNCTION rockdev.discovery_context_assessment_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM rockdev.discovery_candidates c WHERE c.id=NEW.candidate_id AND c.object_id=NEW.object_id)
    OR (NEW.observation_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_observations o
      WHERE o.id=NEW.observation_id AND o.object_id=NEW.object_id)) THEN
    RAISE EXCEPTION 'context assessment must bind the same physical candidate and observation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.discovery_context_assessment_binding() FROM PUBLIC;
CREATE TRIGGER discovery_context_assessment_binding BEFORE INSERT ON rockdev.discovery_context_assessments
  FOR EACH ROW EXECUTE FUNCTION rockdev.discovery_context_assessment_binding();
