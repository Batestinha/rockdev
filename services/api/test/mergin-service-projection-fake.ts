import {createHash,randomUUID} from "node:crypto";
import {readFileSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";

const sha1=(bytes:Uint8Array)=>createHash("sha1").update(bytes).digest("hex");
type Meta={path:string;size:number;checksum:string};
type Version={files:Map<string,Buffer>;changes:{added:Meta[];updated:Meta[];removed:Meta[]};author:string};
type Push={added:Array<{path:string;chunks:string[]}>;updated:Array<{path:string;chunks:string[]}>;removed:Meta[]};

/** An empty field-v5 GeoPackage, optionally with rows inserted by `seed`. */
export function fieldV5GeoPackage(seed?:(database:DatabaseSync)=>void):Buffer{
  const directory=mkdtempSync(join(tmpdir(),"rockdev-field-v5-fixture-"));
  try{
    const path=join(directory,"rockdev.gpkg"),database=new DatabaseSync(path);
    try{
      database.exec(readFileSync(new URL("../../../ops/mergin-project-v5/rockdev-field-v5.sql",import.meta.url),"utf8"));
      seed?.(database);
    }finally{database.close();}
    return readFileSync(path);
  }finally{rmSync(directory,{recursive:true,force:true});}
}

/** An in-memory Mergin CE project with full version history, enough of the v1 API for the
 * service projection publisher: login, latest version, version detail, listings and raw
 * files at any version, and chunked pushes. */
export function fakeMerginProject(options:{projectId:string;namespace:string;name:string;author:string;
  gpkg:Buffer;headVersion?:number}){
  const meta=(path:string,bytes:Buffer):Meta=>({path,size:bytes.length,checksum:sha1(bytes)});
  const history=new Map<number,Version>();
  let head=options.headVersion??2;
  for(let version=1;version<=head;version++)history.set(version,{files:new Map([["rockdev.gpkg",options.gpkg]]),
    author:"topomare-operator",changes:version===1?{added:[meta("rockdev.gpkg",options.gpkg)],updated:[],removed:[]}:
      {added:[],updated:[meta("rockdev.gpkg",options.gpkg)],removed:[]}});
  const transactions=new Map<string,{base:string;changes:Push}>();
  const chunks=new Map<string,Buffer>();
  const state={pushes:0,listings:0,
    // Commit the push, then answer finish with an error: an uncertain commit.
    failNextFinishAfterCommit:false,
    // Detail rewrites for a version (tampering, to prove verification refuses it).
    detail:undefined as undefined|((version:number,detail:Version["changes"])=>Version["changes"])};
  const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{"content-type":"application/json"}});
  const commit=(author:string,changes:Version["changes"],files:Map<string,Buffer>)=>{
    head++;history.set(head,{files,changes,author});return head;
  };
  const project=`${options.namespace}/${options.name}`;
  const fetcher:typeof fetch=async(raw,init)=>{
    const url=new URL(String(raw));
    if(url.pathname==="/v1/auth/login")return json({username:options.author,session:{token:"session"}});
    if(url.pathname===`/v1/project/versions/paginated/${project}`)
      return json({count:head,versions:[{name:`v${head}`,namespace:options.namespace,project_name:options.name}]});
    const detail=new RegExp(`^/v1/project/version/${options.projectId}/v(\\d+)$`).exec(url.pathname);
    if(detail){
      const number=Number(detail[1]),version=history.get(number);
      if(!version)return json({detail:"not found"},404);
      return json({name:`v${number}`,author:version.author,namespace:options.namespace,project_name:options.name,
        created:"2026-11-09T12:00:00Z",changes:state.detail?.(number,version.changes)??version.changes});
    }
    if(url.pathname===`/v1/project/${project}`){
      const number=url.searchParams.has("version")?Number(url.searchParams.get("version")!.slice(1)):head;
      const version=history.get(number);
      if(!version)return json({detail:"not found"},404);
      if(!url.searchParams.has("version"))state.listings++;
      return json({id:options.projectId,namespace:options.namespace,name:options.name,version:`v${number}`,
        files:[...version.files].map(([path,bytes])=>meta(path,bytes))});
    }
    if(url.pathname===`/v1/project/raw/${project}`){
      const version=history.get(Number((url.searchParams.get("version")??`v${head}`).slice(1)));
      const bytes=version?.files.get(url.searchParams.get("file")??"");
      return bytes?new Response(new Uint8Array(bytes),{headers:{"content-type":"application/octet-stream"}}):
        json({detail:"not found"},404);
    }
    if(url.pathname===`/v1/project/push/${project}`){
      const body=JSON.parse(String(init?.body)) as {version:string;changes:Push};
      if(body.version!==`v${head}`)return json({detail:"version mismatch"},409);
      const transaction=randomUUID();transactions.set(transaction,{base:body.version,changes:body.changes});
      state.pushes++;return json({transaction});
    }
    const chunk=/^\/v1\/project\/push\/chunk\/([^/]+)\/([^/]+)$/u.exec(url.pathname);
    if(chunk){if((init?.body as Uint8Array).byteLength>10*1024*1024)return json({detail:"Too big chunk"},400);chunks.set(chunk[2]!,Buffer.from(init?.body as Uint8Array));return json({ok:true});}
    const finish=/^\/v1\/project\/push\/finish\/([^/]+)$/u.exec(url.pathname);
    if(finish){
      const pending=transactions.get(finish[1]!);
      if(!pending||pending.base!==`v${head}`)return json({detail:"stale transaction"},409);
      transactions.delete(finish[1]!);
      const files=new Map(history.get(head)!.files);
      const removed=pending.changes.removed.map(file=>{
        const bytes=files.get(file.path);
        if(!bytes||bytes.length!==file.size||sha1(bytes)!==file.checksum)throw Error("removed file differs");
        files.delete(file.path);return meta(file.path,bytes);
      });
      for(const file of [...pending.changes.added,...pending.changes.updated])files.set(file.path,Buffer.concat(file.chunks.map(key=>chunks.get(key)!)));
      commit(options.author,{added:pending.changes.added.map(file=>meta(file.path,files.get(file.path)!)),
        updated:pending.changes.updated.map(file=>meta(file.path,files.get(file.path)!)),removed},files);
      if(state.failNextFinishAfterCommit){state.failNextFinishAfterCommit=false;return json({detail:"gateway timeout"},504);}
      return json({ok:true});
    }
    throw Error(`Unexpected Mergin request: ${url.pathname}`);
  };
  return {fetcher,state,
    get head(){return head;},
    version:(number:number)=>history.get(number),
    file:(path:string,number=head)=>history.get(number)?.files.get(path),
    // Another writer's version on top of the head (the GeoPackage unchanged).
    commitOther:()=>{const files=new Map(history.get(head)!.files);const gpkg=files.get("rockdev.gpkg")!;
      return commit("topomare-operator",{added:[],updated:[meta("rockdev.gpkg",gpkg)],removed:[]},files);},
    // Replace a file's bytes in a version, manifest and changes included (only a replay can tell).
    replaceFile:(number:number,path:string,bytes:Buffer)=>{const version=history.get(number)!;version.files.set(path,bytes);
      for(const list of [version.changes.added,version.changes.updated])
        list.splice(0,list.length,...list.map(file=>file.path===path?meta(path,bytes):file));},
  };
}
