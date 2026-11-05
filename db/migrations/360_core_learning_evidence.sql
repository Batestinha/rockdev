-- Core learning semantics apply equally to source-established and developed
-- places. Preserve observations and models; invalidate dependencies, not history.
CREATE FUNCTION rockdev.catalog_learning_evidence_withdrawn() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('rockdev:point-community-learning',0));
 UPDATE rockdev.discovery_point_rank_active active SET invalidated=true
 WHERE EXISTS(SELECT 1 FROM rockdev.discovery_point_rank_dependencies dependency
   WHERE dependency.model_sha256=active.model_sha256 AND dependency.observation_id=NEW.observation_id);
 UPDATE rockdev.discovery_use_feedback feedback SET state='QUEUED',updated_at=clock_timestamp()
 FROM rockdev.discovery_observations observation
 WHERE observation.id=NEW.observation_id AND feedback.object_id=observation.object_id;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.catalog_learning_evidence_withdrawn() FROM PUBLIC;
CREATE TRIGGER catalog_learning_evidence_withdrawn
 AFTER INSERT ON rockdev.catalog_source_observation_withdrawals
 FOR EACH ROW EXECUTE FUNCTION rockdev.catalog_learning_evidence_withdrawn();

-- Unknown accuracy was previously admitted as if it were precise. Withdraw only
-- those source labels for which the retained claim cannot support the 10 m bound.
INSERT INTO rockdev.catalog_source_observation_withdrawals(observation_id,sequence,reason)
 SELECT observation.id,head.sequence,'Rockexplorer learning rule: position uncertainty is unknown or exceeds 10 metres'
 FROM rockdev.discovery_observations observation
 JOIN rockdev.catalog_import_heads head ON head.revision_id::text=observation.observation->>'sourceRevisionId'
 WHERE observation.method='CATALOG_SOURCE' AND head.active
   AND (head.fact#>'{value,positionalUncertainty,horizontalMetres}' IS NULL
     OR head.fact#>'{value,positionalUncertainty,horizontalMetres}'='null'::jsonb
     OR (head.fact#>>'{value,positionalUncertainty,horizontalMetres}')::numeric>10)
 ON CONFLICT(observation_id) DO NOTHING;

UPDATE rockdev.discovery_point_rank_active active SET invalidated=true
 WHERE EXISTS(SELECT 1 FROM rockdev.discovery_point_rank_dependencies dependency
 JOIN rockdev.discovery_observations observation ON observation.id=dependency.observation_id
 WHERE dependency.model_sha256=active.model_sha256 AND observation.method='PLACE_STAGE'
   AND observation.presence='PRESENT'
   AND observation.observation->>'lifecycle' IS DISTINCT FROM 'DEVELOPMENT_ADVANCED');

-- Replay retained decisions and claims through the normal transactional queues.
-- No visit, source approval or new human decision is manufactured by migration.
INSERT INTO rockdev.discovery_place_match_queue(boulder_id)
 SELECT DISTINCT decision.place_id FROM rockdev.physical_place_stage_decisions decision
 JOIN rockdev.boulders place ON place.id=decision.place_id
 WHERE place.tombstoned_at IS NULL AND place.standalone_lifecycle='DEVELOPMENT_ADVANCED'
 ON CONFLICT(boulder_id) DO UPDATE SET state='QUEUED',updated_at=clock_timestamp();
INSERT INTO rockdev.catalog_import_queue(source_id,source_subject_id,sequence)
 SELECT source_id,source_subject_id,sequence FROM rockdev.catalog_source_bindings WHERE record_kind='BOULDER'
 ON CONFLICT(source_id,source_subject_id) DO UPDATE SET sequence=greatest(rockdev.catalog_import_queue.sequence,excluded.sequence);
