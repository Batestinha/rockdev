import {createHash} from "node:crypto";
import {DatabaseSync} from "node:sqlite";
import {canonicalJson} from "@topomare/rockdev-contracts";
import {z} from "zod";
import {ClimbingReplicaProvenanceSchema} from '@topomare/rockexplorer/climbing/replica';
import {geoPackagePoint,TerminalPublicationError} from "./mergin-offline-publisher.js";

const Uuid=z.string().uuid();
const Revision=z.union([z.number().int().positive().safe(),z.string().regex(/^[1-9][0-9]*$/u)
  .transform(Number).pipe(z.number().int().positive().safe())]);
const Characteristic=z.object({key:z.string(),valueSchemaVersion:z.number().int().positive(),value:z.unknown()}).strict();
const Base=z.object({schemaVersion:z.literal(6),contract:z.literal("topomare.rockdev.service-projection.v6"),
  mutationId:Uuid,recordId:Uuid,placeId:Uuid,fieldKey:z.string().min(1).max(80),fieldRevision:Revision,
  actorUserId:Uuid.nullable(),ownerChange:ClimbingReplicaProvenanceSchema.optional(),characteristics:z.array(Characteristic).max(32)});
const PlaceRecord=z.object({id:Uuid,parent_feature_id:Uuid.nullable(),name:z.string().min(1).max(240),
  kind:z.enum(["REGION","AREA","SECTOR","SEARCH_AREA"]).optional(),feature_kind:z.enum(["BOULDER","LOW_CLIFF"]).nullable().optional(),
  notes:z.string().nullable().optional(),lifecycle:z.string(),aggregate_revision:Revision,geometry_revision:Revision,
  deleted:z.boolean().optional(),
  source_feature_id:Uuid.nullable(),location:z.object({type:z.literal("Point"),
    coordinates:z.tuple([z.number(),z.number()])}).nullable(),updated_at:z.coerce.date()}).passthrough();
const ProblemRecord=z.object({id:Uuid,stable_code:z.string(),problem_name:z.string().nullable(),
  grade_system:z.string().nullable(),grade_value:z.string().nullable(),description:z.string().nullable(),
  deleted:z.boolean().optional(),
  metadata_revision:Revision,boulder_source_feature_id:Uuid,updated_at:z.coerce.date()}).passthrough();
export const ServiceProjectionSnapshotV6Schema=z.discriminatedUnion("recordKind",[
  Base.extend({recordKind:z.literal("PLACE"),subjectKind:z.enum(["CONTAINER_PLACE","BOULDER"]),
    record:PlaceRecord}),
  Base.extend({recordKind:z.literal("PROBLEM"),subjectKind:z.literal("TOPO_LINE"),record:ProblemRecord}),
]).superRefine((snapshot,context)=>{
  if(snapshot.actorUserId===null&&!snapshot.ownerChange)
    context.addIssue({code:'custom',message:'A service-authored projection requires its retained owner event'});
});
export type ServiceProjectionSnapshotV6=z.infer<typeof ServiceProjectionSnapshotV6Schema>;

export const serviceProjectionMarkerPath=(mutationId:string)=>`service-projections-v6/${Uuid.parse(mutationId)}.json`;
export const serviceProjectionMarkerBytes=(snapshot:ServiceProjectionSnapshotV6)=>Buffer.from(canonicalJson({
  schemaVersion:6,contract:"topomare.rockdev.service-projection-marker.v6",
  mutationId:snapshot.mutationId,recordKind:snapshot.recordKind,recordId:snapshot.recordId,
  placeId:snapshot.placeId,actorUserId:snapshot.actorUserId,
  snapshotSha256:createHash("sha256").update(canonicalJson(snapshot)).digest("hex"),
}),"utf8");

const oldContainerStageCheck="CHECK (kind NOT IN ('REGION','AREA','SECTOR') OR lifecycle IN ('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED'))";
const currentContainerStageCheck="CHECK (kind NOT IN ('REGION','AREA','SECTOR') OR lifecycle IN ('POTENTIAL_UNVISITED','DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED'))";
const oldContainerLocationCheck="CHECK (kind='BOULDER' OR geom IS NOT NULL)";
const currentContainerLocationCheck="CHECK (geom IS NULL OR typeof(geom)='blob')";

