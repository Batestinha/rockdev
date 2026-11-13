-- What a search area searches for (user, 2026-11-12): boulders or cliffs. Its map marker is a magnifying glass
-- over a boulder or over a cliff. NULL reads as BOULDERS, so the areas saved before this keep their meaning.
ALTER TABLE rockdev.development_place_containers ADD COLUMN search_target text;
ALTER TABLE rockdev.development_place_containers ADD CONSTRAINT development_place_containers_search_target_check
  CHECK (search_target IS NULL OR (kind='SEARCH_AREA' AND search_target IN ('BOULDERS','CLIFFS')));
