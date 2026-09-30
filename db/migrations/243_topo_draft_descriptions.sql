-- An active problem can be an unfinished draft. Completion is established by
-- non-whitespace text and verified visible pixels on its own logical layer at
-- publication time; archive state remains independent of completion.
-- Existing descriptions and immutable published evidence are not rewritten.
ALTER TABLE rockdev.topo_lines
  DROP CONSTRAINT rockdev_topo_line_description_required,
  ADD CONSTRAINT rockdev_topo_line_draft_description CHECK (
    state<>'ACTIVE' OR (description IS NOT NULL AND char_length(description)<=10000)
  ) NOT VALID;
