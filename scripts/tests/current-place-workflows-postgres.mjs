import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { lstat, readFile, readdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { build } from "esbuild";

// Explicit development-only harness: owned, unexposed containers; fake accounts;
// no production services, volumes, credentials or mutable image pulls.
const root = fileURLToPath(new URL("../..",import.meta.url));
const host = process.env.ROCKDEV_TEST_SSH_HOST;
const image = process.env.ROCKDEV_TEST_POSTGRES_IMAGE;
const apiImage = process.env.ROCKDEV_TEST_API_IMAGE;
const output = process.env.ROCKDEV_TEST_REPORT;
const subnet = process.env.ROCKDEV_TEST_SUBNET;
const focus = process.env.ROCKDEV_TEST_FOCUS ?? "full";
assert.ok(["full","detector-review","detector-models","place-admin","catalog-v2"].includes(focus),"Unknown workflow focus");
assert.match(host??"",/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,254}$/u);
for (const digest of [image,apiImage]) assert.match(digest??"",/^(?:[^\s]+@)?sha256:[a-f0-9]{64}$/u);
assert.ok(output && path.isAbsolute(output),"An absolute, new report path is required");
try { await lstat(output); throw new Error("The report path already exists"); }
catch(error) { if(error.code!=="ENOENT") throw error; }
if (subnet) assert.match(subnet,/^10\.251\.(?:\d{1,3})\.(?:\d{1,3})\/28$/u,"Use a separately checked, unused private test /28");
const nonce = randomUUID();
const name = `rockdev-place-test-${nonce.slice(0,12)}`;
const label = `com.topomare.test.owner=${nonce}`;
const network = `${name}-network`;
const api = `${name}-api`;
const password = randomUUID();
const report = {name,image,apiImage,focus,startedAt:new Date().toISOString(),checks:[],passed:false};
const created = new Map();
let networkCreated = false;
const quote = (value)=>`'${value.replaceAll("'",`'"'"'`)}'`;
async function docker(args,input="",tolerate=false,maxOutputBytes=8*1024*1024,timeoutMs=55_000) {
  const child = spawn("ssh",["-o","BatchMode=yes","-o","ConnectTimeout=10",host,
    ["sudo","-n","docker",...args].map(quote).join(" ")],{windowsHide:true,shell:false,stdio:["pipe","pipe","pipe"]});
  const chunks = {stdout:[],stderr:[]}; let size=0,stopped;
  for(const stream of ["stdout","stderr"]) child[stream].on("data",(data)=>{
    size+=data.length; if(size>maxOutputBytes) { stopped=`output exceeded ${maxOutputBytes} bytes`; child.kill(); } else chunks[stream].push(data);
  });
  const timer=setTimeout(()=>{stopped=`timed out after ${timeoutMs/1000} seconds`;child.kill();},timeoutMs);
  child.stdin.on("error",()=>undefined); child.stdin.end(input);
  try {
    const [status]=await once(child,"close");
    const result=Object.fromEntries(Object.entries(chunks).map(([key,values])=>[key,Buffer.concat(values).toString("utf8")]));
    if(!tolerate && status!==0) throw new Error(`Isolated Docker ${args[0]} failed: ${stopped??result.stderr}`);
    return {...result,status,stopped};
  } finally {clearTimeout(timer);}
}
function archive(files) {
  const chunks=[];
  for(const [name,bytes] of files) {
    assert.match(name,/^[a-z][a-z0-9.-]{0,98}$/u);
    const data=Buffer.from(bytes), header=Buffer.alloc(512);
    header.write(name); header.write("0000644\0",100); header.write("0000000\0",108); header.write("0000000\0",116);
    header.write(`${data.length.toString(8).padStart(11,"0")}\0`,124); header.write("00000000000\0",136);
    header.fill(32,148,156); header.write("0",156); header.write("ustar\0",257); header.write("00",263);
    const sum=header.reduce((total,byte)=>total+byte,0);
    header.write(`${sum.toString(8).padStart(6,"0")}\0 `,148);
    chunks.push(header,data,Buffer.alloc((512-data.length%512)%512));
  }
  return Buffer.concat([...chunks,Buffer.alloc(1024)]);
}
async function sql(database,text) {
  return (await docker(["exec","-i",name,"psql","-X","-q","-A","-t","-v","ON_ERROR_STOP=1",
    "-U","rockdev_owner","-d",database,"-f","-"],text)).stdout.trim();
}
async function evidence(database) {
  return sql(database,`CREATE TEMP TABLE test_evidence(name text PRIMARY KEY,sha256 text);
    DO $evidence$ DECLARE target record; BEGIN
      FOR target IN SELECT tablename FROM pg_tables WHERE schemaname='rockdev' ORDER BY tablename LOOP
        EXECUTE format('INSERT INTO test_evidence SELECT %L, encode(public.digest(coalesce(jsonb_agg(to_jsonb(item) ORDER BY to_jsonb(item)::text), ''[]'')::text,''sha256''),''hex'') FROM rockdev.%I item',target.tablename,target.tablename);
      END LOOP;
    END $evidence$;
    SELECT jsonb_object_agg(name,sha256 ORDER BY name)::text FROM test_evidence;`);
}
const migrations=await Promise.all((await readdir(path.join(root,"db/migrations"))).filter((name)=>name.endsWith(".sql")).sort().map(async(name)=>{
  const text=(await readFile(path.join(root,"db/migrations",name),"utf8")).replace(/\r\n/gu,"\n");
  return {name,text,sha256:createHash("sha256").update(text).digest("hex")};
}));
assert.equal(migrations.at(-1).name,"057_catalog_v2_submission.sql");
const bundle=await build({entryPoints:[path.join(root,"scripts/tests/current-place-workflows-database.mjs")],
  bundle:true,format:"esm",platform:"node",target:"node22",write:false,
  // Resolve CJS and native image dependencies from the pinned Linux image.
  plugins:[{name:"pinned-runtime",setup(build) {
    build.onResolve({filter:/^(fastify|sharp)$/},args=>({path:args.path,namespace:"pinned-runtime"}));
    build.onLoad({filter:/.*/,namespace:"pinned-runtime"},args=>({contents:`import { createRequire } from "node:module"; export default createRequire("/app/package.json")(${JSON.stringify(args.path)});`,loader:"js"}));
  }}]});
