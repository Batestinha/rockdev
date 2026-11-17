import {
  CharacteristicReadValueSchema,
  ROCKDEV_BROWSE_PATH_PAGE_V1_CONTRACT,
  ROCKDEV_BROWSE_TREE_PAGE_V1_CONTRACT,
  RockdevBrowsePathPageSchema,
  RockdevBrowseQuerySchema,
  RockdevBrowseTreeChildrenQuerySchema,
  RockdevBrowseTreePageSchema,
  rockdevProblemPresentationName,
  type RockdevBrowseQuery,
} from "@topomare/rockdev-contracts";
import type { DatabasePool } from "../database.js";

function decodeCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  try {
    const value = Buffer.from(cursor, "base64url").toString("utf8");
    if (!/^(0|[1-9][0-9]{0,8})$/u.test(value)) throw new Error("invalid");
    return Number(value);
  } catch {
    throw new RockdevBrowseError("invalid_cursor", "Browse cursor is invalid");
  }
}

function encodeCursor(offset: number): string {
  return Buffer.from(String(offset), "utf8").toString("base64url");
}

export class RockdevBrowseError extends Error {
  constructor(readonly code: "invalid_cursor", message: string) { super(message); }
}

type FlatRow = {
  row_id:string;region_id:string|null;region_name:string|null;area_id:string|null;area_name:string|null;
  sector_id:string|null;sector_name:string|null;boulder_id:string|null;boulder_name:string|null;
  photo_id:string|null;captured_at:Date|null;preview_kind:"PHOTO"|"COMPOSITE"|null;
  problem_id:string|null;problem_name:string|null;stable_code:string|null;grade:string|null;description:string|null;
  characteristics:unknown;problem_archived_at:Date|null;drawing_archived_at:Date|null;catalog_state:string|null;
  lifecycle_state:string;provenance:string|null;last_edited_at:Date;
};

export class RockdevBrowseService {
  constructor(private readonly pool: DatabasePool) {}

