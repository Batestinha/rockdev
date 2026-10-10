-- ONLY for a disposable test database, after migration 235 and before 236.
-- Deliberately synthetic; never use this as production geographic evidence.
INSERT INTO rockdev.discovery_boundary_imports(id,dataset,source_url,status,expected_features,sha256)
 VALUES('10000000-0000-4000-8000-000000000236','ARRABIDA','https://fixture.invalid/isolated-migration-boundary','IMPORTING',1,repeat('a',64));
INSERT INTO rockdev.discovery_boundary_features(import_id,feature_id,properties,geometry)
 VALUES('10000000-0000-4000-8000-000000000236','fixture','{"fixture":true}',ST_Multi(ST_MakeEnvelope(-9.1,38.4,-8.9,38.6,4326)));
INSERT INTO rockdev.discovery_boundary_pages(import_id,page_key,source_url,sha256,identifiers,feature_count,acquired_at)
 VALUES('10000000-0000-4000-8000-000000000236','fixture','https://fixture.invalid/isolated-migration-boundary',repeat('a',64),'["fixture"]',1,clock_timestamp());
UPDATE rockdev.discovery_boundary_imports SET status='COMPLETE' WHERE id='10000000-0000-4000-8000-000000000236';
INSERT INTO rockdev.discovery_boundary_snapshots(id,dataset,name,sha256,feature_count,metadata,geometry)
 VALUES('10000000-0000-4000-8000-000000000236','ARRABIDA','SYNTHETIC isolated migration fixture',repeat('a',64),1,
   '{"fixture":true}',ST_Multi(ST_MakeEnvelope(-9.1,38.4,-8.9,38.6,4326)));
