-- Receiving terrain and residual-rock prospects keep their actual source
-- extent, including masked interior areas. Ordinary hierarchy outlines retain
-- their existing single-ring invariant.
ALTER TABLE rockdev.development_place_containers DROP CONSTRAINT development_place_containers_footprint_check1;
ALTER TABLE rockdev.development_place_containers ADD CONSTRAINT development_place_containers_footprint_check1
 CHECK(kind='SEARCH_AREA' OR ST_NumInteriorRings(footprint)=0);
