-- Keep the immutable old numbering alongside its displayed image until the
-- first complete owner render is atomically promoted for that place.
CREATE OR REPLACE VIEW rockdev.current_problem_numbers AS
 SELECT legacy.* FROM rockdev.legacy_problem_numbers legacy WHERE NOT EXISTS(
  SELECT 1 FROM rockdev.climbing_render_states state
  JOIN rockdev.climbing_media_bindings binding ON binding.canonical_id=state.place_id
  JOIN rockdev.photo_submissions submission ON submission.boulder_id=binding.id
  JOIN rockdev.protected_photos photo ON photo.submission_id=submission.id
  JOIN rockdev.drawing_documents drawing ON drawing.photo_id=photo.id
  JOIN rockdev.topo_lines line ON line.drawing_document_id=drawing.id
  WHERE state.presentation_id IS NOT NULL AND line.id=legacy.problem_id
  UNION ALL
  SELECT 1 FROM rockdev.climbing_render_states state JOIN rockdev.climbing_cache problem
   ON problem.record->>'parentId'=state.place_id
  WHERE state.presentation_id IS NOT NULL AND (problem.id=legacy.problem_id::text OR legacy.problem_id::text=ANY(problem.aliases))
 )
 UNION ALL SELECT key::uuid problem_id,value::integer number FROM rockdev.climbing_render_states state
 JOIN rockdev.climbing_render_presentations snapshot ON snapshot.id=state.presentation_id CROSS JOIN LATERAL jsonb_each_text(snapshot.numbers)
 WHERE key~'^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$';
