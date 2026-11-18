-- RockExplorer represents a genuinely absent climb name as an empty string.
-- The native binding trigger writes the exact owner value onto its topo line.
ALTER TABLE rockdev.topo_lines
  DROP CONSTRAINT rockdev_topo_line_optional_problem_name,
  ADD CONSTRAINT rockdev_topo_line_optional_problem_name CHECK (
    problem_name IS NULL
    OR length(btrim(problem_name)) BETWEEN 1 AND 240
    OR (canonical_problem_id IS NOT NULL AND problem_name = '')
  );