/** Field-v5 was published before automatic Potential groups existed. Upgrade
 * the downloaded GeoPackage in one transaction, retaining its native schema
 * version, rows, feature IDs, and any indexes or triggers added by QGIS. */
function permitPotentialContainers(database:DatabaseSync):void{
  const definition=database.prepare(`SELECT sql FROM sqlite_master
    WHERE type='table' AND name='development_places'`).get() as {sql:string}|undefined;
  if(!definition?.sql)throw new TerminalPublicationError("field_schema_mismatch","Native place table is missing");
  if(definition.sql.includes(currentContainerStageCheck)&&definition.sql.includes(currentContainerLocationCheck))return;
  if(!definition.sql.includes(oldContainerStageCheck)&&!definition.sql.includes(currentContainerStageCheck))throw new TerminalPublicationError("field_schema_mismatch",
    "Native place stage constraint differs from reviewed field-v5 schema");
  if(!definition.sql.includes(oldContainerLocationCheck)&&!definition.sql.includes(currentContainerLocationCheck))
    throw new TerminalPublicationError('field_schema_mismatch','Native place location constraint differs');
  const create=definition.sql.replace(/^CREATE TABLE\s+(?:development_places|"development_places")\s*\(/iu,
    "CREATE TABLE development_places_rockdev_v6_upgrade (").replace(oldContainerStageCheck,currentContainerStageCheck)
    .replace(oldContainerLocationCheck,currentContainerLocationCheck);
  if(create===definition.sql||!create.startsWith("CREATE TABLE development_places_rockdev_v6_upgrade ("))
    throw new TerminalPublicationError("field_schema_mismatch","Native place table cannot be upgraded safely");
  const dependent=(database.prepare(`SELECT type,sql FROM sqlite_master
    WHERE tbl_name='development_places' AND type IN ('index','trigger') AND sql IS NOT NULL`).all() as
    {type:string;sql:string}[]).map(row=>row.sql);
  database.exec("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE");
  try{
    database.exec(create);
    database.exec(`INSERT INTO development_places_rockdev_v6_upgrade SELECT * FROM development_places;
      DROP TABLE development_places;
      ALTER TABLE development_places_rockdev_v6_upgrade RENAME TO development_places;`);
    for(const sql of dependent)database.exec(sql);
    if(database.prepare("PRAGMA foreign_key_check").all().length)
      throw new TerminalPublicationError("field_schema_mismatch","Native place references fail after stage upgrade");
    database.exec("COMMIT");
  }catch(error){database.exec("ROLLBACK");throw error;}
  finally{database.exec("PRAGMA foreign_keys = ON");}
}

/** The native GeoPackage is a projection. The full committed state remains in
 * Rockdev and in this service-authored sidecar, including metadata absent from
 * older field schema columns. */
export function applyServiceProjectionV6(database:DatabaseSync,input:unknown):void{
  const snapshot=ServiceProjectionSnapshotV6Schema.parse(input);
  const schema=database.prepare("SELECT schema_version FROM topomare_field_schema WHERE singleton=1").get() as
    {schema_version?:unknown}|undefined;
  if(schema?.schema_version!=="rockdev-field-v5")throw new TerminalPublicationError("field_schema_mismatch",
    "Service projections require the current field-v5 GeoPackage");
  permitPotentialContainers(database);
  database.exec("PRAGMA foreign_keys = ON; BEGIN IMMEDIATE");
  try{
    database.exec(`CREATE TABLE IF NOT EXISTS rockdev_service_projection_v6 (
      record_kind TEXT NOT NULL,record_id TEXT NOT NULL,mutation_id TEXT NOT NULL UNIQUE,
      aggregate_revision INTEGER NOT NULL,snapshot_sha256 TEXT NOT NULL,snapshot_json TEXT NOT NULL,
      human_actor_user_id TEXT,PRIMARY KEY(record_kind,record_id))`);
    // Older native snapshots required a human for every event. Keep their
    // retained rows while allowing an explicitly attributed owner service event.
    const actorColumn=database.prepare('PRAGMA table_info(rockdev_service_projection_v6)').all()
      .find(column=>column.name==='human_actor_user_id');
    if(actorColumn?.notnull===1){
      const definition=String(database.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='rockdev_service_projection_v6'").get()!.sql);
      const create=definition.replace(/^CREATE TABLE\s+(?:rockdev_service_projection_v6|"rockdev_service_projection_v6")\s*\(/iu,'CREATE TABLE rockdev_service_projection_v6_owner_upgrade (')
        .replace(/human_actor_user_id TEXT NOT NULL/iu,'human_actor_user_id TEXT');
      if(create===definition||!create.startsWith('CREATE TABLE rockdev_service_projection_v6_owner_upgrade ('))
        throw new TerminalPublicationError('field_schema_mismatch','Native owner provenance table differs');
      const indexes=database.prepare("SELECT sql FROM sqlite_master WHERE tbl_name='rockdev_service_projection_v6' AND type IN ('index','trigger') AND sql IS NOT NULL").all();
      database.exec(create);
      database.exec(`INSERT INTO rockdev_service_projection_v6_owner_upgrade SELECT * FROM rockdev_service_projection_v6;
        DROP TABLE rockdev_service_projection_v6;
        ALTER TABLE rockdev_service_projection_v6_owner_upgrade RENAME TO rockdev_service_projection_v6;`);
      for(const index of indexes)database.exec(String(index.sql));
    }
    const digest=createHash("sha256").update(canonicalJson(snapshot)).digest("hex");
    const revision=snapshot.recordKind==="PLACE"?snapshot.record.aggregate_revision:snapshot.record.metadata_revision;
    const existing=database.prepare(`SELECT aggregate_revision,snapshot_sha256,snapshot_json FROM rockdev_service_projection_v6
      WHERE record_kind=? AND record_id=?`).get(snapshot.recordKind,snapshot.recordId) as
      {aggregate_revision:number;snapshot_sha256:string;snapshot_json:string}|undefined;
    // A revision only orders snapshots of one identity. A record the owner merged away was first
    // projected as its survivor (source_feature_id = survivor, the survivor's revision) and later as
    // itself, archived, at its own lower revision; comparing across those identities refused the
    // archived record for good (2026-11-09: Monte Rodel and 7 other merged places). The native row
    // check below compares within one identity, since the row id is the source feature.
    const sameIdentity=existing===undefined||identityIn(existing.snapshot_json,snapshot.recordKind)===identityOf(snapshot);
    if(existing&&sameIdentity&&existing.aggregate_revision>revision)throw new TerminalPublicationError("projection_revision_conflict",
      "Native service projection has a newer revision");
    // Archiving or restoring a problem changes only whether it exists, not its metadata revision, so
    // a deletion (or a restore) legitimately arrives at the revision already published. Without this the
    // deletion was refused for good and archived problems stayed on field devices (2026-11-09: 317).
    const existenceChange=existing!==undefined&&deletedIn(existing.snapshot_json)!==Boolean(snapshot.record.deleted);
    if(existing&&sameIdentity&&existing.aggregate_revision===revision&&existing.snapshot_sha256!==digest&&!existenceChange)
      throw new TerminalPublicationError("projection_revision_conflict","Native revision has different content");
    const characteristics=canonicalJson(snapshot.characteristics);
    if(snapshot.recordKind==="PLACE"){
      const place=snapshot.record,sourceId=place.source_feature_id??place.id;
      const kind=snapshot.subjectKind==="BOULDER"?"BOULDER":String(place.kind);
      const location=place.location?geoPackagePoint(...place.location.coordinates):null;
      const native=database.prepare("SELECT aggregate_revision,kind FROM development_places WHERE id=?").get(sourceId) as
        {aggregate_revision:number;kind:string}|undefined;
      if(native&&native.aggregate_revision>place.aggregate_revision)throw new TerminalPublicationError(
        "projection_revision_conflict","Native place has newer data");
      // A boulder and a container are different subjects. One container kind becoming another is the
      // owner reclassifying a place (a sector that holds sectors became an area, 2026-11-08) and the
      // row's own CHECKs still hold it; refusing it left the field package on the old kind for good.
      if(native&&native.kind!==kind&&(native.kind==="BOULDER"||kind==="BOULDER"))
        throw new TerminalPublicationError("projection_identity_conflict",
          "Native place kind differs from the committed Rockdev place");
      if(place.deleted)database.prepare("DELETE FROM development_places WHERE id=?").run(sourceId);
      else if(native)database.prepare(`UPDATE development_places SET kind=?,parent_id=?,feature_kind=?,name=?,lifecycle=?,aggregate_revision=?,geometry_revision=?,
        notes=?,characteristics_json=?,observed_at=?,projection_intent_id=?,geom=? WHERE id=?`).run(
        kind,place.parent_feature_id,snapshot.subjectKind==="BOULDER"?place.feature_kind??"BOULDER":null,
        place.name,place.lifecycle,place.aggregate_revision,place.geometry_revision,
        snapshot.subjectKind==="BOULDER"?place.notes??null:null,characteristics,
        place.updated_at.toISOString(),snapshot.mutationId,location,sourceId);
      else database.prepare(`INSERT INTO development_places(id,kind,parent_id,feature_kind,name,lifecycle,
        aggregate_revision,geometry_revision,notes,characteristics_json,observed_at,projection_intent_id,geom)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(sourceId,kind,place.parent_feature_id,
          snapshot.subjectKind==="BOULDER"?place.feature_kind??"BOULDER":null,place.name,place.lifecycle,
          place.aggregate_revision,place.geometry_revision,snapshot.subjectKind==="BOULDER"?place.notes??null:null,
          characteristics,place.updated_at.toISOString(),snapshot.mutationId,location);
    }else{
      const problem=snapshot.record;
      const native=database.prepare("SELECT metadata_revision FROM development_problems WHERE id=?").get(problem.id) as
        {metadata_revision:number}|undefined;
      if(native&&native.metadata_revision>problem.metadata_revision)throw new TerminalPublicationError(
        "projection_revision_conflict","Native problem has newer data");
      if(problem.deleted)database.prepare("DELETE FROM development_problems WHERE id=?").run(problem.id);
      else if(native)database.prepare(`UPDATE development_problems SET problem_name=?,metadata_revision=?,
        characteristics_json=?,observed_at=?,projection_intent_id=? WHERE id=?`).run(problem.problem_name,
          problem.metadata_revision,characteristics,problem.updated_at.toISOString(),snapshot.mutationId,problem.id);
      else database.prepare(`INSERT INTO development_problems(id,boulder_id,problem_name,stable_code,
        metadata_revision,characteristics_json,observed_at,projection_intent_id) VALUES(?,?,?,?,?,?,?,?)`).run(
          problem.id,problem.boulder_source_feature_id,problem.problem_name,problem.stable_code,
          problem.metadata_revision,characteristics,problem.updated_at.toISOString(),snapshot.mutationId);
    }
    database.prepare(`INSERT INTO rockdev_service_projection_v6(record_kind,record_id,mutation_id,
      aggregate_revision,snapshot_sha256,snapshot_json,human_actor_user_id) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(record_kind,record_id) DO UPDATE SET mutation_id=excluded.mutation_id,
      aggregate_revision=excluded.aggregate_revision,snapshot_sha256=excluded.snapshot_sha256,
      snapshot_json=excluded.snapshot_json,human_actor_user_id=excluded.human_actor_user_id`).run(
      snapshot.recordKind,snapshot.recordId,snapshot.mutationId,revision,digest,canonicalJson(snapshot),snapshot.actorUserId);
    database.exec("COMMIT");
  }catch(error){database.exec("ROLLBACK");throw error;}
}

function deletedIn(snapshotJson:string):boolean{
  try{return Boolean((JSON.parse(snapshotJson) as {record?:{deleted?:unknown}}).record?.deleted);}catch{return false;}
}

function identityOf(snapshot:{recordKind:string;record:{id:string;source_feature_id?:string|null}}):string{
  return snapshot.recordKind==="PLACE"?String(snapshot.record.source_feature_id??snapshot.record.id):String(snapshot.record.id);
}

function identityIn(snapshotJson:string,recordKind:string):string|undefined{
  try{
    const parsed=JSON.parse(snapshotJson) as {recordKind?:string;record?:{id?:string;source_feature_id?:string|null}};
    if(!parsed.record?.id)return undefined;
    return identityOf({recordKind:parsed.recordKind??recordKind,record:{id:parsed.record.id,source_feature_id:parsed.record.source_feature_id??null}});
  }catch{return undefined;}
}
