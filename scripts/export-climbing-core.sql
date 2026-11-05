-- Stream one JSON object per line with psql -XAtq. No whole-table JSON aggregate.
\set ON_ERROR_STOP on
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='60s';
SELECT jsonb_build_object('type','header','application','rockdev','capturedAt',clock_timestamp(),'watermark',txid_current_snapshot()::text,'producerId',(SELECT source_id FROM rockdev.fact_producer_identity WHERE singleton));
SELECT jsonb_build_object('type','containers','data',to_jsonb(t)-'label_point'-'footprint'||jsonb_build_object('label_point',ST_AsGeoJSON(t.label_point)::jsonb,'footprint',ST_AsGeoJSON(t.footprint)::jsonb)) FROM rockdev.development_place_containers t ORDER BY id;
SELECT jsonb_build_object('type','boulders','data',to_jsonb(t)-'location'||jsonb_build_object('location',ST_AsGeoJSON(t.location)::jsonb)) FROM rockdev.boulders t WHERE place_epoch=2 ORDER BY id;
SELECT jsonb_build_object('type','problems','data',to_jsonb(t)) FROM rockdev.undrawn_problems t ORDER BY id;
SELECT jsonb_build_object('type','topoLines','data',to_jsonb(t)) FROM rockdev.topo_lines t ORDER BY id;
SELECT jsonb_build_object('type','drawings','data',to_jsonb(t)) FROM rockdev.drawing_documents t ORDER BY id;
SELECT jsonb_build_object('type','presentedRevisions','data',to_jsonb(t)) FROM rockdev.presented_drawing_revisions t ORDER BY drawing_document_id;
SELECT jsonb_build_object('type','photos','data',to_jsonb(t)) FROM rockdev.protected_photos t ORDER BY id;
SELECT jsonb_build_object('type','photoSubmissions','data',to_jsonb(t)) FROM rockdev.photo_submissions t ORDER BY id;
SELECT jsonb_build_object('type','media','data',to_jsonb(t)) FROM rockdev.media_blobs t ORDER BY id;
SELECT jsonb_build_object('type','approaches','data',to_jsonb(t)) FROM rockdev.shared_approaches t ORDER BY id;
SELECT jsonb_build_object('type','parkings','data',to_jsonb(t)-'location'||jsonb_build_object('location',ST_AsGeoJSON(t.location)::jsonb)) FROM rockdev.access_parkings t ORDER BY id;
SELECT jsonb_build_object('type','parkingLinks','data',to_jsonb(t)) FROM rockdev.access_parking_place_links t ORDER BY parking_id,place_id;
SELECT jsonb_build_object('type','characteristics','data',to_jsonb(t)) FROM rockdev.subject_characteristics t ORDER BY subject_id,key;
SELECT jsonb_build_object('type','bindings','data',to_jsonb(t)) FROM rockdev.catalog_source_bindings t ORDER BY source_id,source_subject_id;
SELECT jsonb_build_object('type','areaAliases','data',to_jsonb(t)) FROM rockdev.catalog_area_aliases t ORDER BY source_id,source_subject_id;
SELECT jsonb_build_object('type','stageDecisions','data',to_jsonb(t)) FROM rockdev.physical_place_stage_decisions t ORDER BY created_at,id;
SELECT jsonb_build_object('type','presentations','data',to_jsonb(t)) FROM rockdev.boulder_presentation_snapshots t ORDER BY id;
SELECT jsonb_build_object('type','numbering','data',to_jsonb(t)) FROM rockdev.boulder_numbering_state t ORDER BY boulder_id;
SELECT jsonb_build_object('type','landmarks','data',to_jsonb(t)-'location'||jsonb_build_object('location',ST_AsGeoJSON(t.location)::jsonb)) FROM rockdev.catalog_source_landmarks t ORDER BY id;
SELECT jsonb_build_object('type','drawingRevisions','data',to_jsonb(t)) FROM rockdev.drawing_revisions t WHERE id IN(SELECT revision_id FROM rockdev.presented_drawing_revisions) ORDER BY id;
SELECT jsonb_build_object('type','photoOrders','data',to_jsonb(t)) FROM rockdev.boulder_photo_orders t ORDER BY boulder_id;
SELECT jsonb_build_object('type','problemNumbers','data',to_jsonb(t)) FROM rockdev.current_problem_numbers t ORDER BY problem_id;
SELECT jsonb_build_object('type','readiness','data',to_jsonb(t)) FROM rockdev.place_publication_readiness t ORDER BY place_id;
COMMIT;
