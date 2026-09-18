-- Keep v1 history and admit compound physical edits with their exact final revision.
CREATE OR REPLACE FUNCTION rockdev.validate_place_action_detail()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, rockdev, public AS $$
DECLARE action_id uuid; place_id uuid; actor_id uuid; request_hash text; evidence_hash text;
  previous_revision bigint; resulting_revision bigint; action_time timestamptz; action_source text;
  detail_keys text[] := ARRAY['schemaVersion','contract','detailId','actionId','actionSource','placeId','actor','reason',
    'beforeAggregateRevision','afterAggregateRevision','requestSha256','sourceEvidenceSha256','occurredAt'];
BEGIN
  IF NEW.place_action_id IS NOT NULL THEN
    action_source := 'PLACE';
    SELECT id,target_place_id,actor_user_id,request_sha256,previous_aggregate_revision,aggregate_revision,occurred_at
      INTO STRICT action_id,place_id,actor_id,request_hash,previous_revision,resulting_revision,action_time
      FROM rockdev.place_actions WHERE id=NEW.place_action_id;
  ELSIF NEW.boulder_action_id IS NOT NULL THEN
    action_source := 'BOULDER';
    SELECT id,target_boulder_id,actor_user_id,request_sha256,previous_aggregate_revision,aggregate_revision,occurred_at
      INTO STRICT action_id,place_id,actor_id,request_hash,previous_revision,resulting_revision,action_time
      FROM rockdev.boulder_place_actions WHERE id=NEW.boulder_action_id;
  ELSIF NEW.correction_action_id IS NOT NULL THEN
    action_source := 'CORRECTION';
    SELECT id,coalesce(container_place_id,boulder_id),actor_user_id,request_sha256,expected_aggregate_revision,
      expected_aggregate_revision+1,occurred_at
      INTO STRICT action_id,place_id,actor_id,request_hash,previous_revision,resulting_revision,action_time
      FROM rockdev.place_correction_actions WHERE id=NEW.correction_action_id;
  ELSE
    action_source := 'MERGIN_COMMAND';
    SELECT id,coalesce(container_place_id,boulder_id),actor_user_id,request_sha256,expected_aggregate_revision,
      created_at,basis_sha256 INTO STRICT action_id,place_id,actor_id,request_hash,previous_revision,action_time,evidence_hash
      FROM rockdev.place_mergin_commands WHERE id=NEW.mergin_command_id;
    IF NEW.detail->>'reason' IS DISTINCT FROM (SELECT request->>'reason' FROM rockdev.place_mergin_commands WHERE id=action_id) THEN
      RAISE EXCEPTION 'command action detail changed the retained reason';
    END IF;
  END IF;
  IF (NEW.detail ?& detail_keys AND NEW.detail - detail_keys = '{}'::jsonb
    AND ((NEW.detail->'schemaVersion' = '1'::jsonb AND NEW.detail->>'contract' = 'topomare.rockdev.place-action-detail.v1')
      OR (NEW.detail->'schemaVersion' = '2'::jsonb AND NEW.detail->>'contract' = 'topomare.rockdev.place-action-detail.v2'))
    AND NEW.detail->>'detailId' = NEW.id::text AND NEW.detail->>'actionId' = action_id::text
    AND NEW.detail->>'placeId' = place_id::text AND NEW.detail->>'actionSource' = action_source
    AND NEW.detail->'actor' = jsonb_build_object('kind','PLATFORM_USER','subject',actor_id)
    AND NEW.detail->'beforeAggregateRevision' IS NOT DISTINCT FROM coalesce(to_jsonb(previous_revision),'null'::jsonb)
    AND NEW.detail->'afterAggregateRevision' IS NOT DISTINCT FROM coalesce(to_jsonb(resulting_revision),'null'::jsonb)
    AND NEW.detail->>'requestSha256' = request_hash
    AND NEW.detail->'sourceEvidenceSha256' IS NOT DISTINCT FROM coalesce(to_jsonb(evidence_hash),'null'::jsonb)
    AND jsonb_typeof(NEW.detail->'reason') = 'string' AND length(btrim(NEW.detail->>'reason')) BETWEEN 1 AND 2000
    AND NEW.detail->>'reason' = btrim(NEW.detail->>'reason')
    AND jsonb_typeof(NEW.detail->'occurredAt') = 'string' AND (NEW.detail->>'occurredAt')::timestamptz = action_time) IS NOT TRUE THEN
    RAISE EXCEPTION 'action detail must bind its exact retained action, actor and revisions';
  END IF;
  RETURN NEW;
END;
$$;
