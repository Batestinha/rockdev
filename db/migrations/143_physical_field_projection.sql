-- Native field edits use the same immutable physical-stage evidence path.
GRANT SELECT ON rockdev.discovery_reviewed_objects,rockdev.discovery_boulder_links,
 rockdev.discovery_effective_observations,rockdev.discovery_models,rockdev.discovery_training_snapshots,
 rockdev.discovery_scenes,rockdev.discovery_scene_annotations,rockdev.discovery_context_epochs,
 rockdev.discovery_context_targets,rockdev.geology_snapshots,rockdev.geology_units,
 rockdev.geographic_search_snapshots,rockdev.discovery_exclusion_features,rockdev.discovery_area_exclusions,
 rockdev.discovery_current_road_corridor_packets,rockdev.discovery_current_road_corridors,
 rockdev.discovery_current_visual_surfaces TO rockdev_mergin_worker;
GRANT SELECT,INSERT ON rockdev.discovery_objects,rockdev.discovery_observations,
 rockdev.discovery_model_activations,rockdev.discovery_context_assessments TO rockdev_mergin_worker;

-- Derived groups and membership must return to the native file as immutable
-- projection intents, including records originally created in that file.
CREATE OR REPLACE FUNCTION rockdev.enqueue_container_field_projection()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  intent_id uuid := gen_random_uuid();
  snapshot jsonb;
  parent_feature_id uuid;
  feature_id uuid;
BEGIN
  IF current_user = 'rockdev_mergin_worker'
     AND current_setting('rockdev.suppress_field_projection', true) = 'on'
     AND NOT (TG_OP='UPDATE' AND (NEW.eligible_leaf_count IS DISTINCT FROM OLD.eligible_leaf_count
       OR NEW.advanced_leaf_count IS DISTINCT FROM OLD.advanced_leaf_count)) THEN
    RETURN NEW;
  END IF;
  IF NEW.tombstoned_at IS NOT NULL OR (NEW.source_kind <> 'DIRECT' AND NEW.source_project_id <> 'rockdev-field-v4') THEN RETURN NEW; END IF;
  feature_id := CASE WHEN NEW.source_kind='MERGIN' AND NEW.source_project_id='rockdev-field-v4' THEN NEW.source_feature_id ELSE NEW.id END;
  SELECT CASE
    WHEN parent.source_kind = 'MERGIN'
      AND parent.source_project_id = 'rockdev-field-v4'
      THEN parent.source_feature_id
    ELSE parent.id
  END INTO parent_feature_id
  FROM rockdev.development_place_containers AS parent
  WHERE parent.id = NEW.parent_id;
  snapshot := jsonb_build_object(
    'schemaVersion', 4,
    'fieldSchemaVersion', 'rockdev-field-v4',
    'projectionIntentId', intent_id,
    'sourceFeatureId', feature_id,
    'kind', NEW.kind,
    'parentFeatureId', parent_feature_id,
    'name', NEW.name,
    'lifecycle', NEW.lifecycle,
    'aggregateRevision', NEW.aggregate_revision,
    'geometryRevision', NEW.geometry_revision,
    'notes', NULL,
    'location', ST_AsGeoJSON(NEW.label_point, 9, 0)::jsonb,
    'observedAt', NEW.updated_at
  );
  INSERT INTO rockdev.field_projection_intents (
    id, target_project_id, field_schema_version, container_place_id,
    place_kind, place_aggregate_revision, place_geometry_revision,
    source_feature_id, assigned_actor_user_id, place_snapshot, intent_sha256
  ) VALUES (
    intent_id, 'rockdev-field-v4', 'rockdev-field-v4', NEW.id,
    NEW.kind::text, NEW.aggregate_revision, NEW.geometry_revision,
    feature_id, coalesce(NEW.created_by,NEW.projection_actor_user_id), snapshot, rockdev.canonical_json_sha256(snapshot)
  ) ON CONFLICT (target_project_id, source_feature_id, place_aggregate_revision) DO NOTHING;
  INSERT INTO rockdev.field_projection_work (intent_id)
  SELECT id FROM rockdev.field_projection_intents
  WHERE target_project_id = 'rockdev-field-v4'
    AND source_feature_id = feature_id
    AND place_aggregate_revision = NEW.aggregate_revision
  ON CONFLICT ON CONSTRAINT field_projection_work_pkey DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION rockdev.enqueue_boulder_field_projection()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  intent_id uuid := gen_random_uuid();
  snapshot jsonb;
  parent_feature_id uuid;
  feature_id uuid;
BEGIN
  IF current_user = 'rockdev_mergin_worker'
     AND current_setting('rockdev.suppress_field_projection', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF NEW.place_epoch <> 2 OR NEW.tombstoned_at IS NOT NULL
     OR (NEW.creation_origin <> 'DIRECT' AND NEW.source_project_id <> 'rockdev-field-v4') THEN RETURN NEW; END IF;
  feature_id := CASE WHEN NEW.creation_origin='MERGIN' AND NEW.source_project_id='rockdev-field-v4' THEN NEW.source_feature_id ELSE NEW.id END;
  SELECT CASE
    WHEN parent.source_kind = 'MERGIN'
      AND parent.source_project_id = 'rockdev-field-v4'
      THEN parent.source_feature_id
    ELSE parent.id
  END INTO parent_feature_id
  FROM rockdev.development_place_containers AS parent
  WHERE parent.id = NEW.parent_place_id;
  snapshot := jsonb_build_object(
    'schemaVersion', 4,
    'fieldSchemaVersion', 'rockdev-field-v4',
    'projectionIntentId', intent_id,
    'sourceFeatureId', feature_id,
    'kind', 'BOULDER',
    'parentFeatureId', parent_feature_id,
    'name', NEW.name,
    'lifecycle', NEW.standalone_lifecycle::text,
    'featureKind', NEW.feature_kind,
    'aggregateRevision', NEW.aggregate_revision,
    'geometryRevision', NEW.geometry_revision,
    'notes', NEW.notes,
    'location', CASE WHEN NEW.location IS NULL THEN NULL
      ELSE ST_AsGeoJSON(NEW.location, 9, 0)::jsonb END,
    'observedAt', NEW.updated_at
  );
  INSERT INTO rockdev.field_projection_intents (
    id, target_project_id, field_schema_version, boulder_id,
    place_kind, place_aggregate_revision, place_geometry_revision,
    source_feature_id, assigned_actor_user_id, place_snapshot, intent_sha256
  ) VALUES (
    intent_id, 'rockdev-field-v4', 'rockdev-field-v4', NEW.id,
    'BOULDER', NEW.aggregate_revision, NEW.geometry_revision,
    feature_id, NEW.created_by, snapshot, rockdev.canonical_json_sha256(snapshot)
  ) ON CONFLICT (target_project_id, source_feature_id, place_aggregate_revision) DO NOTHING;
  INSERT INTO rockdev.field_projection_work (intent_id)
  SELECT id FROM rockdev.field_projection_intents
  WHERE target_project_id = 'rockdev-field-v4'
    AND source_feature_id = feature_id
    AND place_aggregate_revision = NEW.aggregate_revision
  ON CONFLICT ON CONSTRAINT field_projection_work_pkey DO NOTHING;
  RETURN NEW;
END;
$$;

