import {browseCandidates} from "./browse-candidates.js";
import {createHash} from "node:crypto";
import {
  CHARACTERISTIC_FILTER_CATALOG,CharacteristicReadValueSchema,matchesCharacteristicPath,matchesCharacteristicValue,
  RockdevBrowsePageV2Schema,RockdevBrowseQueryV2Schema,
  shouldIncludeBusted,
  type RockdevBrowseQueryV2,type CharacteristicFilterQueryV2,
} from "@topomare/rockdev-contracts";
import type {DatabasePool} from "../database.js";
import {RockdevBrowseError} from "./browse-service.js";

function descriptors(filters:CharacteristicFilterQueryV2){
  return filters.map(filter=>{
    const definition=CHARACTERISTIC_FILTER_CATALOG.entries.find(entry=>entry.key===filter.key)!;
    const applies=definition.appliesTo as readonly string[];
    const scope=applies.includes("APPROACH_ROUTE")?"APPROACH":applies.includes("PROBLEM")&&applies.some(kind=>["AREA","SECTOR","BOULDER"].includes(kind))?"BOTH"
      :applies.includes("PROBLEM")?"PROBLEM":"PLACE";
    const facet=definition.facets.find(item=>item.id===filter.facetId);
    return {key:filter.key,scope,...(facet?{field:facet.field,comparison:facet.comparison,value:filter.value}:{})};
  });
}
function scopeHash(query:RockdevBrowseQueryV2):string{
  const {cursor:_cursor,...scope}=query;
  return createHash("sha256").update(JSON.stringify(scope)).digest("hex").slice(0,16);
}
function positionFor(query:RockdevBrowseQueryV2):{offset:number;after:string|null}{
  if(!query.cursor)return {offset:0,after:null};
  try{
    const value=JSON.parse(Buffer.from(query.cursor,"base64url").toString("utf8")) as {offset?:number;after?:string;hash:string};
    if(value.hash!==scopeHash(query))throw Error();
    if(typeof value.after==="string"&&/^(place|photo|problem|candidate):[a-f0-9-]{36}$/u.test(value.after))
      return {offset:0,after:value.after};
    // Previously issued offset cursors remain readable during the release.
    const offset=value.offset;
    if(typeof offset==="number"&&Number.isSafeInteger(offset)&&offset>=0&&offset<=10_000_000)
      return {offset,after:null};
    throw Error();
  }catch{throw new RockdevBrowseError("invalid_cursor","Browse cursor does not belong to these filters");}
}

type Row={node_id:string;parent_node_id:string|null;kind:string;name:string;path:unknown;
  place_id:string|null;candidate_id:string|null;photo_id:string|null;problem_id:string|null;map_place_id:string|null;
  stage:string;archive_state:"ACTIVE"|"ARCHIVED";last_edited_at:Date;grade:string|null;description:string|null;
  characteristics:unknown;has_children:boolean};

const valueMatch=`(NOT (f ? 'field') OR CASE f->>'comparison'
  WHEN 'IN' THEN EXISTS(SELECT 1 FROM jsonb_array_elements_text(f->'value') accepted(star)
    WHERE accepted.star=value.payload->> (f->>'field'))
  WHEN 'AT_LEAST' THEN value.payload ? (f->>'field') AND (value.payload->>(f->>'field'))::double precision >= (f->>'value')::double precision
  WHEN 'AT_MOST' THEN value.payload ? (f->>'field') AND (value.payload->>(f->>'field'))::double precision <= (f->>'value')::double precision
  ELSE false END)`;
const sameKeyValueMatch=`NOT EXISTS(SELECT 1 FROM jsonb_array_elements($7::jsonb) same
  WHERE same->>'key'=f->>'key' AND NOT ${valueMatch.replaceAll("f->","same->").replaceAll("f ?","same ?")})`;

/** Versioned read model; the old browse endpoints remain available for existing clients. */
export class RockdevBrowseV2Service{
  constructor(private readonly pool:DatabasePool){}
  cursorAfter(raw:unknown,nodeId:string){
    const query=RockdevBrowseQueryV2Schema.parse(raw);
    if(!/^candidate:[a-f0-9-]{36}$/u.test(nodeId))throw new RockdevBrowseError('invalid_cursor','Not a scanner candidate');
    return Buffer.from(JSON.stringify({after:nodeId,hash:scopeHash(query)}),'utf8').toString('base64url');
  }

  async matchingMapBrowseIds(input:Omit<RockdevBrowseQueryV2,"mode"|"limit"|"sort"|"cursor">,
    viewportPlaceIds:readonly string[]):Promise<{ids:Set<string>;truncated:boolean}>{
    const ids=new Set<string>();let cursor:string|undefined;
    for(let pageNumber=0;pageNumber<100;pageNumber++){
      const page=await this.page({...input,mode:"FLAT",sort:"PATH_ASC",limit:100,...(cursor?{cursor}:{})},viewportPlaceIds);
      for(const node of page.nodes)if(node.mapPlaceId)ids.add(node.mapPlaceId);
      if(!page.nextCursor)return {ids,truncated:false};
      cursor=page.nextCursor;
    }
    return {ids,truncated:true};
  }

