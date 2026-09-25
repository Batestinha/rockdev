import {createHash} from "node:crypto";
import {constants} from "node:fs";
import {open} from "node:fs/promises";
import {isAbsolute} from "node:path";
import {resolve} from "node:path";
import {canonicalJson} from "@topomare/rockdev-contracts";
import {createDatabasePool} from "../services/api/src/database.js";
import {readMerginProvisioningInputs} from "./lib/mergin-provisioning.js";
import {fieldV5TemplateFiles,initializeFieldV5,MerginFieldTemplateTransport} from "./lib/mergin-field-template.js";

if(process.argv.length!==4||process.argv[2]!=="--manifest"||!process.argv[3]?.startsWith("/"))
  throw new Error("usage: ack-field-v5-template-upgrade.ts --manifest /absolute/manifest.json");
const inputs=await readMerginProvisioningInputs(process.argv[3]);
if(inputs.operatorCredential.login!=="topomare-operator"||
  inputs.manifest.operatorTopomareUserId!=="00000000-0000-4000-8000-000000000001")
  throw new Error("field-v5 upgrade receipt requires the registered Mergin operator");
const pool=createDatabasePool(inputs.databaseUrl);
const ownerDatabaseUrlFile=process.env.ROCKDEV_DATABASE_URL_FILE;
if(!ownerDatabaseUrlFile||!isAbsolute(ownerDatabaseUrlFile))
  throw new Error("ROCKDEV_DATABASE_URL_FILE must name the private database owner credential");
const ownerCredentialHandle=await open(ownerDatabaseUrlFile,constants.O_RDONLY|constants.O_NOFOLLOW);
const ownerCredentialStat=await ownerCredentialHandle.stat();
if(!ownerCredentialStat.isFile()||ownerCredentialStat.size<32||ownerCredentialStat.size>4096||
  (ownerCredentialStat.mode&0o077)!==0){
  await ownerCredentialHandle.close();
  throw new Error("database owner credential is not a private bounded file");
}
const ownerDatabaseUrl=(await ownerCredentialHandle.readFile("utf8")).trim();
await ownerCredentialHandle.close();
const ownerPool=createDatabasePool(ownerDatabaseUrl);
const digest=(bytes:Uint8Array|string,algorithm:"sha1"|"sha256")=>
  createHash(algorithm).update(bytes).digest("hex");
try{
  // This verifies every retained v1 and current v2 native file byte against
  // the reviewed intent before writing any intake receipt.
  const templateRoot=resolve("ops/mergin-project-v5");
  const verified=await initializeFieldV5(pool,new MerginFieldTemplateTransport(inputs.manifest.merginOrigin),{
    actor:inputs.manifest.operatorTopomareUserId,credential:inputs.operatorCredential,templateRoot});
  if(verified.nativeVersion!==2)throw new Error("native field-v5 template is not version 2");
  const file=(await fieldV5TemplateFiles(templateRoot)).find(item=>item.path==="rockdev.gpkg");
  if(!file)throw new Error("field-v5 GeoPackage missing");
  const client=await ownerPool.connect();
  try{
    await client.query("BEGIN");
    const project=(await client.query<{upstream_project_id:string;provider_namespace:string;project_path:string;last_reconciled_version:string}>(
      `SELECT upstream_project_id,provider_namespace,project_path,last_reconciled_version
       FROM rockdev.mergin_projects WHERE id='rockdev-field-v5' FOR UPDATE`)).rows[0];
    if(!project||project.last_reconciled_version!=="1"&&project.last_reconciled_version!=="2")
      throw new Error("field-v5 intake cursor is not at the reviewed upgrade");
    const audit=(await client.query<{id:string;detail:unknown}>(
      `SELECT id,detail FROM rockdev.audit_events WHERE action='rockdev.mergin.field_template.upgraded'
       AND target_type='rockdev.mergin_project' AND target_id='rockdev-field-v5'
       ORDER BY id DESC LIMIT 1`)).rows[0];
    const expectedDetail={fromVersion:1,toVersion:2,
      priorManifestSha256:"93f0ed1c58d88fdcac938f38429cb1505953820515f648e2ddf4783077d48843",
      manifestSha256:verified.manifestSha256,nativeManifestSha256:verified.nativeManifestSha256,
      nativeAuthorLogin:inputs.operatorCredential.login};
    if(!audit||canonicalJson(audit.detail)!==canonicalJson(expectedDetail))
      throw new Error("field-v5 template upgrade audit event is absent or changed");
    const payload={schemaVersion:1,provenanceKind:"ROCKDEV_FIELD_V5_TEMPLATE_UPGRADE_V2",
      projectId:"rockdev-field-v5",projectVersion:2,
      providerNamespace:project.provider_namespace,upstreamProjectId:project.upstream_project_id,
      projectPath:project.project_path,fieldSchemaVersion:"rockdev-field-v5",
      versionManifestSha256:verified.nativeManifestSha256,merginAuthor:inputs.operatorCredential.login,
      sourceGeoPackagePath:"rockdev.gpkg",sourceGeoPackageSize:file.bytes.length,
      sourceGeoPackageSha1:digest(file.bytes,"sha1"),
      sourceGeoPackageSha256:digest(file.bytes,"sha256"),sourceChangeKind:"UPDATED",
      templateManifestSha256:verified.manifestSha256,templateUpgradeAuditEventId:audit.id,
      changes:[]};
    const changesetSha256=digest(canonicalJson(payload),"sha256");
    const existing=(await client.query<{changeset_sha256:string;payload:unknown;provenance_kind:string}>(
      `SELECT changeset_sha256,payload,provenance_kind FROM rockdev.intake_batches
       WHERE project_id='rockdev-field-v5' AND project_version=2`)).rows[0];
    if(existing){
      if(existing.changeset_sha256!==changesetSha256||
        existing.provenance_kind!==payload.provenanceKind||
        canonicalJson(existing.payload)!==canonicalJson(payload))
        throw new Error("field-v5 upgrade intake receipt differs from native evidence");
    }else{
      if(project.last_reconciled_version!=="1")throw new Error("field-v5 intake cursor moved without an upgrade receipt");
      await client.query(`INSERT INTO rockdev.intake_batches(project_id,project_version,field_schema_version,
        changeset_sha256,version_manifest_sha256,source_geopackage_path,source_geopackage_size,
        source_geopackage_sha1,source_geopackage_sha256,source_change_kind,native_changeset_sha256,
        mergin_author,actor_user_id,payload,outcome,provenance_kind,change_count,applied_count,
        quarantined_count,finalized_at)
        VALUES('rockdev-field-v5',2,'rockdev-field-v5',$1,$2,'rockdev.gpkg',$3,$4,$5,
          'UPDATED',NULL,$6,$7,$8::jsonb,'APPLIED','ROCKDEV_FIELD_V5_TEMPLATE_UPGRADE_V2',0,0,0,
          clock_timestamp())`,[changesetSha256,verified.nativeManifestSha256,file.bytes.length,
          payload.sourceGeoPackageSha1,payload.sourceGeoPackageSha256,
          inputs.operatorCredential.login,inputs.manifest.operatorTopomareUserId,JSON.stringify(payload)]);
    }
    await client.query("COMMIT");
    process.stdout.write(JSON.stringify({projectId:"rockdev-field-v5",nativeVersion:2,
      nativeManifestSha256:verified.nativeManifestSha256,changesetSha256,
      receipt:existing?"verified":"recorded"})+"\n");
  }catch(error){await client.query("ROLLBACK");throw error;}finally{client.release();}
}finally{await Promise.all([pool.end(),ownerPool.end()]);}
