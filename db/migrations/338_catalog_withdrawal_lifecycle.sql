-- Withdrawal removes the source observation. It is not a field finding that a
-- Boulder is busted, and must not be converted into a negative training label.
ALTER TABLE rockdev.boulders DROP CONSTRAINT current_boulder_lifecycle;
ALTER TABLE rockdev.boulders ADD CONSTRAINT current_boulder_lifecycle CHECK(place_epoch<>2 OR tombstoned_at IS NOT NULL OR
 (standalone_lifecycle::text IN('POTENTIAL_UNVISITED','BUSTED','DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED') AND
  (archived_at IS NULL OR standalone_lifecycle::text='BUSTED' OR archived_service='rockdev.catalog-import')));