  async archivedPlaceIds(placeIds:readonly string[]):Promise<Set<string>>{
    if(placeIds.length===0)return new Set();
    const rows=await this.pool.query<{id:string}>(`
      WITH RECURSIVE containers AS (
        SELECT id,parent_id,(lifecycle='ARCHIVED') archived FROM rockdev.development_place_containers
          WHERE parent_id IS NULL AND tombstoned_at IS NULL
        UNION ALL SELECT child.id,child.parent_id,(parent.archived OR child.lifecycle='ARCHIVED')
          FROM rockdev.development_place_containers child JOIN containers parent ON parent.id=child.parent_id
          WHERE child.tombstoned_at IS NULL
      ) SELECT id FROM containers WHERE id=ANY($1::uuid[]) AND archived
      UNION SELECT boulder.id FROM rockdev.boulders boulder LEFT JOIN containers parent ON parent.id=boulder.parent_place_id
        WHERE boulder.id=ANY($1::uuid[]) AND (boulder.archived_at IS NOT NULL OR coalesce(parent.archived,false))`,[placeIds]);
    return new Set(rows.rows.map(row=>row.id));
  }

  async matchingMapPlaceIds(places:readonly {placeId:string;kind:string}[],filters:CharacteristicFilterQueryV2,
    includeArchived:boolean):Promise<Set<string>>{
    if(filters.length===0)return new Set(places.map(place=>place.placeId));
    const ids=places.map(place=>place.placeId);
    if(ids.length===0)return new Set();
    type ValueRow={root_id:string;subject_kind:"PLACE"|"PROBLEM"|"APPROACH_ROUTE";subject_id:string;
      key:string;payload:unknown;resolution:"DIRECT"|"DERIVED";observed_at:Date|null};
    const rows=await this.pool.query<ValueRow>(`
      WITH RECURSIVE roots AS (
        SELECT place.id,place.kind::text kind FROM rockdev.development_place_containers place WHERE place.id=ANY($1::uuid[])
        UNION ALL SELECT boulder.id,'BOULDER' FROM rockdev.boulders boulder WHERE boulder.id=ANY($1::uuid[])
      ), lineage AS (
        SELECT roots.id root_id,place.id,place.parent_id,place.kind::text kind
        FROM roots JOIN rockdev.development_place_containers place ON place.id=roots.id
        UNION ALL SELECT roots.id,parent.id,parent.parent_id,parent.kind::text
        FROM roots JOIN rockdev.boulders boulder ON boulder.id=roots.id
        JOIN rockdev.development_place_containers parent ON parent.id=boulder.parent_place_id
        UNION ALL SELECT child.root_id,parent.id,parent.parent_id,parent.kind::text
        FROM lineage child JOIN rockdev.development_place_containers parent ON parent.id=child.parent_id
      ), subjects AS (
        SELECT lineage.root_id,'PLACE'::text subject_kind,lineage.id subject_id,
          value.key::text key,value.payload,'DIRECT'::text resolution,value.observed_at
        FROM lineage JOIN rockdev.subject_characteristics value ON value.container_place_id=lineage.id AND value.status='ACTIVE'
        UNION ALL SELECT roots.id,'PLACE',roots.id,value.key::text,value.payload,'DIRECT',value.observed_at
        FROM roots JOIN rockdev.subject_characteristics value ON value.boulder_id=roots.id AND value.status='ACTIVE'
        UNION ALL SELECT roots.id,'PROBLEM',line.id,value.key::text,value.payload,'DIRECT',value.observed_at
        FROM roots JOIN rockdev.photo_submissions submission ON submission.boulder_id=roots.id AND submission.archived_at IS NULL
        JOIN rockdev.protected_photos photo ON photo.submission_id=submission.id AND photo.deleted_at IS NULL
          AND photo.publication_state='ACTIVE'
        JOIN rockdev.drawing_documents document ON document.photo_id=photo.id
        JOIN rockdev.topo_lines line ON line.drawing_document_id=document.id AND line.state='ACTIVE'
        JOIN rockdev.subject_characteristics value ON value.topo_line_id=line.id AND value.status='ACTIVE'
        WHERE ($2::boolean OR (document.archived_at IS NULL AND line.archived_at IS NULL))
        UNION ALL SELECT lineage.root_id,'APPROACH_ROUTE',route.id,value.key::text,value.payload,'DIRECT',value.observed_at
        FROM lineage JOIN rockdev.approach_routes route ON route.tombstoned_at IS NULL AND route.availability='AVAILABLE'
        LEFT JOIN rockdev.sector_access_points access_point ON access_point.id=route.destination_access_point_id
        LEFT JOIN rockdev.boulders destination ON destination.id=route.destination_boulder_id
        LEFT JOIN rockdev.development_place_containers destination_parent ON destination_parent.id=destination.parent_place_id
        JOIN rockdev.subject_characteristics value ON value.approach_route_id=route.id AND value.status='ACTIVE'
        WHERE NOT (SELECT enabled FROM rockdev.shared_approach_runtime_state WHERE singleton) AND lineage.kind='SECTOR' AND lineage.id=coalesce(access_point.sector_id,
          CASE WHEN destination_parent.kind='SECTOR' THEN destination_parent.id END)
        UNION ALL SELECT lineage.root_id,'APPROACH_ROUTE',route.id,'APPROACH_DISTANCE',
          jsonb_build_object('distanceMetres',route.distance_metres,'stars',CASE WHEN route.distance_metres<=500 THEN 3
            WHEN route.distance_metres<=2000 THEN 2 ELSE 1 END),'DERIVED',NULL::timestamptz
        FROM lineage JOIN rockdev.approach_routes route ON route.tombstoned_at IS NULL AND route.availability='AVAILABLE'
        LEFT JOIN rockdev.sector_access_points access_point ON access_point.id=route.destination_access_point_id
        LEFT JOIN rockdev.boulders destination ON destination.id=route.destination_boulder_id
        LEFT JOIN rockdev.development_place_containers destination_parent ON destination_parent.id=destination.parent_place_id
        WHERE NOT (SELECT enabled FROM rockdev.shared_approach_runtime_state WHERE singleton) AND lineage.kind='SECTOR' AND lineage.id=coalesce(access_point.sector_id,
          CASE WHEN destination_parent.kind='SECTOR' THEN destination_parent.id END)
        UNION ALL SELECT roots.id,'APPROACH_ROUTE',(path->>'pathId')::uuid,value->>'key',value->'value','DIRECT',(value->>'observedAt')::timestamptz
        FROM roots JOIN rockdev.shared_approach_owners owner ON owner.sector_id=roots.id AND owner.retired_at IS NULL
        JOIN rockdev.shared_approaches approach ON approach.id=owner.approach_id AND approach.retired_at IS NULL
        CROSS JOIN LATERAL jsonb_array_elements(approach.payload->'paths') paths(path)
        CROSS JOIN LATERAL jsonb_array_elements(path->'characteristics') authored(value)
        WHERE roots.kind='SECTOR' AND (SELECT enabled FROM rockdev.shared_approach_runtime_state WHERE singleton)
          AND path->>'pathId'=owner.path_id::text AND value->>'status'='ACTIVE'
          AND value->>'geometryRevision'=path->>'geometryRevision'
        UNION ALL SELECT roots.id,'APPROACH_ROUTE',(path->>'pathId')::uuid,'APPROACH_DISTANCE',
          jsonb_build_object('distanceMetres',(path->>'distanceMetres')::float8,'stars',CASE WHEN (path->>'distanceMetres')::float8<=500 THEN 3
            WHEN (path->>'distanceMetres')::float8<=2000 THEN 2 ELSE 1 END),'DERIVED',NULL::timestamptz
        FROM roots JOIN rockdev.shared_approach_owners owner ON owner.sector_id=roots.id AND owner.retired_at IS NULL
        JOIN rockdev.shared_approaches approach ON approach.id=owner.approach_id AND approach.retired_at IS NULL
        CROSS JOIN LATERAL jsonb_array_elements(approach.payload->'paths') paths(path)
        WHERE roots.kind='SECTOR' AND (SELECT enabled FROM rockdev.shared_approach_runtime_state WHERE singleton)
          AND path->>'pathId'=owner.path_id::text
      ) SELECT * FROM subjects`,[ids,includeArchived]);
    const grouped=new Map<string,{places:Map<string,ReturnType<typeof CharacteristicReadValueSchema.parse>[]>;
      problems:Map<string,ReturnType<typeof CharacteristicReadValueSchema.parse>[]>;
      approaches:Map<string,ReturnType<typeof CharacteristicReadValueSchema.parse>[]>}>();
    for(const row of rows.rows){
      const entry=grouped.get(row.root_id)??{places:new Map(),problems:new Map(),approaches:new Map()};
      grouped.set(row.root_id,entry);
      const values=row.subject_kind==="PLACE"?entry.places:row.subject_kind==="PROBLEM"?entry.problems:entry.approaches;
      const current=values.get(row.subject_id)??[];
      current.push(CharacteristicReadValueSchema.parse({key:row.key,valueSchemaVersion:1,resolution:row.resolution,
        sourceSubject:{kind:row.subject_kind,subjectId:row.subject_id},value:row.payload,
        ...(row.observed_at?{observedAt:row.observed_at.toISOString()}:{})}));
      values.set(row.subject_id,current);
    }
    const hasProblem=filters.some(filter=>{
      const scopes=CHARACTERISTIC_FILTER_CATALOG.entries.find(entry=>entry.key===filter.key)!.appliesTo as readonly string[];
      return scopes.includes("PROBLEM")&&!scopes.some(scope=>["AREA","SECTOR","BOULDER"].includes(scope));
    });
    const hasApproach=filters.some(filter=>(CHARACTERISTIC_FILTER_CATALOG.entries.find(entry=>entry.key===filter.key)!.appliesTo as readonly string[]).includes("APPROACH_ROUTE"));
    const placeFilters=filters.filter(filter=>{
      const applies=CHARACTERISTIC_FILTER_CATALOG.entries.find(entry=>entry.key===filter.key)!.appliesTo as readonly string[];
      return applies.some(scope=>["AREA","SECTOR","BOULDER"].includes(scope));
    });
    const problemFilters=filters.filter(filter=>(CHARACTERISTIC_FILTER_CATALOG.entries.find(entry=>entry.key===filter.key)!
      .appliesTo as readonly string[]).includes("PROBLEM"));
    return new Set(places.filter(place=>{
      if(hasProblem&&place.kind!=="BOULDER")return false;
      const values=grouped.get(place.placeId);
      if(!values)return false;
      const direct=values.places.get(place.placeId)??[];
      const hasDirectPlaceMatch=placeFilters.some(filter=>direct.some(value=>matchesCharacteristicValue(value,
        placeFilters.filter(item=>item.key===filter.key))));
      const hasDirectProblemMatch=place.kind==="BOULDER"&&problemFilters.length>0&&
        [...values.problems.values()].some(problem=>matchesCharacteristicPath({places:[],problems:[problem],approaches:[]},problemFilters));
      if(hasApproach&&!hasProblem&&place.kind!=="SECTOR"&&!(place.kind==="BOULDER"&&
        (hasDirectPlaceMatch||hasDirectProblemMatch)))return false;
      if(!hasProblem&&!hasApproach&&!hasDirectPlaceMatch&&!hasDirectProblemMatch)return false;
      return matchesCharacteristicPath({places:[...values.places.values()],problems:[...values.problems.values()],
        approaches:[...values.approaches.values()]},filters);
    }).map(place=>place.placeId));
  }

