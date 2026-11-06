-- After the owner cutover, attaching a native line does not rewrite the fenced
-- undrawn-problem history. That retained row must not count as a second problem.
CREATE OR REPLACE VIEW rockdev.legacy_problem_numbers AS
WITH drawn AS (
 SELECT line.id,photo.boulder_id,line.stable_code
 FROM rockdev.topo_lines line
 JOIN rockdev.drawing_documents drawing ON drawing.id=line.drawing_document_id
 JOIN rockdev.boulder_photo_sequence photo ON photo.drawing_document_id=drawing.id
 WHERE line.state='ACTIVE' AND line.archived_at IS NULL
), active AS (
 SELECT * FROM drawn
 UNION ALL
 SELECT problem.id,problem.boulder_id,problem.id::text
 FROM rockdev.undrawn_problems problem
 WHERE problem.boulder_id IS NOT NULL AND problem.archived_at IS NULL
   AND problem.drawing_document_id IS NULL
   AND NOT EXISTS(SELECT 1 FROM drawn WHERE drawn.id=problem.id)
), numbered AS (
 SELECT active.*,snapshot.numbers,(snapshot.numbers->>active.id::text)::integer AS number,
   count(*) FILTER(WHERE (snapshot.numbers->>active.id::text) IS NULL)
     OVER(PARTITION BY active.boulder_id ORDER BY active.stable_code,active.id) AS provisional
 FROM active
 LEFT JOIN rockdev.boulder_numbering_state state ON state.boulder_id=active.boulder_id
 LEFT JOIN rockdev.boulder_presentation_snapshots snapshot ON snapshot.id=state.presentation_id
)
SELECT id AS problem_id,
 coalesce(number::bigint,coalesce((SELECT max(value::integer) FROM jsonb_each_text(numbered.numbers)),0)+provisional)::integer AS number
FROM numbered;
