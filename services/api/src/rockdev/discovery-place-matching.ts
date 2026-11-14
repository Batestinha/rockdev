import type {DiscoveryDatabase} from './discovery-support.js';

/** Identity requires one current containing footprint and one physical place.
 * Nearby points and sector containment are never enough to assert a match. */
export async function associatePhysicalPlace(db:DiscoveryDatabase,placeId:string) {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
  const prior=(await db.query<{setting:string|null}>("SELECT current_setting('rockdev.scanner_revisions',true) setting")).rows[0]!.setting;
  await db.query("SELECT set_config('rockdev.scanner_revisions',(SELECT coalesce(jsonb_agg(id),'[]'::jsonb)::text FROM rockdev.discovery_scanner_revisions),true)");
  try{
  const place=(await db.query<{geometry_revision:number;feature_kind:string;location:unknown}>(`SELECT geometry_revision,feature_kind,ST_AsGeoJSON(location)::jsonb location
    FROM rockdev.boulders WHERE id=$1 AND place_epoch=2 AND location IS NOT NULL AND tombstoned_at IS NULL
      AND standalone_lifecycle<>'ARCHIVED' AND NOT rockdev.product_place_is_quarantined(NULL,id) FOR UPDATE`,[placeId])).rows[0];
  const finish=async(state:string,detail:string)=>{
    await db.query(`INSERT INTO rockdev.discovery_place_match_queue(boulder_id,state,detail) VALUES($1,$2,$3)
      ON CONFLICT(boulder_id) DO UPDATE SET state=excluded.state,detail=excluded.detail,updated_at=clock_timestamp()`,[placeId,state,detail]);
    return {state};
  };
  await db.query(`SELECT rockdev.retire_discovery_place_match(m.object_id,'The physical place moved outside the matched footprint or became unavailable')
    FROM rockdev.discovery_place_matches m JOIN rockdev.discovery_candidates c ON c.id=m.candidate_id
    JOIN rockdev.boulders b ON b.id=m.boulder_id
    WHERE m.boulder_id=$1 AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_place_match_retirements retired WHERE retired.object_id=m.object_id)
      AND (b.location IS NULL OR b.tombstoned_at IS NOT NULL OR b.standalone_lifecycle='ARCHIVED'
        OR b.feature_kind<>c.kind OR NOT ST_Covers(c.footprint,b.location))`,[placeId]);
  if(!place)return await finish('UNAVAILABLE','The physical place is archived, unlocated or unavailable');
  const rows=(await db.query<{id:string;object_id:string;linked_place:string|null;places:number}>(`WITH point AS(SELECT ST_GeomFromGeoJSON($1) g),ids AS (
    SELECT DISTINCT c.object_id FROM rockdev.discovery_candidates c,point p
    WHERE rockdev.current_physical_kind(c.kind)=$2 AND c.footprint && p.g AND ST_Covers(c.footprint,p.g) LIMIT 65)
    SELECT DISTINCT ON(c.object_id) c.id,c.object_id,coalesce(review.place_id,link.boulder_id,o.boulder_id) linked_place,
      (SELECT count(*)::int FROM rockdev.boulders b WHERE b.place_epoch=2 AND b.tombstoned_at IS NULL
        AND b.standalone_lifecycle<>'ARCHIVED' AND rockdev.current_physical_kind(b.feature_kind)=$2 AND b.location && c.footprint AND ST_Covers(c.footprint,b.location)
        AND NOT rockdev.product_place_is_quarantined(NULL,b.id)) places
    FROM rockdev.discovery_candidate_base_read(ARRAY(SELECT object_id FROM ids)) c,point p,
      rockdev.discovery_objects o
    LEFT JOIN rockdev.discovery_reviewed_objects review ON review.object_id=o.id AND review.place_kind='BOULDER'
    LEFT JOIN rockdev.discovery_boulder_links link ON link.object_id=o.id
    WHERE o.id=c.object_id AND rockdev.current_physical_kind(c.kind)=$2 AND NOT c.excluded AND NOT rockdev.discovery_candidate_is_superseded(c.id) AND ST_Covers(c.footprint,p.g)
    ORDER BY c.object_id,c.created_at DESC,c.id DESC LIMIT 65`,[JSON.stringify(place.location),place.feature_kind])).rows;
  if(rows.length===0)return await finish('WAITING_CANDIDATE','No eligible scan footprint contains this place');
  // An existing explicit association is retained; competing automatic identities
  // are left for review instead of silently merging adjacent physical objects.
  if(rows.length!==1||rows[0]!.places!==1){
    for(const row of rows)if(row.linked_place)await db.query('SELECT rockdev.retire_discovery_place_match($1,$2)',[row.object_id,'Competing footprint or physical place']);
    return await finish('AMBIGUOUS','Several candidate footprints or physical places overlap; no automatic attachment');
  }
  const match=rows[0]!;
  if(match.linked_place&&match.linked_place!==placeId)return await finish('AMBIGUOUS','The discovery identity already belongs to another place');
  if((await db.query('SELECT 1 FROM rockdev.discovery_place_match_retirements WHERE object_id=$1',[match.object_id])).rowCount)
    return await finish('AMBIGUOUS','An earlier automatic match was retired; review the identity explicitly');
  if(!match.linked_place){
    await db.query(`INSERT INTO rockdev.discovery_place_matches(object_id,boulder_id,candidate_id,geometry_revision,stage_decision_id,policy)
      VALUES($1,$2,$3,$4,(SELECT id FROM rockdev.physical_place_stage_decisions WHERE place_id=$2 ORDER BY created_at DESC,id DESC LIMIT 1),'unique-containing-footprint-v1')
      ON CONFLICT(object_id) DO NOTHING`,[match.object_id,placeId,match.id,place.geometry_revision]);
  }
  return await finish('MATCHED','Scan evidence is attached to the existing physical place');
  }finally{await db.query("SELECT set_config('rockdev.scanner_revisions',$1,true)",[prior??'']);}
}

export async function pendingPhysicalPlaceMatches(db:DiscoveryDatabase) {
  return Boolean((await db.query("SELECT 1 FROM rockdev.discovery_place_match_queue WHERE state='QUEUED' LIMIT 1")).rowCount);
}