  async flat(input: RockdevBrowseQuery) {
    const query=RockdevBrowseQuerySchema.parse(input),offset=decodeCursor(query.cursor);
    const archivePredicate=query.archive==="ACTIVE"
      ? "document.archived_at IS NULL AND line.archived_at IS NULL"
      :query.archive==="ARCHIVED"?"(document.archived_at IS NOT NULL OR line.archived_at IS NOT NULL)":"true";
    const order=query.sort==="LAST_EDIT_DESC"?"last_edited_at DESC,row_id"
      :query.sort==="GRADE_ASC"?"grade NULLS LAST,region_name,area_name,sector_name,boulder_name,row_id"
        :"region_name,area_name,sector_name,boulder_name,captured_at,stable_code,row_id";
    const result=await this.pool.query<FlatRow>(`
      WITH RECURSIVE ancestry AS (
        SELECT boulder.id boulder_id,parent.id,parent.parent_id,parent.kind::text,parent.name,parent.depth
        FROM rockdev.boulders boulder JOIN rockdev.development_place_containers parent ON parent.id=boulder.parent_place_id
        WHERE boulder.place_epoch=2 AND boulder.tombstoned_at IS NULL
          AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id)
        UNION ALL
        SELECT ancestry.boulder_id,parent.id,parent.parent_id,parent.kind::text,parent.name,parent.depth
        FROM ancestry JOIN rockdev.development_place_containers parent ON parent.id=ancestry.parent_id
      ), boulder_paths AS (
        SELECT boulder.id boulder_id,boulder.name boulder_name,boulder.standalone_lifecycle::text lifecycle_state,
          boulder.creation_origin::text provenance,boulder.updated_at,
          (SELECT id FROM ancestry WHERE boulder_id=boulder.id AND kind='REGION' ORDER BY depth DESC LIMIT 1) region_id,
          (SELECT name FROM ancestry WHERE boulder_id=boulder.id AND kind='REGION' ORDER BY depth DESC LIMIT 1) region_name,
          (SELECT id FROM ancestry WHERE boulder_id=boulder.id AND kind='AREA' ORDER BY depth DESC LIMIT 1) area_id,
          (SELECT name FROM ancestry WHERE boulder_id=boulder.id AND kind='AREA' ORDER BY depth DESC LIMIT 1) area_name,
          (SELECT id FROM ancestry WHERE boulder_id=boulder.id AND kind='SECTOR' ORDER BY depth DESC LIMIT 1) sector_id,
          (SELECT name FROM ancestry WHERE boulder_id=boulder.id AND kind='SECTOR' ORDER BY depth DESC LIMIT 1) sector_name
        FROM rockdev.boulders boulder WHERE boulder.place_epoch=2 AND boulder.tombstoned_at IS NULL
          AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id)
          AND ($2::uuid IS NULL OR boulder.id=$2)
      ), media_rows AS (
        SELECT concat_ws(':','boulder',path.boulder_id::text,photo.id::text,line.id::text) row_id,
          path.region_id,path.region_name,path.area_id,path.area_name,path.sector_id,path.sector_name,
          path.boulder_id,path.boulder_name,photo.id photo_id,submission.captured_at,
          CASE WHEN document.latest_verified_revision_id IS NULL THEN 'PHOTO' ELSE 'COMPOSITE' END preview_kind,
          line.id problem_id,line.problem_name,line.stable_code,
          nullif(concat_ws(' ',line.grade_system,line.grade_value),'') grade,line.description,
          coalesce((SELECT jsonb_agg(jsonb_build_object('key',value.key,'valueSchemaVersion',value.value_schema_version,
            'resolution','DIRECT','sourceSubject',jsonb_build_object('kind','PROBLEM','subjectId',line.id),
            'observedAt',value.observed_at,'value',value.payload) ORDER BY value.key)
            FROM rockdev.subject_characteristics value WHERE value.topo_line_id=line.id AND value.status='ACTIVE'),'[]'::jsonb) characteristics,
          line.archived_at problem_archived_at,document.archived_at drawing_archived_at,
          CASE WHEN link.state='PAUSED_CONFLICT' THEN 'ATTENTION_REQUIRED' WHEN link.state='DISCONNECTED' THEN 'DISCONNECTED'
            WHEN mapping.topo_line_id IS NOT NULL THEN 'LINKED' ELSE 'NOT_LINKED' END catalog_state,
          path.lifecycle_state,path.provenance,
          greatest(path.updated_at,coalesce(submission.captured_at,path.updated_at),coalesce(line.created_at,path.updated_at),
            coalesce(line.archived_at,path.updated_at),coalesce(document.archived_at,path.updated_at)) last_edited_at
        FROM boulder_paths path
        LEFT JOIN rockdev.photo_submissions submission ON submission.boulder_id=path.boulder_id
          AND submission.archived_at IS NULL AND EXISTS(SELECT 1 FROM rockdev.protected_photos visible
            WHERE visible.submission_id=submission.id AND visible.deleted_at IS NULL
              AND visible.publication_state='ACTIVE')
        LEFT JOIN rockdev.protected_photos photo ON photo.submission_id=submission.id AND photo.deleted_at IS NULL AND photo.publication_state='ACTIVE'
        LEFT JOIN rockdev.drawing_documents document ON document.photo_id=photo.id
        LEFT JOIN rockdev.topo_lines line ON line.drawing_document_id=document.id AND line.state='ACTIVE'
        LEFT JOIN rockdev.managed_catalog_links link ON link.drawing_document_id=document.id
        LEFT JOIN rockdev.managed_catalog_problem_mappings mapping ON mapping.managed_link_id=link.id AND mapping.topo_line_id=line.id
        WHERE ${archivePredicate}
      ), leaf_branches AS (
        SELECT concat('branch:',place.id::text) row_id,
          CASE WHEN place.kind='REGION' THEN place.id ELSE region.id END region_id,
          CASE WHEN place.kind='REGION' THEN place.name ELSE region.name END region_name,
          CASE WHEN place.kind='AREA' THEN place.id ELSE area.id END area_id,
          CASE WHEN place.kind='AREA' THEN place.name ELSE area.name END area_name,
          CASE WHEN place.kind='SECTOR' THEN place.id END sector_id,CASE WHEN place.kind='SECTOR' THEN place.name END sector_name,
          NULL::uuid boulder_id,NULL::text boulder_name,NULL::uuid photo_id,NULL::timestamptz captured_at,NULL::text preview_kind,
          NULL::uuid problem_id,NULL::text problem_name,NULL::text stable_code,NULL::text grade,NULL::text description,
          '[]'::jsonb characteristics,NULL::timestamptz problem_archived_at,NULL::timestamptz drawing_archived_at,
          NULL::text catalog_state,place.lifecycle::text lifecycle_state,place.source_kind::text provenance,place.updated_at last_edited_at
        FROM rockdev.development_place_containers place
        LEFT JOIN rockdev.development_place_containers area ON area.id=place.parent_id AND place.kind='SECTOR'
        LEFT JOIN rockdev.development_place_containers region ON region.id=CASE WHEN place.kind='AREA' THEN place.parent_id ELSE area.parent_id END
        WHERE place.tombstoned_at IS NULL AND NOT rockdev.product_place_is_quarantined(place.id,NULL)
          AND NOT EXISTS(SELECT 1 FROM rockdev.development_place_containers child
          WHERE child.parent_id=place.id AND child.tombstoned_at IS NULL
            AND NOT rockdev.product_place_is_quarantined(child.id,NULL))
          AND NOT EXISTS(SELECT 1 FROM rockdev.boulders boulder WHERE boulder.parent_place_id=place.id
            AND boulder.tombstoned_at IS NULL
            AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id))
          AND $2::uuid IS NULL AND $3::text<>'ARCHIVED'
      ), paths AS (SELECT * FROM media_rows UNION ALL SELECT * FROM leaf_branches), filtered AS (
        SELECT * FROM paths WHERE $1='' OR concat_ws(' ',region_name,area_name,sector_name,boulder_name,problem_name,
          stable_code,grade,description,characteristics::text) ILIKE '%'||$1||'%'
          OR EXISTS(SELECT 1 FROM rockdev.development_place_containers named
            CROSS JOIN LATERAL unnest(named.name_components) part
            WHERE named.id IN (region_id,area_id,sector_id) AND part ILIKE '%'||$1||'%')
      ) SELECT * FROM filtered ORDER BY ${order} OFFSET $4 LIMIT $5
    `,[query.q,query.boulderId??null,query.archive,offset,query.limit+1]);
    const rows=result.rows.slice(0,query.limit).map(row=>({
      rowId:row.row_id,
      region:row.region_id?{id:row.region_id,name:row.region_name!}:null,
      area:row.area_id?{id:row.area_id,name:row.area_name!}:null,
      sector:row.sector_id?{id:row.sector_id,name:row.sector_name!}:null,
      boulder:row.boulder_id?{id:row.boulder_id,name:row.boulder_name!}:null,
      photo:row.photo_id?{id:row.photo_id,capturedAt:row.captured_at!.toISOString(),previewKind:row.preview_kind!}:null,
      problem:row.problem_id?{id:row.problem_id,problemName:row.problem_name,
        presentationName:rockdevProblemPresentationName(row.problem_name,row.stable_code!),stableCode:row.stable_code!,
        grade:row.grade,description:row.description!,characteristics:CharacteristicReadValueSchema.array().max(32).parse(row.characteristics),
        archiveState:row.problem_archived_at?"ARCHIVED" as const:"ACTIVE" as const,
        catalogState:(row.catalog_state??"NOT_LINKED") as "NOT_LINKED"|"LINKED"|"ATTENTION_REQUIRED"|"DISCONNECTED"}:null,
      lifecycleState:row.drawing_archived_at?"ARCHIVED":row.lifecycle_state,
      geology:null,provenance:row.provenance,lastEditedAt:row.last_edited_at.toISOString(),
    }));
    return RockdevBrowsePathPageSchema.parse({schemaVersion:1,contract:ROCKDEV_BROWSE_PATH_PAGE_V1_CONTRACT,rows,
      nextCursor:result.rows.length>query.limit?encodeCursor(offset+query.limit):null});
  }

