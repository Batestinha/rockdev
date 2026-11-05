import type {PoolClient} from 'pg';

/** RockDB builds the one tree of places from sources and every application reads it. Rockdev places its
 * records on that tree and works out nothing itself; what a person changed here stays on top of it. */
export interface SourcePlaceRow {id:string;sourceId:string;subjectId:string;kind:string;stage?:string|null;name:string;parentId:string|null;
  position:unknown|null;footprint:unknown|null;boulderCount:number;subjects:{sourceId:string;subjectId:string}[]}
export interface SourcePlaces {digest:string;places:SourcePlaceRow[]}

export async function fetchSourcePlaces(origin:string,token:string):Promise<SourcePlaces>{
  const response=await fetch(`${origin}/v1/rockdev-projections/source-places`,{headers:{authorization:`Bearer ${token}`},redirect:'error',signal:AbortSignal.timeout(30000)});
  if(!response.ok)throw new Error(`Source places refused: ${response.status}`);
  const body=await response.json() as SourcePlaces;
  if(typeof body?.digest!=='string'||!Array.isArray(body.places))throw new Error('Source places malformed');
  return body;
}

const LOADED=`WITH places AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS item(id text,kind text,name text,"parentId" text,position jsonb,footprint jsonb,subjects jsonb)),
  records AS (SELECT place.id place,min(ordinal) first,(array_agg(coalesce(alias.record_id,binding.record_id) ORDER BY ordinal) FILTER(WHERE coalesce(alias.record_id,binding.record_id) IS NOT NULL))[1] record
    FROM places place CROSS JOIN LATERAL jsonb_array_elements(place.subjects) WITH ORDINALITY subject(value,ordinal)
    LEFT JOIN rockdev.catalog_area_aliases alias ON alias.source_id=(subject.value->>'sourceId')::uuid AND alias.source_subject_id=subject.value->>'subjectId'
    LEFT JOIN rockdev.catalog_source_bindings binding ON binding.source_id=(subject.value->>'sourceId')::uuid AND binding.source_subject_id=subject.value->>'subjectId' AND binding.withdrawn_at IS NULL
    GROUP BY place.id)`;

/** Subjects of one region or area that still hold their own record share the first one's. */
async function uniteSubjects(client:PoolClient,places:readonly SourcePlaceRow[]){
  for(const place of places){
    if(!['region','area','sector'].includes(place.kind)||place.subjects.length<2)continue;
    const held=(await client.query<{source_id:string;source_subject_id:string;record_id:string;human:boolean;ordinal:string;kind:string}>(`SELECT binding.source_id,binding.source_subject_id,
        coalesce(alias.record_id,binding.record_id) record_id,container.last_human_editor_id IS NOT NULL human,subject.ordinal,container.kind::text kind
      FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY subject(value,ordinal)
      JOIN rockdev.catalog_source_bindings binding ON binding.source_id=(subject.value->>'sourceId')::uuid AND binding.source_subject_id=subject.value->>'subjectId'
      LEFT JOIN rockdev.catalog_area_aliases alias ON alias.source_id=binding.source_id AND alias.source_subject_id=binding.source_subject_id
      JOIN rockdev.development_place_containers container ON container.id=coalesce(alias.record_id,binding.record_id) AND container.tombstoned_at IS NULL
      ORDER BY subject.ordinal`,[JSON.stringify(place.subjects)])).rows;
    const kept=held[0];if(!kept)continue;
    for(const other of held.slice(1)){
      if(other.record_id===kept.record_id||other.human)continue;
      await client.query(`INSERT INTO rockdev.catalog_area_aliases(source_id,source_subject_id,record_id) VALUES($1,$2,$3)
        ON CONFLICT(source_id,source_subject_id) DO UPDATE SET record_id=excluded.record_id`,[other.source_id,other.source_subject_id,kept.record_id]);
      await client.query('UPDATE rockdev.catalog_source_bindings SET withdrawn_at=clock_timestamp(),updated_at=clock_timestamp() WHERE source_id=$1 AND source_subject_id=$2',[other.source_id,other.source_subject_id]);
      await client.query(`UPDATE rockdev.development_place_containers SET parent_id=$2,depth=(SELECT depth+1 FROM rockdev.development_place_containers WHERE id=$2),
        aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 WHERE parent_id=$1 AND tombstoned_at IS NULL`,[other.record_id,kept.record_id]);
      await client.query(`UPDATE rockdev.boulders SET parent_place_id=$2,aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 WHERE parent_place_id=$1 AND tombstoned_at IS NULL`,[other.record_id,kept.record_id]);
      await client.query(`UPDATE rockdev.undrawn_problems SET container_place_id=$2,revision=revision+1,updated_at=clock_timestamp() WHERE container_place_id=$1`,[other.record_id,kept.record_id]);
      await client.query(`UPDATE rockdev.catalog_source_landmarks SET parent_record_id=$2,updated_at=clock_timestamp() WHERE parent_record_id=$1`,[other.record_id,kept.record_id]);
      await client.query(`UPDATE rockdev.development_place_containers SET tombstoned_at=clock_timestamp(),tombstoned_service='rockdev.catalog-import',
        tombstone_reason=$2,aggregate_revision=aggregate_revision+1 WHERE id=$1 AND tombstoned_at IS NULL`,[other.record_id,other.kind==='SECTOR'?'automatic_sector_retired':`automatic_${place.kind}_retired`]);
    }
  }
}