const inputs=archive([["run.mjs",bundle.outputFiles[0].contents],["migrations.json",JSON.stringify(migrations)],
  ["field-v2.sql",await readFile(path.join(root,"ops/mergin-project-v2/rockdev-field-v2.sql"))],
  ["mergin-config.json",await readFile(path.join(root,"services/api/test/fixtures/mergin-ce-2025-7-3/config.json"))]]);
report.sourceArchiveSha256=createHash("sha256").update(inputs).digest("hex");
try {
  for(const digest of [image,apiImage]) await docker(["image","inspect",digest]);
  await docker(["network","create","--internal","--label",label,...(subnet?["--subnet",subnet]:[]),network]);
  networkCreated=true;
  const pgCreated=await docker(["run","--detach","--pull=never","--name",name,"--label",label,"--network",network,
    "--cpus=1","--memory=512m","--memory-swap=512m","--pids-limit=128","--security-opt","no-new-privileges=true",
    "--mount","type=tmpfs,destination=/var/lib/postgresql/data,tmpfs-size=402653184","--shm-size=64m",
    "-e","POSTGRES_USER=rockdev_owner","-e","POSTGRES_DB=rockdev","-e",`POSTGRES_PASSWORD=${password}`,
    image,"postgres","-c","shared_buffers=48MB","-c","max_connections=16"]);
  created.set(name,pgCreated.stdout.trim());
  for(let attempt=0;attempt<40;attempt++) {
    const ready=await docker(["exec",name,"pg_isready","-h","127.0.0.1","-U","rockdev_owner","-d","rockdev"],"",true);
    if(ready.status===0) break;
    if(attempt===39) throw new Error("Isolated PostGIS did not become ready");
    await new Promise((resolve)=>setTimeout(resolve,500));
  }
  await docker(["exec","-i",name,"psql","-X","-q","-v","ON_ERROR_STOP=1","-U","rockdev_owner","-d","rockdev","-f","-"],
    `COMMENT ON DATABASE rockdev IS '${nonce}';`);
  const apiCreated=await docker(["run","--detach","--pull=never","--name",api,"--label",label,"--network",network,
    "--cpus=0.5","--memory=384m","--memory-swap=384m","--pids-limit=64","--read-only","--cap-drop=ALL",
    "--security-opt","no-new-privileges=true","--user","65534:65534","--tmpfs","/tmp:rw,noexec,nosuid,size=64m,mode=1777",
    "-e",`ROCKDEV_TEST_FOCUS=${focus}`,"-e",`ROCKDEV_TEST_NONCE=${nonce}`,"-e",`ROCKDEV_TEST_DATABASE_HOST=${name}`,"-e",`ROCKDEV_TEST_DATABASE_PASSWORD=${password}`,
    "--entrypoint","node",apiImage,"-e","setTimeout(()=>{},300000)"]);
  created.set(api,apiCreated.stdout.trim());
  for(const [container,id] of created) {
    const info=JSON.parse((await docker(["inspect",container])).stdout)[0];
    assert.equal(info.Id,id); assert.equal(info.Config.Labels["com.topomare.test.owner"],nonce);
    assert.deepEqual(Object.keys(info.NetworkSettings.Networks),[network]);
    assert.ok(Object.values(info.NetworkSettings.Ports).every((value)=>value===null));
  }
  await docker(["exec",api,"mkdir","/tmp/workflows"]);
  await docker(["exec","-i",api,"tar","-x","-C","/tmp/workflows"],inputs);
  const result=await docker(["exec",api,"node","/tmp/workflows/run.mjs"],"",true,8*1024*1024,240_000);
  const line=result.stdout.split("\n").find((line)=>line.startsWith("ROCKDEV_TEST_RESULT="));
  if(!line) throw new Error(`Isolated database worker returned no result: ${result.stopped ?? result.stderr}`);
  Object.assign(report,JSON.parse(line.slice("ROCKDEV_TEST_RESULT=".length)));
  if(result.status!==0 || !report.passed) throw new Error(report.error??"Isolated database checks failed");
  if (focus === "full") {
  const before=await evidence("rockdev");
  // Paired native receipts repeat real terrain channels and increase this
  // fixture's full SQL backup. Keep the ordinary command output bound small.
  const dump=await docker(["exec",name,"pg_dump","--no-owner","--dbname=rockdev","--username=rockdev_owner"],"",false,32*1024*1024);
  report.backupByteSize=Buffer.byteLength(dump.stdout);
  report.backupSha256=createHash("sha256").update(dump.stdout).digest("hex");
  await docker(["exec",name,"createdb","--username=rockdev_owner","rockdev_restore"]);
  await sql("rockdev_restore",dump.stdout);
  assert.equal(await evidence("rockdev_restore"),before);
  report.backupEvidenceSha256=createHash("sha256").update(before).digest("hex");
  report.backupTableCount=Object.keys(JSON.parse(before)).length;
  report.checks.push("full SQL backup and restore preserves every Rockdev table including historic nullable review evidence and new command ledgers");
  }
} catch(error) {
  report.passed=false; report.error=error.stack; process.exitCode=1; process.stderr.write(`${error.stack}\n`);
} finally {
  const absent=[];
  for(const [container,id] of [...created].reverse()) {
    const info=JSON.parse((await docker(["inspect",container])).stdout)[0];
    assert.equal(info.Id,id); assert.equal(info.Config.Labels["com.topomare.test.owner"],nonce);
    await docker(["rm","-f",container]);
    absent.push((await docker(["inspect",container],"",true)).status!==0);
  }
  report.containersAbsent=absent.length>0 && absent.every(Boolean);
  if(networkCreated) {
    const info=JSON.parse((await docker(["network","inspect",network])).stdout)[0];
    assert.equal(info.Labels["com.topomare.test.owner"],nonce); assert.deepEqual(info.Containers,{});
    await docker(["network","rm",network]);
    report.networkAbsent=(await docker(["network","inspect",network],"",true)).status!==0;
  }
  report.finishedAt=new Date().toISOString();
  await writeFile(output,`${JSON.stringify(report,null,2)}\n`,{flag:"wx"});
  process.stdout.write(`Report: ${output}; passed=${report.passed}; checks=${report.checks.length}; owned cleanup=${report.containersAbsent && report.networkAbsent}\n`);
}
