ALTER TABLE rockdev.development_place_containers DROP CONSTRAINT current_place_lifecycle;
ALTER TABLE rockdev.development_place_containers ADD CONSTRAINT current_place_lifecycle CHECK(tombstoned_at IS NOT NULL OR
 lifecycle::text IN('POTENTIAL_UNVISITED','BUSTED','DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED') OR
 (source_kind='CATALOG' AND lifecycle::text='ARCHIVED' AND catalog_archived_at IS NOT NULL));
