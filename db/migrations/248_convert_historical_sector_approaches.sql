-- Retain historical routes, legs, provenance, mutations and issued journals.
-- A valid Sector route becomes one single-owner approach with the same identity
-- and exact saved geometry. Boulder routes require an explicit Sector choice.
CREATE FUNCTION rockdev.convert_historical_sector_approaches() RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE route record; entry record; parking record; original jsonb; payload jsonb;
  coordinates jsonb; characters jsonb; disposition text; path_id uuid; segment_id uuid; mutation_id uuid;
  length_metres double precision; converted integer:=0; retained integer:=0; served boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('shared-approach-write.v2',0));
  FOR route IN SELECT r.* FROM rockdev.approach_routes r
    WHERE NOT EXISTS(SELECT 1 FROM rockdev.legacy_approach_migrations m WHERE m.route_id=r.id)
    ORDER BY r.id FOR UPDATE LOOP
    original:=to_jsonb(route)-'geometry'||jsonb_build_object('geometry',public.ST_AsGeoJSON(route.geometry,15)::jsonb,
      'legs',(SELECT coalesce(jsonb_agg(to_jsonb(l)-'geometry'||jsonb_build_object('geometry',public.ST_AsGeoJSON(l.geometry,15)::jsonb) ORDER BY l.sequence),'[]'::jsonb)
        FROM rockdev.approach_route_legs l WHERE l.route_id=route.id),
      'characteristics',(SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.key),'[]'::jsonb)
        FROM rockdev.subject_characteristics c WHERE c.approach_route_id=route.id));
    disposition:=CASE WHEN route.tombstoned_at IS NOT NULL THEN 'RETIRED_HISTORY'
      WHEN route.destination_boulder_id IS NOT NULL THEN 'SECTOR_REASSIGNMENT_REQUIRED' ELSE 'NEEDS_REPAIR' END;
    IF route.destination_access_point_id IS NOT NULL AND route.tombstoned_at IS NULL AND route.availability='AVAILABLE' THEN
      SELECT point.*,sector.lifecycle,sector.tombstoned_at sector_retired,sector.footprint,sector.kind
        INTO entry FROM rockdev.sector_access_points point
        JOIN rockdev.development_place_containers sector ON sector.id=point.sector_id
        WHERE point.id=route.destination_access_point_id;
      SELECT * INTO parking FROM rockdev.access_parkings WHERE id=route.parking_id;
      coordinates:=original->'geometry'->'coordinates';
      length_metres:=public.ST_Length(route.geometry::public.geography,false);
      WITH RECURSIVE ancestors(id,parent_id) AS(
        SELECT id,parent_id FROM rockdev.development_place_containers WHERE id=entry.sector_id
        UNION ALL SELECT p.id,p.parent_id FROM rockdev.development_place_containers p JOIN ancestors a ON a.parent_id=p.id)
      SELECT EXISTS(SELECT 1 FROM rockdev.access_parking_place_links l JOIN ancestors a ON a.id=l.place_id
        WHERE l.parking_id=route.parking_id) INTO served;
      IF entry.kind='SECTOR' AND entry.tombstoned_at IS NULL AND entry.sector_retired IS NULL AND entry.lifecycle<>'ARCHIVED'
        AND parking.tombstoned_at IS NULL AND public.ST_Covers(entry.footprint,entry.location) AND served
        AND coordinates->0=public.ST_AsGeoJSON(parking.location,15)::jsonb->'coordinates'
        AND coordinates->(jsonb_array_length(coordinates)-1)=public.ST_AsGeoJSON(entry.location,15)::jsonb->'coordinates'
        AND length_metres>0 AND length_metres<=100000
        AND public.ST_XMin(public.Box2D(route.geometry))>=-180 AND public.ST_XMax(public.Box2D(route.geometry))<=180
        AND public.ST_YMin(public.Box2D(route.geometry))>=-85 AND public.ST_YMax(public.Box2D(route.geometry))<=85
        AND EXISTS(SELECT 1 FROM rockdev.approach_route_legs WHERE route_id=route.id)
        AND NOT EXISTS(SELECT 1 FROM rockdev.approach_route_legs WHERE route_id=route.id AND direction='B_TO_A')
        AND NOT EXISTS(SELECT 1 FROM rockdev.subject_characteristics c WHERE c.approach_route_id=route.id
          AND (c.key NOT IN('APPROACH_STEEPNESS','APPROACH_SAFETY') OR c.value_schema_version<>1
            OR c.payload NOT IN('{"stars":1}'::jsonb,'{"stars":2}'::jsonb,'{"stars":3}'::jsonb)
            OR (c.status='STALE' AND c.basis_geometry_revision=route.geometry_revision))) THEN
        path_id:=md5('rockdev:legacy-sector-path:'||route.id::text)::uuid;
        segment_id:=md5('rockdev:legacy-sector-segment:'||route.id::text)::uuid;
        mutation_id:=md5('rockdev:legacy-sector-conversion:'||route.id::text)::uuid;
        SELECT coalesce(jsonb_agg(jsonb_build_object('key',c.key,'valueSchemaVersion',c.value_schema_version,'value',c.payload,
          'geometryRevision',c.basis_geometry_revision,'status',CASE WHEN c.basis_geometry_revision=route.geometry_revision THEN 'ACTIVE' ELSE 'NEEDS_REVIEW' END,
          'observedAt',to_char(c.observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'actorUserId',c.observer_user_id) ORDER BY c.key),'[]'::jsonb)
          INTO characters FROM rockdev.subject_characteristics c WHERE c.approach_route_id=route.id;
        payload:=jsonb_build_object('approachId',route.id,'name',route.name,'parkingId',route.parking_id,'identityRevision',1,'membershipRevision',1,
          'segments',jsonb_build_array(jsonb_build_object('segmentId',segment_id,'revision',route.geometry_revision,
            'sections',jsonb_build_array(jsonb_build_object('mode','FREE','coordinates',coordinates)))),
          'paths',jsonb_build_array(jsonb_build_object('pathId',path_id,'entryPointId',entry.id,'segmentIds',jsonb_build_array(segment_id),
            'geometryRevision',route.geometry_revision,'notesRevision',1,'characteristicsRevision',1,'coordinates',coordinates,
            'distanceMetres',length_metres,'notes',coalesce(route.notes,''),'characteristics',characters)),
          'owners',jsonb_build_array(jsonb_build_object('sectorId',entry.sector_id,'approachId',route.id,'pathId',path_id,
            'membershipRevision',1,'preferenceTier',NULL,'preferenceRevision',1,'preferred',false)));
        INSERT INTO rockdev.shared_approaches(id,parking_id,payload,created_by,created_at)
          VALUES(route.id,route.parking_id,payload,route.created_by,route.created_at);
        INSERT INTO rockdev.shared_approach_owners(approach_id,sector_id,path_id,membership_revision)
          VALUES(route.id,entry.sector_id,path_id,1);
        INSERT INTO rockdev.sector_approach_preferences(sector_id) VALUES(entry.sector_id) ON CONFLICT DO NOTHING;
        INSERT INTO rockdev.shared_approach_revisions(approach_id,record_revision,actor_user_id,mutation_id,payload,payload_sha256)
          VALUES(route.id,1,route.created_by,mutation_id,payload,rockdev.canonical_json_sha256(payload));
        INSERT INTO rockdev.shared_approach_component_revisions
          (approach_id,component_kind,component_id,revision,payload,payload_sha256,actor_user_id,mutation_id)
          SELECT route.id,c.kind,c.id,c.revision,c.value,rockdev.canonical_json_sha256(c.value),route.created_by,mutation_id
          FROM (VALUES
            ('IDENTITY',route.id,1::bigint,jsonb_build_object('name',route.name,'parkingId',route.parking_id)),
            ('MEMBERSHIP',route.id,1::bigint,jsonb_build_array(jsonb_build_object('sectorId',entry.sector_id,'pathId',path_id,'membershipRevision',1))),
            ('SEGMENT',segment_id,route.geometry_revision,jsonb_build_object('sections',payload->'segments'->0->'sections')),
            ('GEOMETRY',path_id,route.geometry_revision,jsonb_build_object('entryPointId',entry.id,'segmentIds',jsonb_build_array(segment_id),
              'segments',jsonb_build_array(jsonb_build_object('segmentId',segment_id,'revision',route.geometry_revision)),
              'coordinates',coordinates,'distanceMetres',length_metres)),
            ('NOTES',path_id,1::bigint,jsonb_build_object('notes',coalesce(route.notes,''))),
            ('CHARACTERISTICS',path_id,1::bigint,(SELECT coalesce(jsonb_agg(c-'status'),'[]'::jsonb) FROM jsonb_array_elements(characters) c))) c(kind,id,revision,value);
        disposition:='CONVERTED';converted:=converted+1;
      END IF;
    END IF;
    INSERT INTO rockdev.legacy_approach_migrations(route_id,approach_id,disposition,original_payload,original_sha256)
      VALUES(route.id,CASE WHEN disposition='CONVERTED' THEN route.id ELSE NULL END,disposition,original,rockdev.canonical_json_sha256(original));
    IF disposition<>'CONVERTED' THEN retained:=retained+1; END IF;
  END LOOP;
  RETURN jsonb_build_object('converted',converted,'historical',retained);
END $$;
REVOKE ALL ON FUNCTION rockdev.convert_historical_sector_approaches() FROM PUBLIC;
SELECT rockdev.convert_historical_sector_approaches();

CREATE FUNCTION rockdev.fence_legacy_approach_writes() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM rockdev.shared_approach_runtime_state WHERE singleton AND enabled) THEN
    RAISE EXCEPTION 'Historical approach routes are retained; use Sector shared approaches for new changes'
      USING ERRCODE='23514',CONSTRAINT='rockdev_shared_approach_contract_required';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
REVOKE ALL ON FUNCTION rockdev.fence_legacy_approach_writes() FROM PUBLIC;
CREATE TRIGGER approach_routes_shared_contract BEFORE INSERT OR UPDATE OR DELETE ON rockdev.approach_routes
  FOR EACH ROW EXECUTE FUNCTION rockdev.fence_legacy_approach_writes();
CREATE TRIGGER approach_route_legs_shared_contract BEFORE INSERT OR UPDATE OR DELETE ON rockdev.approach_route_legs
  FOR EACH ROW EXECUTE FUNCTION rockdev.fence_legacy_approach_writes();
