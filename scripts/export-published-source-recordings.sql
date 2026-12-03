-- Read-only qualification evidence from RockDev. Pass an array of at most 512
-- public (climb, revision, PNG, background) identities as the psql variable
-- publications. Only the immutable source ink for these exact cuts is returned.
WITH input AS (SELECT :'publications'::jsonb requested), cuts AS (
  SELECT cut.* FROM input CROSS JOIN LATERAL jsonb_to_recordset(requested)
    cut(climb text,revision uuid,png text,background text)
  WHERE jsonb_array_length(requested) BETWEEN 1 AND 512
)
SELECT json_build_object('climb',cut.climb,'revision',r.id,'png',r.rendered_png_sha256,
  'background',cut.background,'line',l.id,'semanticLayer',l.semantic_layer_id,
  'layerPixels',r.verification_result#>>ARRAY['activeLinePixelCounts',l.id::text],
  'operation',c.journal_operation_id,'recording',t.sha256,'bytes',encode(t.bytes,'base64'),
  'markup',m.markup)
FROM cuts cut JOIN rockdev.drawing_revisions r ON r.id=cut.revision AND r.verified
JOIN rockdev.topo_lines l ON l.drawing_document_id=r.drawing_document_id AND l.canonical_problem_id=cut.climb
JOIN LATERAL jsonb_array_elements(r.active_line_mapping) mapping ON mapping->>'problemId'=l.id::text
  AND l.semantic_layer_id=(mapping->>'semanticLayerId')::uuid
JOIN rockdev.topo_line_contributions c ON c.line_id=l.id AND c.journal_operation_id=l.mutation_id
  AND c.source_import AND c.state='APPLIED' AND c.applied_at<=r.verified_at
JOIN rockdev.offline_markup_recordings_v9 t ON t.contribution_id=coalesce(c.source_reset_replay_of,c.id)
  AND t.operation_id=c.journal_operation_id
  AND t.line_id=l.id AND t.sha256=c.recording_sha256
JOIN LATERAL (SELECT markup FROM rockdev.source_topo_import_lines WHERE operation_id=l.mutation_id
  UNION ALL SELECT markup FROM rockdev.source_topo_restyle_lines WHERE operation_id=l.mutation_id) m ON true
WHERE r.rendered_png_sha256=cut.png AND r.verification_result#>>'{background,blobSha256}'=cut.background
  AND (r.verification_result->>'exactPrefixVerified')::boolean
  AND (r.verification_result->>'activeLineMappingVerified')::boolean
ORDER BY cut.climb,r.id;
