-- Disposable PostGIS fixture. The browser suite executes this in one rollback.
BEGIN;
SET LOCAL statement_timeout='15s';
INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
 VALUES('11111111-1111-4111-8111-111111111111','11111111-1111-4111-8111-111111111112',
 ST_Multi(ST_Transform(ST_MakeEnvelope(-1024,-1024,2048,2048,3763),4326)),repeat('b',64),repeat('b',64),
 '11111111-1111-4111-8111-111111111113',clock_timestamp());
INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count)
 VALUES('browser-water-fixture','https://fixture.invalid/water',repeat('c',64),clock_timestamp(),'ODbL-1.0','Synthetic browser fixture','{"state":"READY"}',100);
INSERT INTO rockdev.discovery_exclusion_features(snapshot_id,feature_id,kind,geometry,properties) VALUES
 ('browser-water-fixture','unnamed-lake','WATER',ST_Multi(ST_Transform(ST_Difference(ST_MakeEnvelope(0,0,256,256,3763),ST_MakeEnvelope(64,64,128,128,3763)),4326)),'{"verifiedFootprint":true}'),
 ('browser-water-fixture','legacy-reservoir','WATER',ST_Multi(ST_Transform(ST_MakeEnvelope(200,0,350,256,3763),4326)),'{"verifiedFootprint":true}'),
 ('browser-water-fixture','river-area','WATER',ST_Multi(ST_Transform(ST_MakeEnvelope(0,400,512,512,3763),4326)),'{"verifiedFootprint":true}'),
 ('browser-water-fixture','overlapping-settlement','SETTLEMENT',ST_Multi(ST_Transform(ST_MakeEnvelope(300,0,400,256,3763),4326)),'{"verifiedFootprint":true}');
INSERT INTO rockdev.discovery_water_snapshots(snapshot_id,source_sha256,receipt,territories)
 VALUES('browser-water-fixture',repeat('c',64),'{"contract":"topomare.rockdev.osm-geographic-extraction.v6","counts":{"invalidWaterGeometry":0,"waterAreas":3}}',ARRAY['MAINLAND']);
CREATE TEMP TABLE browser_policy_checks(name text,passed boolean);
DO $$ DECLARE mask jsonb;old_mask jsonb;g geometry;failed boolean;BEGIN
 old_mask:=rockdev.discovery_policy_mask('[0,0,512,512]',3763,256,'{}','browser-water-fixture','11111111-1111-4111-8111-111111111111');
 mask:=rockdev.discovery_policy_mask('[0,0,512,512]',3763,256,'{}','browser-water-fixture','11111111-1111-4111-8111-111111111111','browser-water-fixture');
 g:=ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(mask->'geometry'),4326),3763);
 INSERT INTO browser_policy_checks VALUES
 ('versioned-components',mask->>'version'='mandatory-exclusion-v2' AND jsonb_array_length(mask->'components')=3),
 ('union-without-double-counting',abs((mask->>'excludedCoreSquareMetres')::float-155648)<.1),
 ('unnamed-lake-excluded',ST_Covers(g,ST_SetSRID(ST_Point(20,20),3763))),
 ('island-remains-eligible',NOT ST_Covers(g,ST_SetSRID(ST_Point(96,96),3763))),
 ('urban-rule-retained',ST_Covers(g,ST_SetSRID(ST_Point(375,100),3763))),
 ('partial-cell-eligible',NOT (mask->>'fullyExcluded')::boolean),
 ('legacy-mask-reader-retained',abs((old_mask->>'excludedCoreSquareMetres')::float-25600)<.1);
 mask:=rockdev.discovery_policy_mask('[10,10,32,32]',3763,256,'{}','browser-water-fixture','11111111-1111-4111-8111-111111111111','browser-water-fixture');
 INSERT INTO browser_policy_checks VALUES('fully-excluded-cell',(mask->>'fullyExcluded')::boolean);
 mask:=rockdev.discovery_policy_mask('[80,80,100,100]',3763,256,'{}','browser-water-fixture','11111111-1111-4111-8111-111111111111','browser-water-fixture');
 INSERT INTO browser_policy_checks VALUES('island-cell',NOT (mask->>'fullyExcluded')::boolean AND (mask->>'excludedCoreSquareMetres')::float<.001);
 mask:=rockdev.discovery_policy_mask('[1900,0,2412,512]',3763,256,'{}','browser-water-fixture','11111111-1111-4111-8111-111111111111','browser-water-fixture');
 g:=ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(mask->'geometry'),4326),3763);
 INSERT INTO browser_policy_checks VALUES('sea-exclusion-retained',ST_Covers(g,ST_SetSRID(ST_Point(2300,100),3763)) AND NOT ST_Covers(g,ST_SetSRID(ST_Point(1950,100),3763)));
 failed:=false;BEGIN
  PERFORM rockdev.discovery_policy_mask('[0,0,512,512]',3763,256,'{}','browser-water-fixture','11111111-1111-4111-8111-111111111111','missing');
 EXCEPTION WHEN OTHERS THEN failed:=SQLERRM LIKE 'WATER_SNAPSHOT_REQUIRED:%';END;
 INSERT INTO browser_policy_checks VALUES('missing-water-blocks',failed);
 failed:=false;BEGIN
  UPDATE rockdev.discovery_water_snapshots SET source_sha256=repeat('d',64) WHERE snapshot_id='browser-water-fixture';
 EXCEPTION WHEN OTHERS THEN failed:=true;END;
 INSERT INTO browser_policy_checks VALUES('water-receipt-immutable',failed);
 failed:=false;BEGIN
  PERFORM rockdev.activate_point_cloud_policy(repeat('e',64),'sha256:'||repeat('f',64),'browser-water-fixture');
 EXCEPTION WHEN OTHERS THEN failed:=SQLERRM LIKE 'POINT_BOOTSTRAP_REQUIRED:%';END;
 INSERT INTO browser_policy_checks VALUES('missing-release-receipt-blocks-activation',failed);
END $$;
SELECT jsonb_agg(jsonb_build_object('name',name,'passed',passed) ORDER BY name) FROM browser_policy_checks;
ROLLBACK;