  async tree(input: unknown) {
    const query=RockdevBrowseTreeChildrenQuerySchema.parse(input),offset=decodeCursor(query.cursor);
    const isRoot=query.parentKind==="ROOT";
    const rows=await this.pool.query<{
      kind:"REGION"|"AREA"|"SECTOR"|"BOULDER";id:string;name:string;archived:boolean;
      has_children:boolean;photo_count:string;problem_count:string;archived_problem_count:string;
    }>(`
      WITH RECURSIVE archived_boulders AS (
        SELECT DISTINCT boulder.id,boulder.parent_place_id
        FROM rockdev.boulders boulder
        JOIN rockdev.photo_submissions submission ON submission.boulder_id=boulder.id AND submission.archived_at IS NULL
        JOIN rockdev.protected_photos photo ON photo.submission_id=submission.id AND photo.deleted_at IS NULL AND photo.publication_state='ACTIVE'
        JOIN rockdev.drawing_documents document ON document.photo_id=photo.id
        LEFT JOIN rockdev.topo_lines line ON line.drawing_document_id=document.id AND line.state='ACTIVE'
        WHERE boulder.place_epoch=2 AND boulder.tombstoned_at IS NULL
          AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id)
          AND (document.archived_at IS NOT NULL OR line.archived_at IS NOT NULL)
      ), archived_branches AS (
        SELECT place.id,place.parent_id FROM rockdev.development_place_containers place
        WHERE place.tombstoned_at IS NULL AND (place.lifecycle='ARCHIVED'
          OR EXISTS(SELECT 1 FROM archived_boulders boulder WHERE boulder.parent_place_id=place.id))
          AND NOT rockdev.product_place_is_quarantined(place.id,NULL)
        UNION
        SELECT parent.id,parent.parent_id FROM rockdev.development_place_containers parent
        JOIN archived_branches child ON child.parent_id=parent.id WHERE parent.tombstoned_at IS NULL
          AND NOT rockdev.product_place_is_quarantined(parent.id,NULL)
      ), children AS (
        SELECT place.kind::text kind,place.id,place.name,(place.lifecycle='ARCHIVED') archived,
          EXISTS(SELECT 1 FROM rockdev.development_place_containers child WHERE child.parent_id=place.id AND child.tombstoned_at IS NULL
            AND NOT rockdev.product_place_is_quarantined(child.id,NULL))
            OR EXISTS(SELECT 1 FROM rockdev.boulders boulder WHERE boulder.parent_place_id=place.id AND boulder.tombstoned_at IS NULL
              AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id)) has_children,
          0::bigint photo_count,0::bigint problem_count,0::bigint archived_problem_count,
          EXISTS(SELECT 1 FROM archived_branches branch WHERE branch.id=place.id) archive_path
        FROM rockdev.development_place_containers place
        WHERE place.tombstoned_at IS NULL AND NOT rockdev.product_place_is_quarantined(place.id,NULL)
          AND (($1::boolean AND place.parent_id IS NULL) OR (NOT $1 AND place.parent_id=$2))
        UNION ALL
        SELECT 'BOULDER',boulder.id,boulder.name,(boulder.archived_at IS NOT NULL),true,
          count(DISTINCT photo.id),count(DISTINCT line.id) FILTER(WHERE line.archived_at IS NULL),
          count(DISTINCT line.id) FILTER(WHERE line.archived_at IS NOT NULL),
          boulder.archived_at IS NOT NULL OR EXISTS(SELECT 1 FROM archived_boulders archived WHERE archived.id=boulder.id)
        FROM rockdev.boulders boulder LEFT JOIN rockdev.photo_submissions submission ON submission.boulder_id=boulder.id AND submission.archived_at IS NULL
        LEFT JOIN rockdev.protected_photos photo ON photo.submission_id=submission.id AND photo.deleted_at IS NULL AND photo.publication_state='ACTIVE'
        LEFT JOIN rockdev.drawing_documents document ON document.photo_id=photo.id
        LEFT JOIN rockdev.topo_lines line ON line.drawing_document_id=document.id AND line.state='ACTIVE'
        WHERE boulder.place_epoch=2 AND boulder.tombstoned_at IS NULL
          AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id)
          AND (($1::boolean AND boulder.parent_place_id IS NULL)
            OR (NOT $1 AND $3::text='SECTOR' AND boulder.parent_place_id=$2))
        GROUP BY boulder.id,boulder.name,boulder.archived_at
      ) SELECT * FROM children WHERE $4='ALL' OR ($4='ARCHIVED' AND archive_path) OR ($4='ACTIVE' AND NOT archived)
        ORDER BY name,id OFFSET $5 LIMIT $6
    `,[isRoot,query.parentId??null,query.parentKind,query.archive,offset,query.limit+1]);
    return RockdevBrowseTreePageSchema.parse({schemaVersion:1,contract:ROCKDEV_BROWSE_TREE_PAGE_V1_CONTRACT,
      children:rows.rows.slice(0,query.limit).map(row=>({kind:row.kind,id:row.id,name:row.name,
        archiveState:row.archived?"ARCHIVED":"ACTIVE",hasChildren:row.has_children,
        photoCount:Number(row.photo_count),problemCount:Number(row.problem_count),archivedProblemCount:Number(row.archived_problem_count)})),
      nextCursor:rows.rows.length>query.limit?encodeCursor(offset+query.limit):null});
  }
}
