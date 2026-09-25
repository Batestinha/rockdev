import {createHash,randomUUID} from "node:crypto";
import {readFile,writeFile,mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {z} from "zod";
import {canonicalJson} from "@topomare/rockdev-contracts";
import type {DatabasePool} from "../../services/api/src/database.js";
import {LoginSchema,ProjectSnapshotSchema,MerginCeOfflinePublisherTransport,merginProjectPublishLock} from "../../services/api/src/rockdev/mergin-offline-publisher.js";
const sha256=(b:Uint8Array|string)=>createHash("sha256").update(b).digest("hex");
const sha1=(b:Uint8Array)=>createHash("sha1").update(b).digest("hex");
export async function fieldV3TemplateFiles(templateRoot:string) {
  const directory=await mkdtemp(join(tmpdir(),"rockdev-field-v3-template-"));
  try {
    const sql=await readFile(join(templateRoot,"rockdev-field-v3.sql"));
    const qgs=await readFile(join(templateRoot,"rockdev-field-v3.qgs"));
    if(sql.length>256*1024||qgs.length>1024*1024)throw new Error("field template exceeds its bound");
    const path=join(directory,"rockdev.gpkg"),db=new DatabaseSync(path);
    try{db.exec(sql.toString("utf8"));
      if(db.prepare("SELECT schema_version FROM topomare_field_schema WHERE singleton=1").get()?.schema_version!=="rockdev-field-v3"||
        db.prepare("SELECT count(*) n FROM development_places").get()?.n!==0)throw new Error("field template is not empty field-v3");
    }finally{db.close();}
    const gpkg=await readFile(path);
    const files=[{path:"rockdev.gpkg",bytes:gpkg},{path:"rockdev-field-v3.qgs",bytes:qgs}];
    const marker=Buffer.from(canonicalJson({schemaVersion:1,contract:"topomare.rockdev.field-template.v1",fieldSchemaVersion:"rockdev-field-v3",
      sqlSha256:sha256(sql),files:files.map(f=>({path:f.path,byteSize:f.bytes.length,sha256:sha256(f.bytes)}))}));
    return [...files,{path:"rockdev-field-v3-template.json",bytes:marker}];
  }finally{await rm(directory,{recursive:true,force:true});}
}
export async function fieldV4TemplateFiles(templateRoot:string) {
  const directory=await mkdtemp(join(tmpdir(),"rockdev-field-v4-template-"));
  try {
    const sql=await readFile(join(templateRoot,"rockdev-field-v4.sql"));
    const qgs=await readFile(join(templateRoot,"rockdev-field-v4.qgs"));
    if(sql.length>256*1024||qgs.length>1024*1024)throw new Error("field template exceeds its bound");
    const path=join(directory,"rockdev.gpkg"),db=new DatabaseSync(path);
    try{db.exec(sql.toString("utf8"));
      if(db.prepare("SELECT schema_version FROM topomare_field_schema WHERE singleton=1").get()?.schema_version!=="rockdev-field-v4"||
        db.prepare("SELECT count(*) n FROM development_places").get()?.n!==0)throw new Error("field template is not empty field-v4");
    }finally{db.close();}
    const gpkg=await readFile(path);
    const files=[{path:"rockdev.gpkg",bytes:gpkg},{path:"rockdev-field-v4.qgs",bytes:qgs}];
    const marker=Buffer.from(canonicalJson({schemaVersion:1,contract:"topomare.rockdev.field-template.v1",fieldSchemaVersion:"rockdev-field-v4",
      sqlSha256:sha256(sql),files:files.map(f=>({path:f.path,byteSize:f.bytes.length,sha256:sha256(f.bytes)}))}));
    return [...files,{path:"rockdev-field-v4-template.json",bytes:marker}];
  }finally{await rm(directory,{recursive:true,force:true});}
}
export async function fieldV5TemplateFiles(templateRoot:string) {
  const directory=await mkdtemp(join(tmpdir(),"rockdev-field-v5-template-"));
  try {
    const sql=await readFile(join(templateRoot,"rockdev-field-v5.sql"));
    const qgs=await readFile(join(templateRoot,"rockdev-field-v5.qgs"));
    if(sql.length>256*1024||qgs.length>1024*1024)throw new Error("field template exceeds its bound");
    const path=join(directory,"rockdev.gpkg"),db=new DatabaseSync(path);
    try{db.exec(sql.toString("utf8"));
      if(db.prepare("SELECT schema_version FROM topomare_field_schema WHERE singleton=1").get()?.schema_version!=="rockdev-field-v5"||
        db.prepare("SELECT count(*) n FROM development_places").get()?.n!==0||
        db.prepare("SELECT count(*) n FROM development_problems").get()?.n!==0)throw new Error("field template is not empty field-v5");
    }finally{db.close();}
    const gpkg=await readFile(path);
    const files=[{path:"rockdev.gpkg",bytes:gpkg},{path:"rockdev-field-v5.qgs",bytes:qgs}];
    const marker=Buffer.from(canonicalJson({schemaVersion:1,contract:"topomare.rockdev.field-template.v1",fieldSchemaVersion:"rockdev-field-v5",
      sqlSha256:sha256(sql),files:files.map(f=>({path:f.path,byteSize:f.bytes.length,sha256:sha256(f.bytes)}))}));
    return [...files,{path:"rockdev-field-v5-template.json",bytes:marker}];
  }finally{await rm(directory,{recursive:true,force:true});}
}
export class MerginFieldTemplateTransport extends MerginCeOfflinePublisherTransport {
  async initialize(input:{upstreamProjectId:string;projectPath:string;credential:{login:string;password:string};files:{path:string;bytes:Buffer}[]}) {
    const [namespace,name,extra]=input.projectPath.split("/");
    if(namespace!=="topomare"||!["rockdev-field-v3","rockdev-field-v4","rockdev-field-v5"].includes(name??"")||extra)throw new Error("only the distinct national field project may be initialized");
    const login=LoginSchema.parse(await this.json("v1/auth/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(input.credential),maximumBytes:16384}));
    if(login.username!==input.credential.login)throw new Error("field template operator identity mismatch");
    const token=login.session.token,path=`v1/project/${namespace}/${name}`;
    const snapshot=async(version?:string)=>{
      const value=ProjectSnapshotSchema.parse(await this.json(path+(version?`?version=${version}`:""),{token,maximumBytes:256*1024}));
      if(value.id!==input.upstreamProjectId||value.namespace!==namespace||value.name!==name||(version&&value.version!==version))throw new Error("field template native project identity mismatch");
      return value;
    };
    const current=await snapshot();
    const verify=async()=>{
      const native=await snapshot("v1");
      if(native.files.length!==input.files.length)throw new Error("initial field project has unexpected files");
      for(const file of input.files) {
        const declared=native.files.find(f=>f.path===file.path);
        if(!declared||declared.size!==file.bytes.length||declared.checksum!==sha1(file.bytes))throw new Error("native field template file changed");
        const content=await this.bytes(`v1/project/raw/${namespace}/${name}?${new URLSearchParams({file:file.path,version:"v1"})}`,{token,maximumBytes:2*1024*1024});
        if(sha256(content)!==sha256(file.bytes))throw new Error("native field template bytes do not match their immutable intent");
      }
      return {nativeVersion:1,nativeManifestSha256:sha256(canonicalJson({id:native.id,namespace:native.namespace,name:native.name,version:native.version,
        files:native.files.map(f=>({path:f.path,size:f.size,checksum:f.checksum})).sort((a,b)=>a.path.localeCompare(b.path))}))};
    };
    if(current.version!=="v0")return {...await verify(),recovered:true};
    if(current.files.length)throw new Error("national field project initialization requires an empty v0");
    const files=input.files.map(f=>({...f,chunkId:randomUUID()}));
    const transaction=z.object({transaction:z.string().uuid()}).passthrough().parse(await this.json(`v1/project/push/${namespace}/${name}`,{
      method:"POST",token,headers:{"content-type":"application/json"},maximumBytes:16384,
      body:JSON.stringify({version:"v0",changes:{added:files.map(f=>({path:f.path,size:f.bytes.length,checksum:sha1(f.bytes),chunks:[f.chunkId]})),updated:[],removed:[]}})}));
    for(const file of files)await this.json(`v1/project/push/chunk/${transaction.transaction}/${file.chunkId}`,{method:"POST",token,
      headers:{"content-type":"application/octet-stream"},body:file.bytes,maximumBytes:16384});
    // A lost finish response is recovered by reading the same v1 on the next invocation.
    await this.json(`v1/project/push/finish/${transaction.transaction}`,{method:"POST",token,maximumBytes:16384});
    return {...await verify(),recovered:false};
  }

  async upgradeFieldV5(input:{upstreamProjectId:string;credential:{login:string;password:string};
    priorFiles:{path:string;sha256:string;byteSize:number}[];files:{path:string;bytes:Buffer}[]}) {
    const namespace="topomare",name="rockdev-field-v5",path=`v1/project/${namespace}/${name}`;
    const login=LoginSchema.parse(await this.json("v1/auth/login",{method:"POST",
      headers:{"content-type":"application/json"},body:JSON.stringify(input.credential),maximumBytes:16384}));
    if(login.username!==input.credential.login)throw new Error("field template service identity mismatch");
    const token=login.session.token;
    const snapshot=async(version?:string)=>{
      const value=ProjectSnapshotSchema.parse(await this.json(path+(version?`?version=${version}`:""),
        {token,maximumBytes:256*1024}));
      if(value.id!==input.upstreamProjectId||value.namespace!==namespace||value.name!==name||
        (version&&value.version!==version))throw new Error("field-v5 native project identity mismatch");
      return value;
    };
    const nativeManifestSha=(native:Awaited<ReturnType<typeof snapshot>>)=>sha256(canonicalJson({
      id:native.id,namespace:native.namespace,name:native.name,version:native.version,
      files:native.files.map(f=>({path:f.path,size:f.size,checksum:f.checksum}))
        .sort((a,b)=>a.path.localeCompare(b.path))}));
    const prior=new Map(input.priorFiles.map(file=>[file.path,
      {size:file.byteSize,sha256:file.sha256}]));
    if(input.priorFiles.length!==3||prior.size!==3||
      ["rockdev.gpkg","rockdev-field-v5.qgs","rockdev-field-v5-template.json"]
        .some(path=>!prior.has(path)))throw new Error("legacy field-v5 template file set is not exact");
    const verify=async(version:"v1"|"v2")=>{
      const native=await snapshot(version);
      if(native.files.length!==3)throw new Error("field-v5 native file set is not exact");
      const bytes=new Map<string,Buffer>();
      for(const file of native.files){
        const expected=version==="v1"?prior.get(file.path):input.files.find(f=>f.path===file.path);
        if(!expected)throw new Error("field-v5 native file is undeclared");
        const content=Buffer.from(await this.bytes(`v1/project/raw/${namespace}/${name}?${new URLSearchParams({
          file:file.path,version})}`,{token,maximumBytes:2*1024*1024}));
        const size=version==="v1"?(expected as {size:number}).size:(expected as {bytes:Buffer}).bytes.length;
        const digest=version==="v1"?(expected as {sha256:string}).sha256:
          sha256((expected as {bytes:Buffer}).bytes);
        if(file.size!==size||file.checksum!==sha1(content)||content.length!==size||
          sha256(content)!==digest)throw new Error("field-v5 native file differs from its retained receipt");
        bytes.set(file.path,content);
      }
      return {native,bytes};
    };
    const current=await snapshot();
    if(current.version!=="v1"&&current.version!=="v2")
      throw new Error("field-v5 template upgrade requires native v1 or recovered v2");
    const old=await verify("v1");
    const directory=await mkdtemp(join(tmpdir(),"rockdev-field-v5-old-"));
    try{
      const file=join(directory,"rockdev.gpkg");
      await writeFile(file,old.bytes.get("rockdev.gpkg")!,{mode:0o600});
      const database=new DatabaseSync(file,{readOnly:true});
      try{
        const problemName=(database.prepare("PRAGMA table_info(development_problems)").all() as
          {name:string;notnull:number}[]).find(column=>column.name==="problem_name");
        if(database.prepare("SELECT count(*) AS n FROM development_places").get()?.n!==0||
          database.prepare("SELECT count(*) AS n FROM development_problems").get()?.n!==0||
          problemName?.notnull!==1)throw new Error("published field-v5 v1 is not the empty legacy schema");
      }finally{database.close();}
    }finally{await rm(directory,{recursive:true,force:true});}
    if(current.version==="v1"){
      if(input.files.length!==3||
        !input.files.some(file=>file.path==="rockdev.gpkg")||
        !input.files.some(file=>file.path==="rockdev-field-v5-template.json"))
        throw new Error("replacement field-v5 template file set is incomplete");
      const uploads=input.files.filter(file=>file.path!=="rockdev-field-v5.qgs")
        .map(file=>({...file,chunkId:randomUUID()}));
      const descriptors=uploads.map(file=>({path:file.path,size:file.bytes.length,
        checksum:sha1(file.bytes),chunks:[file.chunkId]}));
      const transaction=z.object({transaction:z.string().uuid()}).passthrough().parse(
        await this.json(`v1/project/push/${namespace}/${name}`,{method:"POST",token,
          headers:{"content-type":"application/json"},maximumBytes:16384,
          body:JSON.stringify({version:"v1",changes:{added:[],updated:descriptors,removed:[]}})}));
      for(const file of uploads)await this.json(`v1/project/push/chunk/${transaction.transaction}/${file.chunkId}`,
        {method:"POST",token,headers:{"content-type":"application/octet-stream"},
          body:file.bytes,maximumBytes:16384});
      await this.json(`v1/project/push/finish/${transaction.transaction}`,{method:"POST",token,
        maximumBytes:16384});
    }
    const upgraded=await verify("v2");
    return {nativeVersion:2,nativeManifestSha256:nativeManifestSha(upgraded.native),
      recovered:current.version==="v2"};
  }
}
export async function initializeFieldV3(pool:DatabasePool,transport:MerginFieldTemplateTransport,options:{actor:string;credential:{login:string;password:string};templateRoot:string}) {
  const projectId="rockdev-field-v3",files=await fieldV3TemplateFiles(options.templateRoot),manifest=files.map(f=>({path:f.path,byteSize:f.bytes.length,sha256:sha256(f.bytes)}));
  const manifestSha=sha256(canonicalJson(manifest));
  const c=await pool.connect();let locked=false;
  try{
    await c.query("SELECT pg_advisory_lock(hashtextextended($1,0))",[merginProjectPublishLock(projectId)]);locked=true;
    const project=(await c.query<{upstream_project_id:string;project_path:string;field_schema_version:string;enabled:boolean}>(
      "SELECT upstream_project_id,project_path,field_schema_version,enabled FROM rockdev.mergin_projects WHERE id=$1",[projectId])).rows[0];
    if(!project?.enabled||project.field_schema_version!=="rockdev-field-v3"||project.project_path!=="topomare/rockdev-field-v3")throw new Error("national field project is not provisioned and active");
    await c.query(`INSERT INTO rockdev.field_template_publication_intents(project_id,upstream_project_id,field_schema_version,manifest,manifest_sha256,requested_by)
      VALUES($1,$2,'rockdev-field-v3',$3,$4,$5) ON CONFLICT DO NOTHING`,[projectId,project.upstream_project_id,JSON.stringify(manifest),manifestSha,options.actor]);
    const intent=(await c.query<{manifest_sha256:string;upstream_project_id:string}>(
      "SELECT manifest_sha256,upstream_project_id FROM rockdev.field_template_publication_intents WHERE project_id=$1",[projectId])).rows[0]!;
    if(intent.manifest_sha256!==manifestSha||intent.upstream_project_id!==project.upstream_project_id)throw new Error("field template differs from its retained publication intent");
    const result=await transport.initialize({upstreamProjectId:project.upstream_project_id,projectPath:project.project_path,credential:options.credential,files});
    await c.query(`INSERT INTO rockdev.field_template_publications(project_id,native_version,manifest_sha256,native_manifest_sha256,published_by)
      VALUES($1,1,$2,$3,$4) ON CONFLICT DO NOTHING`,[projectId,manifestSha,result.nativeManifestSha256,options.actor]);
    const retained=(await c.query<{native_manifest_sha256:string}>("SELECT native_manifest_sha256 FROM rockdev.field_template_publications WHERE project_id=$1",[projectId])).rows[0]!;
    if(retained.native_manifest_sha256!==result.nativeManifestSha256)throw new Error("field template native receipt changed");
    return {projectId,manifestSha256:manifestSha,...result};
  }finally{if(locked)await c.query("SELECT pg_advisory_unlock(hashtextextended($1,0))",[merginProjectPublishLock(projectId)]);c.release();}
}

export async function initializeFieldV4(pool:DatabasePool,transport:MerginFieldTemplateTransport,options:{actor:string;credential:{login:string;password:string};templateRoot:string}) {
  const projectId="rockdev-field-v4",files=await fieldV4TemplateFiles(options.templateRoot),manifest=files.map(f=>({path:f.path,byteSize:f.bytes.length,sha256:sha256(f.bytes)}));
  const manifestSha=sha256(canonicalJson(manifest));
  const c=await pool.connect();let locked=false;
  try{
    await c.query("SELECT pg_advisory_lock(hashtextextended($1,0))",[merginProjectPublishLock(projectId)]);locked=true;
    const project=(await c.query<{upstream_project_id:string;project_path:string;field_schema_version:string;enabled:boolean}>(
      "SELECT upstream_project_id,project_path,field_schema_version,enabled FROM rockdev.mergin_projects WHERE id=$1",[projectId])).rows[0];
    if(!project?.enabled||project.field_schema_version!=="rockdev-field-v4"||project.project_path!=="topomare/rockdev-field-v4")throw new Error("national field project is not provisioned and active");
    await c.query(`INSERT INTO rockdev.field_template_publication_intents(project_id,upstream_project_id,field_schema_version,manifest,manifest_sha256,requested_by)
      VALUES($1,$2,'rockdev-field-v4',$3,$4,$5) ON CONFLICT DO NOTHING`,[projectId,project.upstream_project_id,JSON.stringify(manifest),manifestSha,options.actor]);
    const intent=(await c.query<{manifest_sha256:string;upstream_project_id:string}>(
      "SELECT manifest_sha256,upstream_project_id FROM rockdev.field_template_publication_intents WHERE project_id=$1",[projectId])).rows[0]!;
    if(intent.manifest_sha256!==manifestSha||intent.upstream_project_id!==project.upstream_project_id)throw new Error("field template differs from its retained publication intent");
    const result=await transport.initialize({upstreamProjectId:project.upstream_project_id,projectPath:project.project_path,credential:options.credential,files});
    await c.query(`INSERT INTO rockdev.field_template_publications(project_id,native_version,manifest_sha256,native_manifest_sha256,published_by)
      VALUES($1,1,$2,$3,$4) ON CONFLICT DO NOTHING`,[projectId,manifestSha,result.nativeManifestSha256,options.actor]);
    const retained=(await c.query<{native_manifest_sha256:string}>("SELECT native_manifest_sha256 FROM rockdev.field_template_publications WHERE project_id=$1",[projectId])).rows[0]!;
    if(retained.native_manifest_sha256!==result.nativeManifestSha256)throw new Error("field template native receipt changed");
    return {projectId,manifestSha256:manifestSha,...result};
  }finally{if(locked)await c.query("SELECT pg_advisory_unlock(hashtextextended($1,0))",[merginProjectPublishLock(projectId)]);c.release();}
}

export async function initializeFieldV5(pool:DatabasePool,transport:MerginFieldTemplateTransport,options:{actor:string;credential:{login:string;password:string};templateRoot:string}) {
  const projectId="rockdev-field-v5",files=await fieldV5TemplateFiles(options.templateRoot),manifest=files.map(f=>({path:f.path,byteSize:f.bytes.length,sha256:sha256(f.bytes)}));
  const manifestSha=sha256(canonicalJson(manifest));
  const c=await pool.connect();let locked=false;
  try{
    await c.query("SELECT pg_advisory_lock(hashtextextended($1,0))",[merginProjectPublishLock(projectId)]);locked=true;
    const project=(await c.query<{upstream_project_id:string;project_path:string;field_schema_version:string;enabled:boolean}>(
      "SELECT upstream_project_id,project_path,field_schema_version,enabled FROM rockdev.mergin_projects WHERE id=$1",[projectId])).rows[0];
    if(!project?.enabled||project.field_schema_version!=="rockdev-field-v5"||project.project_path!=="topomare/rockdev-field-v5")throw new Error("national field-v5 project is not provisioned and active");
    await c.query(`INSERT INTO rockdev.field_template_publication_intents(project_id,upstream_project_id,field_schema_version,manifest,manifest_sha256,requested_by)
      VALUES($1,$2,'rockdev-field-v5',$3,$4,$5) ON CONFLICT DO NOTHING`,[projectId,project.upstream_project_id,JSON.stringify(manifest),manifestSha,options.actor]);
    const intent=(await c.query<{manifest_sha256:string;upstream_project_id:string;manifest:unknown}>(
      "SELECT manifest_sha256,upstream_project_id,manifest FROM rockdev.field_template_publication_intents WHERE project_id=$1",[projectId])).rows[0]!;
    if(intent.upstream_project_id!==project.upstream_project_id)
      throw new Error("field-v5 template project differs from its retained publication intent");
    if(intent.manifest_sha256!==manifestSha){
      const legacyManifestSha="93f0ed1c58d88fdcac938f38429cb1505953820515f648e2ddf4783077d48843";
      const legacyNativeManifestSha="1fcf56088d7bc2a049928e84e426ad75b069121d7f00242908ec30d0eda68905";
      const publication=(await c.query<{native_version:number;manifest_sha256:string;
        native_manifest_sha256:string}>(`SELECT native_version,manifest_sha256,native_manifest_sha256
        FROM rockdev.field_template_publications WHERE project_id=$1`,[projectId])).rows[0];
      if(intent.manifest_sha256!==legacyManifestSha||publication?.native_version!==1||
        publication.manifest_sha256!==legacyManifestSha||
        publication.native_manifest_sha256!==legacyNativeManifestSha)
        throw new Error("field-v5 template differs from the only reviewed legacy publication");
      const priorFiles=z.array(z.object({path:z.string(),sha256:z.string().regex(/^[a-f0-9]{64}$/),
        byteSize:z.number().int().positive()}).strict()).length(3).parse(intent.manifest);
      const result=await transport.upgradeFieldV5({upstreamProjectId:project.upstream_project_id,
        credential:options.credential,priorFiles,files});
      const detail={fromVersion:1,toVersion:2,priorManifestSha256:legacyManifestSha,
        manifestSha256:manifestSha,nativeManifestSha256:result.nativeManifestSha256,
        nativeAuthorLogin:options.credential.login};
      const existing=(await c.query<{detail:unknown}>(`SELECT detail FROM rockdev.audit_events
        WHERE action='rockdev.mergin.field_template.upgraded' AND target_type='rockdev.mergin_project'
          AND target_id=$1 ORDER BY id DESC LIMIT 1`,[projectId])).rows[0];
      if(existing){
        if(canonicalJson(existing.detail)!==canonicalJson(detail))
          throw new Error("field-v5 template upgrade audit receipt changed");
      }else await c.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.mergin.field_template.upgraded','rockdev.mergin_project',$2,$3::jsonb)`,
        [options.actor,projectId,JSON.stringify(detail)]);
      return {projectId,manifestSha256:manifestSha,...result};
    }
    const result=await transport.initialize({upstreamProjectId:project.upstream_project_id,projectPath:project.project_path,credential:options.credential,files});
    await c.query(`INSERT INTO rockdev.field_template_publications(project_id,native_version,manifest_sha256,native_manifest_sha256,published_by)
      VALUES($1,1,$2,$3,$4) ON CONFLICT DO NOTHING`,[projectId,manifestSha,result.nativeManifestSha256,options.actor]);
    const retained=(await c.query<{native_manifest_sha256:string}>("SELECT native_manifest_sha256 FROM rockdev.field_template_publications WHERE project_id=$1",[projectId])).rows[0]!;
    if(retained.native_manifest_sha256!==result.nativeManifestSha256)throw new Error("field template native receipt changed");
    return {projectId,manifestSha256:manifestSha,...result};
  }finally{if(locked)await c.query("SELECT pg_advisory_unlock(hashtextextended($1,0))",[merginProjectPublishLock(projectId)]);c.release();}
}
