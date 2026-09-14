/** Development-proof transport only. API, leases, receipts and credentials stay
 * local; exact native input/output files cross SSH to an isolated CPU container. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { nativeEnvironment } from "../../services/terrain-detector-worker/src/native-environment.js";

const execute=promisify(execFile);
const quote=(value:string)=>`'${value.replaceAll("'","'\\''")}'`;
const host="strongsidecar",python="/opt/geospatial/bin/python";
const allowed=new Set(["prepare-national-detector-cell.py","prepare-discovery-imagery.py","discover-terrain.py","discovery-ml.py","prepare-discovery-scenes.py"]);
const wrapper=String.raw`
import hashlib,json,os,pathlib,resource,subprocess,sys,time
root,native,output,*command=sys.argv[1:]
records=[]
for p in sorted(pathlib.Path(native).rglob('*.py')):
    records.append({'path':str(p.relative_to(native)),'sha256':hashlib.sha256(p.read_bytes()).hexdigest()})
inputs=[]
for value in command:
    p=pathlib.Path(value)
    if p.is_file() and p.suffix=='.json':
        inputs.append({'path':str(p),'sha256':hashlib.sha256(p.read_bytes()).hexdigest()})
start=time.monotonic()
result=subprocess.run(command,check=False)
peak=pathlib.Path('/sys/fs/cgroup/memory.peak')
limit=pathlib.Path('/sys/fs/cgroup/memory.max')
receipt={'command':command,'inputDigests':inputs,'nativeCode':records,'exitCode':result.returncode,
 'wallSeconds':time.monotonic()-start,'childPeakRssMiB':resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss/1024,
 'containerPeakMiB':int(peak.read_text())/1024**2 if peak.exists() else None,
 'containerLimitMiB':int(limit.read_text())/1024**2 if limit.exists() else None}
pathlib.Path(output).write_text(json.dumps(receipt,indent=2))
sys.exit(result.returncode)
`;

export async function remoteNativeProof(options:{root:string;nativeDirectory:string;evidenceRoot:string;imageDigest:string}) {
  assert(/^sha256:[a-f0-9]{64}$/u.test(options.imageDigest));
  assert(/^rockdev-[a-z0-9-]+$/u.test(basename(options.root)));
  const remote=`/srv/topomare-data/apps/rockdev-development/proofs/${basename(options.root)}-${options.imageDigest.slice(7,19)}`;
  const ssh=async(args:string[],signal?:AbortSignal)=>execute("ssh",["-o","BatchMode=yes",host,args.map(quote).join(" ")],
    {maxBuffer:8*1024**2,timeout:20*60_000,...(signal?{signal}:{})});
  const inspected=await ssh(["sudo","-n","docker","image","inspect",options.imageDigest,"--format","{{.Id}}"]);
  assert.equal(inspected.stdout.trim(),options.imageDigest);
  await ssh(["sudo","-n","mkdir","-p",`${remote}/data/discovery`,`${remote}/native`]);
  await execute("rsync",["-rlt","--checksum","--protect-args","--rsync-path=sudo -n rsync",
    "--include=*/","--include=*.py","--exclude=*",`${options.nativeDirectory}/`,`${host}:${remote}/native/`]);
  await mkdir(join(options.root,"remote-execution"),{recursive:true,mode:0o700});
  await writeFile(join(options.evidenceRoot,"remote-executor.json"),JSON.stringify({host,imageDigest:options.imageDigest,remote,
    execution:"DEVELOPMENT_CONTAINER_WITH_READ_ONLY_CURRENT_NATIVE_SOURCE",python,modelsRoot:"/opt/rockdev-models",uid:62004,
    resourceBounds:{localOrchestratorMiB:512,remoteNativeMiB:1280,combinedMiB:1792,localCpuQuota:.1,remoteCpuQuota:.9,combinedCpuQuota:1,cpuThreads:1},
    note:"The source mount and its per-call hashes are retained separately; this is not final release provenance."},null,2),{mode:0o600});
  let sequence=0;
  return async(script:string,args:string[],signal:AbortSignal)=>{
    assert(allowed.has(script));
    const id=++sequence,name=`rockdev-issued-proof-${randomUUID()}`,receipt=join(options.root,"remote-execution",`${id}.json`);
    await execute("rsync",["-rlt","--checksum","--protect-args","--rsync-path=sudo -n rsync",
      `${options.root}/discovery/`,`${host}:${remote}/data/discovery/`],{signal});
    await ssh(["sudo","-n","mkdir","-p",`${remote}/data/remote-execution`],signal);
    await ssh(["sudo","-n","chown","-R","62004:62004",`${remote}/data`],signal);
    const env=Object.entries(nativeEnvironment()).filter(([key])=>!["PATH","LANG","LC_ALL","PROJ_DATA","GDAL_DATA","GDAL_DRIVER_PATH"].includes(key))
      .flatMap(([key,value])=>["--env",`${key}=${value}`]);
    const nativeArgs=[...args];
    const models=nativeArgs.indexOf("--models-root");if(models>=0)nativeArgs[models+1]="/opt/rockdev-models";
    let failed:unknown;
    try {
      await ssh(["sudo","-n","docker","run","--name",name,"--rm","--read-only","--network","none",
        "--user","62004:62004","--cpus",".9","--memory","1280m","--memory-swap","1280m","--pids-limit","256",
        "--cap-drop","ALL","--security-opt","no-new-privileges:true","--tmpfs","/tmp:rw,nosuid,nodev,size=64m",
        "--mount",`type=bind,src=${remote}/data,dst=${options.root}`,
        "--mount",`type=bind,src=${remote}/native,dst=${options.nativeDirectory},readonly`,...env,
        "--entrypoint",python,options.imageDigest,"-c",wrapper,options.root,options.nativeDirectory,receipt,
        python,join(options.nativeDirectory,script),...nativeArgs],signal);
    }catch(error){failed=error;}
    finally {await ssh(["sudo","-n","docker","rm","-f",name]).catch(()=>undefined);}
    if(signal.aborted)throw signal.reason??new Error("native proof aborted");
    await execute("rsync",["-rlt","--checksum","--protect-args","--rsync-path=sudo -n rsync",
      `${host}:${remote}/data/discovery/`,`${options.root}/discovery/`]);
    await execute("rsync",["-rlt","--checksum","--protect-args","--rsync-path=sudo -n rsync",
      `${host}:${remote}/data/remote-execution/`,`${options.root}/remote-execution/`]);
    const measured=JSON.parse(await readFile(receipt,"utf8"));
    await writeFile(join(options.evidenceRoot,`remote-native-${id}.json`),JSON.stringify(measured,null,2),{mode:0o600});
    assert.equal(measured.containerLimitMiB,1280);assert(measured.containerPeakMiB<=1280);
    if(failed)throw failed;assert.equal(measured.exitCode,0);
  };
}