/** Puts every record where the tree says. Returns how many changed; an unchanged tree writes nothing. */
export async function applySourcePlaces(client:PoolClient,tree:SourcePlaces):Promise<number>{
  await uniteSubjects(client,tree.places);
  const json=JSON.stringify(tree.places.map(({id,kind,name,parentId,position,footprint,subjects})=>({id,kind,name,parentId,position,footprint,subjects})));
  let changed=0;
  // From the top, because a place's depth follows its parent's.
  for(const kind of ['region','area','sector']){
    const rows=(await client.query<{id:string}>(`${LOADED},
      wanted AS (SELECT place.*,own.record,up.record parent_record,
          CASE WHEN place.position IS NULL THEN NULL ELSE ST_SetSRID(ST_GeomFromGeoJSON(place.position::text),4326) END point,
          CASE WHEN place.footprint IS NULL THEN NULL ELSE ST_SetSRID(ST_GeomFromGeoJSON(place.footprint::text),4326) END shape
        FROM places place JOIN records own ON own.place=place.id LEFT JOIN records up ON up.place=place."parentId" WHERE place.kind=$2 AND own.record IS NOT NULL)
      UPDATE rockdev.development_place_containers target SET name=wanted.name,
        parent_id=CASE WHEN wanted.parent_record IS NOT NULL AND NOT EXISTS(SELECT 1 FROM rockdev.development_place_containers current WHERE current.id=target.parent_id AND current.last_human_editor_id IS NOT NULL) THEN wanted.parent_record ELSE target.parent_id END,
        depth=CASE WHEN wanted.parent_record IS NOT NULL AND NOT EXISTS(SELECT 1 FROM rockdev.development_place_containers current WHERE current.id=target.parent_id AND current.last_human_editor_id IS NOT NULL)
          THEN (SELECT depth+1 FROM rockdev.development_place_containers up WHERE up.id=wanted.parent_record) ELSE target.depth END,
        label_point=coalesce(wanted.point,target.label_point),
        footprint=CASE WHEN wanted.shape IS NOT NULL AND ST_IsValid(wanted.shape) THEN wanted.shape ELSE target.footprint END,
        footprint_mode=CASE WHEN wanted.shape IS NOT NULL AND ST_IsValid(wanted.shape) THEN 'AUTOMATIC'::rockdev.place_footprint_mode ELSE target.footprint_mode END,
        aggregate_revision=target.aggregate_revision+1,geometry_revision=target.geometry_revision+1
      FROM wanted WHERE target.id=wanted.record AND target.tombstoned_at IS NULL AND target.last_human_editor_id IS NULL AND (
        target.name IS DISTINCT FROM wanted.name
        OR (wanted.parent_record IS NOT NULL AND target.parent_id IS DISTINCT FROM wanted.parent_record AND NOT EXISTS(SELECT 1 FROM rockdev.development_place_containers current WHERE current.id=target.parent_id AND current.last_human_editor_id IS NOT NULL))
        OR (wanted.point IS NOT NULL AND (target.label_point IS NULL OR NOT ST_OrderingEquals(target.label_point,wanted.point)))
        OR (wanted.shape IS NOT NULL AND ST_IsValid(wanted.shape) AND (target.footprint IS NULL OR NOT ST_OrderingEquals(target.footprint,wanted.shape))))
      RETURNING target.id`,[json,kind])).rows;
    changed+=rows.length;
    for(const row of rows)await client.query(`INSERT INTO rockdev.place_geometry_revisions(id,place_id,geometry_revision,label_point,footprint,footprint_mode,basis,basis_sha256,actor_service)
      SELECT gen_random_uuid(),id,geometry_revision,label_point,footprint,footprint_mode,$2::jsonb,rockdev.canonical_json_sha256($2::jsonb),'rockdev.catalog-import' FROM rockdev.development_place_containers WHERE id=$1`,
      [row.id,JSON.stringify({kind:`SOURCE_TREE_${kind.toUpperCase()}`,digest:tree.digest})]);
  }
  // A boulder takes its name, position and sector from the tree; what a person changed stays.
  const boulders=await client.query(`${LOADED},
    wanted AS (SELECT place.name,own.record,up.record parent_record,container.kind parent_kind,
        CASE WHEN place.position IS NULL THEN NULL ELSE ST_SetSRID(ST_GeomFromGeoJSON(place.position::text),4326) END point
      FROM places place JOIN records own ON own.place=place.id LEFT JOIN records up ON up.place=place."parentId"
      LEFT JOIN rockdev.development_place_containers container ON container.id=up.record WHERE place.kind='boulder')
    UPDATE rockdev.boulders boulder SET name=wanted.name,location=coalesce(wanted.point,boulder.location),
      position_source=CASE WHEN wanted.point IS NOT NULL AND (boulder.location IS NULL OR NOT ST_OrderingEquals(boulder.location,wanted.point)) THEN 'CATALOG' ELSE boulder.position_source END,
      parent_place_id=CASE WHEN wanted.parent_kind='SECTOR' THEN wanted.parent_record ELSE boulder.parent_place_id END,
      aggregate_revision=boulder.aggregate_revision+1,geometry_revision=boulder.geometry_revision+1
    FROM wanted WHERE boulder.id=wanted.record AND boulder.last_human_editor_id IS NULL AND boulder.tombstoned_at IS NULL AND boulder.archived_at IS NULL AND (
      boulder.name IS DISTINCT FROM wanted.name
      OR (wanted.point IS NOT NULL AND (boulder.location IS NULL OR NOT ST_OrderingEquals(boulder.location,wanted.point)))
      OR (wanted.parent_kind='SECTOR' AND boulder.parent_place_id IS DISTINCT FROM wanted.parent_record))`,[json]);
  // A drawn line belongs to its photo, and a problem a person edited stays theirs.
  const problems=await client.query(`${LOADED},
    wanted AS (SELECT place.name,own.record,up.record parent_record,boulder.id boulder FROM places place JOIN records own ON own.place=place.id
      LEFT JOIN records up ON up.place=place."parentId" LEFT JOIN rockdev.boulders boulder ON boulder.id=up.record WHERE place.kind='problem')
    UPDATE rockdev.undrawn_problems problem SET name=wanted.name,
      boulder_id=CASE WHEN wanted.parent_record IS NULL THEN problem.boulder_id ELSE wanted.boulder END,
      container_place_id=CASE WHEN wanted.parent_record IS NULL THEN problem.container_place_id WHEN wanted.boulder IS NULL THEN wanted.parent_record END,
      revision=revision+1,updated_at=clock_timestamp()
    FROM wanted WHERE problem.id=wanted.record AND problem.drawing_document_id IS NULL AND problem.local_edit_at IS NULL AND problem.archived_at IS NULL AND (
      problem.name IS DISTINCT FROM wanted.name
      OR (wanted.parent_record IS NOT NULL AND (problem.boulder_id IS DISTINCT FROM wanted.boulder OR problem.container_place_id IS DISTINCT FROM CASE WHEN wanted.boulder IS NULL THEN wanted.parent_record END)))`,[json]);
  const landmarks=await client.query(`WITH places AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS item(id text,kind text,name text,"parentId" text,position jsonb,footprint jsonb,subjects jsonb)),
    parents AS (SELECT place.id place,(array_agg(coalesce(alias.record_id,binding.record_id) ORDER BY ordinal) FILTER(WHERE coalesce(alias.record_id,binding.record_id) IS NOT NULL))[1] record
      FROM places place CROSS JOIN LATERAL jsonb_array_elements(place.subjects) WITH ORDINALITY subject(value,ordinal)
      LEFT JOIN rockdev.catalog_area_aliases alias ON alias.source_id=(subject.value->>'sourceId')::uuid AND alias.source_subject_id=subject.value->>'subjectId'
      LEFT JOIN rockdev.catalog_source_bindings binding ON binding.source_id=(subject.value->>'sourceId')::uuid AND binding.source_subject_id=subject.value->>'subjectId' AND binding.withdrawn_at IS NULL
      GROUP BY place.id),
    wanted AS (SELECT place.name,(place.subjects->0->>'sourceId')::uuid source_id,place.subjects->0->>'subjectId' subject_id,up.record parent_record,
        CASE WHEN place.position IS NULL THEN NULL ELSE ST_SetSRID(ST_GeomFromGeoJSON(place.position::text),4326) END point
      FROM places place LEFT JOIN parents up ON up.place=place."parentId" WHERE place.kind='place')
    UPDATE rockdev.catalog_source_landmarks landmark SET name=wanted.name,location=coalesce(wanted.point,landmark.location),parent_record_id=coalesce(wanted.parent_record,landmark.parent_record_id),updated_at=clock_timestamp()
    FROM wanted WHERE landmark.source_id=wanted.source_id AND landmark.source_subject_id=wanted.subject_id AND landmark.withdrawn_at IS NULL AND (
      landmark.name IS DISTINCT FROM wanted.name
      OR (wanted.point IS NOT NULL AND (landmark.location IS NULL OR NOT ST_OrderingEquals(landmark.location,wanted.point)))
      OR (wanted.parent_record IS NOT NULL AND landmark.parent_record_id IS DISTINCT FROM wanted.parent_record))`,[json]);
  return changed+(boulders.rowCount??0)+(problems.rowCount??0)+(landmarks.rowCount??0);
}