  async page(raw:unknown,mapPlaceIds?:readonly string[]){
    const query=RockdevBrowseQueryV2Schema.parse(raw),position=positionFor(query);
    const order=query.sort==="LAST_EDIT_DESC"?"n.last_edited_at DESC,n.node_id"
      :query.sort==="GRADE_ASC"?"n.grade ASC NULLS LAST,n.sort_path,n.node_id":"n.sort_path,n.node_id";
    const after=query.sort==="LAST_EDIT_DESC"
      ?"(n.last_edited_at<anchor.last_edited_at OR (n.last_edited_at=anchor.last_edited_at AND n.node_id>anchor.node_id))"
      :query.sort==="GRADE_ASC"
        ?"(CASE WHEN n.grade IS NULL THEN 1 ELSE 0 END,coalesce(n.grade,''),n.sort_path,n.node_id) > (CASE WHEN anchor.grade IS NULL THEN 1 ELSE 0 END,coalesce(anchor.grade,''),anchor.sort_path,anchor.node_id)"
        :"(n.sort_path,n.node_id)>(anchor.sort_path,anchor.node_id)";
    // Saved rows never evaluate the national discovery read, even with a generic query plan.
    const includeCandidates=query.records!=="PLACES"&&!mapPlaceIds&&query.archive!=="ARCHIVED"&&
      (!query.stage||query.stage==="UNREVIEWED")&&!query.characteristicFilters.length&&
      (!query.kind||["CANDIDATE","BOULDER","LOW_CLIFF","CLIFF_TO_APRON"].includes(query.kind));
    const candidateNodes=includeCandidates?`        UNION ALL
        SELECT 'candidate:'||candidate.object_id,'branch:candidates','CANDIDATE',candidate.name,
          jsonb_build_array(jsonb_build_object('nodeId','branch:candidates','name','Candidate review','kind','BRANCH'),
            jsonb_build_object('nodeId','candidate:'||candidate.object_id,'name',candidate.name,'kind','CANDIDATE')),
          ARRAY['~ Candidate review',candidate.name,candidate.object_id::text],NULL::uuid,candidate.id,NULL::uuid,NULL::uuid,NULL::uuid,
          'UNREVIEWED','ACTIVE',candidate.created_at,NULL::text,NULL::text,NULL::text,candidate.kind,ARRAY[]::uuid[],NULL::uuid,NULL::uuid,'[]'::jsonb,false
        FROM (SELECT DISTINCT ON(effective.object_id) effective.object_id,effective.id,effective.kind,effective.created_at,
          rockdev.discovery_candidate_display_name(effective.kind,effective.payload) name
          FROM rockdev.discovery_effective_candidate_read(ARRAY(
            SELECT DISTINCT raw.object_id FROM rockdev.discovery_candidates raw
            WHERE $11<>'PLACES' AND ($2::text IS NULL OR $2 IN ('CANDIDATE','BOULDER','LOW_CLIFF','CLIFF_TO_APRON'))
              AND $7::jsonb='[]'::jsonb AND $8::uuid[] IS NULL AND $4<>'ARCHIVED' AND ($3::text IS NULL OR $3='UNREVIEWED')
              AND ($1::text='' OR EXISTS(SELECT 1 FROM unnest(ARRAY['Potential boulder','Potential rock cluster','Potential rockfall receiving area',
                'Potential exposed bedrock','Potential scouting area']) name WHERE strpos(rockdev.normalize_search_text(name),rockdev.normalize_search_text($1))>0))
              AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_reviewed_objects review WHERE review.object_id=raw.object_id)
              AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_boulder_links link WHERE link.object_id=raw.object_id)
              AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_objects object WHERE object.id=raw.object_id AND object.boulder_id IS NOT NULL)
          )) effective WHERE NOT effective.excluded
          ORDER BY effective.object_id,effective.created_at DESC,effective.id DESC) candidate`:"";
    const client=await this.pool.connect();
    let result:{rows:Row[]};
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      // This large UNION compiles hundreds of JIT functions before returning
      // a page. Production-scale interactive reads are faster without JIT.
      await client.query('SET LOCAL jit=off');
      if(query.records==='CANDIDATES'){
        const candidates=mapPlaceIds?[]:await browseCandidates(client,query,position);
        result={rows:candidates.map(c=>({node_id:`candidate:${c.object_id}`,parent_node_id:'branch:candidates',kind:'CANDIDATE',name:c.name,
          path:[{nodeId:'branch:candidates',name:'Candidate review',kind:'BRANCH'},{nodeId:`candidate:${c.object_id}`,name:c.name,kind:'CANDIDATE'}],
          place_id:null,candidate_id:c.id,photo_id:null,problem_id:null,map_place_id:null,stage:'UNREVIEWED',archive_state:'ACTIVE',
          last_edited_at:c.created_at,grade:null,description:null,characteristics:[],has_children:false}))};
      }else result=await client.query<Row>(`
      WITH RECURSIVE containers AS (
        SELECT place.id,place.parent_id,place.kind::text kind,place.name,place.lifecycle::text stage,
          (place.lifecycle='ARCHIVED' OR place.catalog_archived_at IS NOT NULL) archived_path,
          place.updated_at,ARRAY[place.id] container_ids,CASE WHEN place.kind='SECTOR' THEN place.id ELSE NULL::uuid END sector_id,
          CASE WHEN place.kind='REGION' THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object(
            'nodeId','branch:ungrouped','name','Ungrouped','kind','BRANCH')) END ||
            jsonb_build_array(jsonb_build_object('nodeId','place:'||place.id,'name',place.name,'kind',place.kind)) path,
          CASE WHEN place.kind='REGION' THEN ARRAY[place.name]::text[] ELSE ARRAY['~ Ungrouped',place.name]::text[] END sort_path
        FROM rockdev.development_place_containers place WHERE $11<>'CANDIDATES' AND place.parent_id IS NULL AND place.tombstoned_at IS NULL
          AND ($10::boolean OR place.lifecycle<>'BUSTED')
          AND NOT rockdev.product_place_is_quarantined(place.id,NULL)
        UNION ALL
        SELECT child.id,child.parent_id,child.kind::text,child.name,child.lifecycle::text,
          (parent.archived_path OR child.lifecycle='ARCHIVED' OR child.catalog_archived_at IS NOT NULL),child.updated_at,
          parent.container_ids||child.id,CASE WHEN child.kind='SECTOR' THEN child.id ELSE parent.sector_id END,
          parent.path||jsonb_build_array(jsonb_build_object('nodeId','place:'||child.id,'name',child.name,'kind',child.kind)),
          parent.sort_path||child.name
        FROM rockdev.development_place_containers child JOIN containers parent ON parent.id=child.parent_id
        WHERE child.tombstoned_at IS NULL AND ($10::boolean OR child.lifecycle<>'BUSTED')
          AND NOT rockdev.product_place_is_quarantined(child.id,NULL)
      ), boulders AS (
        SELECT boulder.id,boulder.parent_place_id,boulder.name,boulder.feature_kind,
          CASE WHEN boulder.archived_at IS NOT NULL OR coalesce(parent.archived_path,false) THEN 'ARCHIVED' ELSE boulder.standalone_lifecycle::text END stage,
          boulder.updated_at,boulder.archived_at,(boulder.archived_at IS NOT NULL OR coalesce(parent.archived_path,false)) archived_path,parent.sector_id,
          coalesce(parent.container_ids,ARRAY[]::uuid[]) container_ids,
          coalesce(parent.path,jsonb_build_array(jsonb_build_object('nodeId','branch:ungrouped','name','Ungrouped','kind','BRANCH')))||
            jsonb_build_array(jsonb_build_object('nodeId','place:'||boulder.id,'name',boulder.name,'kind','BOULDER')) path,
          coalesce(parent.sort_path,ARRAY['~ Ungrouped']::text[])||boulder.name sort_path
        FROM rockdev.boulders boulder LEFT JOIN containers parent ON parent.id=boulder.parent_place_id
        WHERE $11<>'CANDIDATES' AND boulder.place_epoch=2 AND boulder.tombstoned_at IS NULL AND
          ($10::boolean OR boulder.standalone_lifecycle<>'BUSTED') AND
          (boulder.parent_place_id IS NULL OR parent.id IS NOT NULL)
          AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id)
          AND ($8::uuid[] IS NULL OR boulder.id=ANY($8::uuid[]))
      ), nodes AS (
        SELECT 'place:'||place.id node_id,CASE WHEN place.parent_id IS NULL THEN
            CASE WHEN place.kind='REGION' THEN NULL::text ELSE 'branch:ungrouped' END ELSE 'place:'||place.parent_id END parent_node_id,
          place.kind,place.name,place.path,place.sort_path,place.id place_id,NULL::uuid candidate_id,
          NULL::uuid photo_id,NULL::uuid problem_id,place.id map_place_id,place.stage,
          CASE WHEN place.archived_path THEN 'ARCHIVED' ELSE 'ACTIVE' END archive_state,
          place.updated_at last_edited_at,NULL::text grade,NULL::text description,NULL::text stable_code,NULL::text feature_kind,
          place.container_ids,NULL::uuid boulder_id,place.sector_id,
          coalesce((SELECT jsonb_agg(jsonb_build_object('key',value.key,'valueSchemaVersion',value.value_schema_version,
            'resolution','DIRECT','sourceSubject',jsonb_build_object('kind','PLACE','subjectId',place.id),
            'observedAt',value.observed_at,'value',value.payload) ORDER BY value.key)
            FROM rockdev.subject_characteristics value WHERE value.container_place_id=place.id AND value.status='ACTIVE'),'[]'::jsonb) characteristics,
          (EXISTS(SELECT 1 FROM rockdev.development_place_containers child WHERE child.parent_id=place.id AND child.tombstoned_at IS NULL
              AND ($10::boolean OR child.lifecycle<>'BUSTED') AND NOT rockdev.product_place_is_quarantined(child.id,NULL))
            OR EXISTS(SELECT 1 FROM rockdev.boulders child WHERE child.parent_place_id=place.id AND child.place_epoch=2 AND child.tombstoned_at IS NULL
              AND ($10::boolean OR child.standalone_lifecycle<>'BUSTED') AND NOT rockdev.product_place_is_quarantined(NULL,child.id))
            OR ($13::boolean AND EXISTS(SELECT 1 FROM rockdev.catalog_source_landmarks landmark WHERE landmark.parent_record_id=place.id AND landmark.withdrawn_at IS NULL))) has_children
        FROM containers place
        UNION ALL
        SELECT 'place:'||boulder.id,CASE WHEN boulder.parent_place_id IS NULL THEN 'branch:ungrouped' ELSE 'place:'||boulder.parent_place_id END,
          'BOULDER',boulder.name,boulder.path,boulder.sort_path,boulder.id,NULL::uuid,NULL::uuid,NULL::uuid,boulder.id,boulder.stage,
          CASE WHEN boulder.archived_path THEN 'ARCHIVED' ELSE 'ACTIVE' END,boulder.updated_at,
          NULL::text,NULL::text,NULL::text,boulder.feature_kind,boulder.container_ids,boulder.id,boulder.sector_id,
          coalesce((SELECT jsonb_agg(jsonb_build_object('key',value.key,'valueSchemaVersion',value.value_schema_version,
            'resolution','DIRECT','sourceSubject',jsonb_build_object('kind','PLACE','subjectId',boulder.id),
            'observedAt',value.observed_at,'value',value.payload) ORDER BY value.key)
            FROM rockdev.subject_characteristics value WHERE value.boulder_id=boulder.id AND value.status='ACTIVE'),'[]'::jsonb),
          EXISTS(SELECT 1 FROM rockdev.photo_submissions submission JOIN rockdev.protected_photos photo
            ON photo.submission_id=submission.id AND photo.deleted_at IS NULL AND photo.publication_state='ACTIVE'
            WHERE submission.boulder_id=boulder.id AND submission.archived_at IS NULL) OR EXISTS(SELECT 1 FROM rockdev.undrawn_problems problem WHERE problem.boulder_id=boulder.id AND problem.drawing_document_id IS NULL)
        FROM boulders boulder
        UNION ALL
        SELECT 'photo:'||photo.id,'place:'||boulder.id,'PHOTO','Photo '||to_char(submission.captured_at,'YYYY-MM-DD'),
          boulder.path||jsonb_build_array(jsonb_build_object('nodeId','photo:'||photo.id,'name','Photo '||to_char(submission.captured_at,'YYYY-MM-DD'),'kind','PHOTO')),
          boulder.sort_path||to_char(submission.captured_at,'YYYY-MM-DD')||photo.id::text,
          boulder.id,NULL::uuid,photo.id,NULL::uuid,boulder.id,boulder.stage,
          CASE WHEN document.archived_at IS NOT NULL OR boulder.archived_path THEN 'ARCHIVED' ELSE 'ACTIVE' END,
          greatest(boulder.updated_at,submission.captured_at),NULL::text,NULL::text,NULL::text,NULL::text,
          boulder.container_ids,boulder.id,boulder.sector_id,'[]'::jsonb,
          EXISTS(SELECT 1 FROM rockdev.topo_lines line WHERE line.drawing_document_id=document.id AND line.state='ACTIVE')
        FROM boulders boulder JOIN rockdev.photo_submissions submission ON submission.boulder_id=boulder.id AND submission.archived_at IS NULL
        JOIN rockdev.protected_photos photo ON photo.submission_id=submission.id AND photo.deleted_at IS NULL
          AND photo.publication_state='ACTIVE'
        LEFT JOIN rockdev.drawing_documents document ON document.photo_id=photo.id
        UNION ALL
        SELECT 'problem:'||line.id,'photo:'||photo.id,'PROBLEM',coalesce(nullif(line.problem_name,''),'Problem '||coalesce(numbers.number,1)::text),
          boulder.path||jsonb_build_array(jsonb_build_object('nodeId','photo:'||photo.id,'name','Photo '||to_char(submission.captured_at,'YYYY-MM-DD'),'kind','PHOTO'),
            jsonb_build_object('nodeId','problem:'||line.id,'name',coalesce(nullif(line.problem_name,''),'Problem '||coalesce(numbers.number,1)::text),'kind','PROBLEM')),
          boulder.sort_path||to_char(submission.captured_at,'YYYY-MM-DD')||photo.id::text||line.stable_code,
          boulder.id,NULL::uuid,photo.id,line.id,boulder.id,boulder.stage,
          CASE WHEN line.archived_at IS NOT NULL OR document.archived_at IS NOT NULL OR boulder.archived_path THEN 'ARCHIVED' ELSE 'ACTIVE' END,
          greatest(boulder.updated_at,line.created_at,coalesce(line.archived_at,line.created_at)),
          nullif(concat_ws(' ',line.grade_system,line.grade_value),''),line.description,line.stable_code,NULL::text,
          boulder.container_ids,boulder.id,boulder.sector_id,
          coalesce((SELECT jsonb_agg(jsonb_build_object('key',value.key,'valueSchemaVersion',value.value_schema_version,
            'resolution','DIRECT','sourceSubject',jsonb_build_object('kind','PROBLEM','subjectId',line.id),
            'observedAt',value.observed_at,'value',value.payload) ORDER BY value.key)
            FROM rockdev.subject_characteristics value WHERE value.topo_line_id=line.id AND value.status='ACTIVE'),'[]'::jsonb),false
        FROM boulders boulder JOIN rockdev.photo_submissions submission ON submission.boulder_id=boulder.id AND submission.archived_at IS NULL
        JOIN rockdev.protected_photos photo ON photo.submission_id=submission.id AND photo.deleted_at IS NULL
          AND photo.publication_state='ACTIVE'
        JOIN rockdev.drawing_documents document ON document.photo_id=photo.id
        JOIN rockdev.topo_lines line ON line.drawing_document_id=document.id AND line.state='ACTIVE'
        LEFT JOIN rockdev.current_problem_numbers numbers ON numbers.problem_id=line.id
        UNION ALL
        SELECT 'problem:'||problem.id,coalesce('place:'||boulder.id,'place:'||container.id,'branch:ungrouped'),
          'PROBLEM',problem.name,
          coalesce(boulder.path,container.path,jsonb_build_array(jsonb_build_object('nodeId','branch:ungrouped','name','Ungrouped','kind','BRANCH')))||
            jsonb_build_array(jsonb_build_object('nodeId','problem:'||problem.id,'name',problem.name,'kind','PROBLEM')),
          coalesce(boulder.sort_path,container.sort_path,ARRAY['~ Ungrouped']::text[])||problem.name,
          coalesce(boulder.id,container.id),NULL::uuid,NULL::uuid,problem.id,coalesce(boulder.id,container.id),
          coalesce(boulder.stage,container.stage,'POTENTIAL_UNVISITED'),
          CASE WHEN problem.archived_at IS NOT NULL OR coalesce(boulder.archived_path,container.archived_path,false) THEN 'ARCHIVED' ELSE 'ACTIVE' END,
          problem.updated_at,problem.grade,problem.description,problem.id::text,NULL::text,
          coalesce(boulder.container_ids,container.container_ids,ARRAY[]::uuid[]),boulder.id,coalesce(boulder.sector_id,container.sector_id),'[]'::jsonb,false
        FROM rockdev.undrawn_problems problem LEFT JOIN boulders boulder ON boulder.id=problem.boulder_id
        LEFT JOIN containers container ON container.id=problem.container_place_id
        WHERE problem.drawing_document_id IS NULL AND (problem.boulder_id IS NULL OR boulder.id IS NOT NULL)
          AND (problem.container_place_id IS NULL OR container.id IS NOT NULL)
          AND ($8::uuid[] IS NULL OR coalesce(boulder.id,container.id)=ANY($8::uuid[]))
        UNION ALL
        SELECT 'landmark:'||landmark.id,coalesce('place:'||boulder.id,'place:'||container.id,'branch:ungrouped'),'LANDMARK',landmark.name,
          coalesce(boulder.path,container.path,jsonb_build_array(jsonb_build_object('nodeId','branch:ungrouped','name','Ungrouped','kind','BRANCH')))||
            jsonb_build_array(jsonb_build_object('nodeId','landmark:'||landmark.id,'name',landmark.name,'kind','LANDMARK')),
          coalesce(boulder.sort_path,container.sort_path,ARRAY['~ Ungrouped']::text[])||landmark.name,
          coalesce(boulder.id,container.id),NULL::uuid,NULL::uuid,NULL::uuid,coalesce(boulder.id,container.id),
          coalesce(boulder.stage,container.stage,'POTENTIAL_UNVISITED'),
          CASE WHEN coalesce(boulder.archived_path,container.archived_path,false) THEN 'ARCHIVED' ELSE 'ACTIVE' END,
          landmark.updated_at,NULL::text,nullif(landmark.description,''),NULL::text,NULL::text,
          coalesce(boulder.container_ids,container.container_ids,ARRAY[]::uuid[]),boulder.id,coalesce(boulder.sector_id,container.sector_id),'[]'::jsonb,false
        FROM rockdev.catalog_source_landmarks landmark LEFT JOIN boulders boulder ON boulder.id=landmark.parent_record_id
        LEFT JOIN containers container ON container.id=landmark.parent_record_id
        WHERE $13::boolean AND landmark.withdrawn_at IS NULL AND (landmark.parent_record_id IS NULL OR boulder.id IS NOT NULL OR container.id IS NOT NULL)
          AND ($8::uuid[] IS NULL OR coalesce(boulder.id,container.id)=ANY($8::uuid[]))
        ${candidateNodes}
      ), cursor_node AS MATERIALIZED (
        SELECT node_id,sort_path,grade,last_edited_at FROM nodes WHERE node_id=$9::text
      ), filtered AS (
        SELECT n.* FROM nodes n WHERE
          ($1::text='' OR strpos(rockdev.normalize_search_text(CASE WHEN n.kind='PROBLEM' THEN
            concat_ws(' ',n.name,n.stable_code,n.grade,n.description,replace(n.characteristics::text,'_',' '))
            WHEN n.kind='PHOTO' THEN '' ELSE concat_ws(' ',n.name,replace(n.characteristics::text,'_',' ')) END),
            rockdev.normalize_search_text($1))>0 OR EXISTS(SELECT 1 FROM rockdev.development_place_containers named
              CROSS JOIN LATERAL unnest(named.name_components) part WHERE named.id=n.place_id
                AND strpos(rockdev.normalize_search_text(part),rockdev.normalize_search_text($1))>0))
          AND ($2::text IS NULL OR n.kind=$2 OR n.feature_kind=$2)
          AND ($3::text IS NULL OR n.stage=$3 OR ($3='ARCHIVED' AND n.archive_state='ARCHIVED'))
          AND ($10::boolean OR n.stage<>'BUSTED')
          AND ($4='ALL' OR ($4='ACTIVE' AND n.archive_state='ACTIVE') OR ($4='ARCHIVED' AND n.archive_state='ARCHIVED'))
          AND ($8::uuid[] IS NULL OR n.map_place_id=ANY($8::uuid[]))
          AND ($12::text IS NULL OR n.parent_node_id=$12)
          AND ($9::text IS NULL OR EXISTS(SELECT 1 FROM cursor_node anchor WHERE ${after}))
          AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements($7::jsonb) f WHERE f->>'scope' IN ('PLACE','PROBLEM','BOTH')
            AND NOT (
              (f->>'scope' IN ('PLACE','BOTH') AND EXISTS(SELECT 1 FROM rockdev.subject_characteristics value
                WHERE value.status='ACTIVE' AND value.key::text=f->>'key' AND
                  (value.container_place_id=ANY(n.container_ids) OR value.boulder_id=n.boulder_id) AND ${sameKeyValueMatch}))
              OR (f->>'scope' IN ('PROBLEM','BOTH') AND EXISTS(SELECT 1 FROM rockdev.subject_characteristics value
                WHERE value.status='ACTIVE' AND value.key::text=f->>'key' AND value.topo_line_id=n.problem_id AND ${sameKeyValueMatch}))
            ))
          AND (NOT EXISTS(SELECT 1 FROM jsonb_array_elements($7::jsonb) f WHERE f->>'scope'='APPROACH')
            OR (NOT (SELECT enabled FROM rockdev.shared_approach_runtime_state WHERE singleton) AND EXISTS(SELECT 1 FROM rockdev.approach_routes route
              LEFT JOIN rockdev.sector_access_points access_point ON access_point.id=route.destination_access_point_id
              LEFT JOIN rockdev.boulders destination ON destination.id=route.destination_boulder_id
              LEFT JOIN rockdev.development_place_containers destination_parent ON destination_parent.id=destination.parent_place_id
              WHERE route.tombstoned_at IS NULL AND route.availability='AVAILABLE' AND
                coalesce(access_point.sector_id,CASE WHEN destination_parent.kind='SECTOR' THEN destination_parent.id END)=n.sector_id
                AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements($7::jsonb) f WHERE f->>'scope'='APPROACH'
                  AND NOT EXISTS(SELECT 1 FROM (
                    SELECT value.key::text key,value.payload FROM rockdev.subject_characteristics value
                      WHERE value.approach_route_id=route.id AND value.status='ACTIVE'
                    UNION ALL SELECT 'APPROACH_DISTANCE',jsonb_build_object('distanceMetres',route.distance_metres,
                      'stars',CASE WHEN route.distance_metres<=500 THEN 3 WHEN route.distance_metres<=2000 THEN 2 ELSE 1 END)
                  ) value WHERE value.key=f->>'key' AND ${sameKeyValueMatch}))))
            OR ((SELECT enabled FROM rockdev.shared_approach_runtime_state WHERE singleton) AND n.kind='SECTOR'
              AND EXISTS(SELECT 1 FROM rockdev.shared_approach_owners owner
                JOIN rockdev.shared_approaches approach ON approach.id=owner.approach_id AND approach.retired_at IS NULL
                CROSS JOIN LATERAL jsonb_array_elements(approach.payload->'paths') paths(path)
                WHERE owner.sector_id=n.place_id AND owner.retired_at IS NULL AND path->>'pathId'=owner.path_id::text
                AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements($7::jsonb) f WHERE f->>'scope'='APPROACH'
                  AND NOT EXISTS(SELECT 1 FROM (
                    SELECT characteristic->>'key' key,characteristic->'value' payload
                      FROM jsonb_array_elements(path->'characteristics') authored(characteristic)
                      WHERE characteristic->>'status'='ACTIVE' AND characteristic->>'geometryRevision'=path->>'geometryRevision'
                    UNION ALL SELECT 'APPROACH_DISTANCE',jsonb_build_object('distanceMetres',(path->>'distanceMetres')::float8,
                      'stars',CASE WHEN (path->>'distanceMetres')::float8<=500 THEN 3 WHEN (path->>'distanceMetres')::float8<=2000 THEN 2 ELSE 1 END)
                  ) value WHERE value.key=f->>'key' AND ${sameKeyValueMatch})))))
      ) SELECT n.node_id,n.parent_node_id,n.kind,n.name,n.path,n.place_id,n.candidate_id,n.photo_id,n.problem_id,n.map_place_id,
        n.stage,n.archive_state,n.last_edited_at,n.grade,n.description,n.characteristics,n.has_children
      FROM filtered n ORDER BY ${order} OFFSET $6 LIMIT $5
    `,[query.q,query.kind??null,query.stage??null,query.archive,query.limit+1,position.offset,
      JSON.stringify(descriptors(query.characteristicFilters)),mapPlaceIds??null,position.after,
      shouldIncludeBusted(query.includeBusted,query.stage),query.records??"ALL",query.parentNodeId??null,query.landmarks==='INCLUDE']);
      await client.query('COMMIT');
    } catch(error) {
      await client.query('ROLLBACK').catch(()=>undefined);
      throw error;
    } finally { client.release(); }
    const nodes=result.rows.slice(0,query.limit).map(row=>({nodeId:row.node_id,parentNodeId:row.parent_node_id,
      kind:row.kind,name:row.name,path:row.path,placeId:row.place_id,candidateId:row.candidate_id,photoId:row.photo_id,
      problemId:row.problem_id,mapPlaceId:row.map_place_id,stage:row.stage,archiveState:row.archive_state,
      lastEditedAt:row.last_edited_at.toISOString(),grade:row.grade,description:row.description,
      characteristics:row.characteristics,matched:true,hasChildren:row.has_children}));
    const nextCursor=result.rows.length>query.limit?Buffer.from(JSON.stringify({after:nodes.at(-1)!.nodeId,hash:scopeHash(query)}),"utf8").toString("base64url"):null;
    return RockdevBrowsePageV2Schema.parse({schemaVersion:2,contract:"topomare.rockdev.browse-page.v2",mode:query.mode,
      nodes,nextCursor,filterCatalogVersion:1});
  }
}
