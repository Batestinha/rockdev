-- Keep existing v5/v6 bundles readable while admitting frozen LNEG v7 packets.
SELECT pg_advisory_xact_lock(hashtextextended('rockdev:national-pack-admission',0));
SELECT pg_advisory_xact_lock(hashtextextended('rockdev:map-pack-store',0));
ALTER TABLE rockdev.national_map_pack_requests DROP CONSTRAINT national_map_pack_requests_current_plan;
ALTER TABLE rockdev.national_map_pack_requests ADD CONSTRAINT national_map_pack_requests_current_plan CHECK ((
  plan->>'packId'=id::text AND plan->>'schemaVersion' IN ('5','6','7')
  AND plan->>'contract'='topomare.rockdev.map-pack-plan.v'||(plan->>'schemaVersion')
  AND plan->'request'->>'schemaVersion'=plan->>'schemaVersion'
  AND plan->'mapLayers'->>'contract'='topomare.rockdev.map-layers.v1'
  AND plan->'scanCoverage'->>'contract'='topomare.rockdev.discovery-coverage.v7'
  AND jsonb_typeof(plan->'geographicSearch')='object'
  AND (plan->>'schemaVersion'='5' OR jsonb_typeof(plan->'geology')='object')
) IS TRUE) NOT VALID;
ALTER TABLE rockdev.national_map_pack_publications DROP CONSTRAINT national_map_pack_publications_current_manifest;
ALTER TABLE rockdev.national_map_pack_publications ADD CONSTRAINT national_map_pack_publications_current_manifest CHECK ((
  manifest->'plan'->>'packId'=pack_id::text AND manifest->>'schemaVersion' IN ('5','6','7')
  AND manifest->>'contract'='topomare.rockdev.map-pack.v'||(manifest->>'schemaVersion')
) IS TRUE) NOT VALID;
