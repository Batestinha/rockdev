// Invoked by the disposable native integration fixture: source ink lands on the problem's own route layer.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
const [image,server,volume,sessions,sessionId,resetId,historyPosition,hooks]=process.argv.slice(2);
assert.match(server??'',/^topomare-drawpile-native-server-[a-zA-Z0-9]+$/u);
assert.match(volume??'',/^topomare-drawpile-native-input-[a-zA-Z0-9]+$/u);
assert.ok(sessions?.startsWith('/tmp/topomare-drawpile-native.')&&sessions.endsWith('/state/sessions'));
assert.match(sessionId??'',/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u);
for(const value of [resetId,historyPosition])assert.match(value??'',/^\d+$/u);

async function inside(){
 const {readFile,mkdir}=await import('node:fs/promises');
 const {spawn}=await import('node:child_process');
 const {createHash,randomUUID}=await import('node:crypto');
 const {default:assert}=await import('node:assert/strict');
 const [sessionId,resetId,historyPosition,hooks]=process.argv.slice(2);
 await mkdir('/tmp/runtime',{mode:0o700});await mkdir('/tmp/home',{mode:0o700});
 process.env.HOME='/tmp/home';process.env.XDG_RUNTIME_DIR='/tmp/runtime';
 const route=JSON.parse(await readFile('/inputs/route-command.json','utf8'));
 const password=await readFile('/inputs/account-password'),root=await readFile('/inputs/operator-password-root'),cert=await readFile('/inputs/server-cert.pem');
 const actor=randomUUID(),contributionId=randomUUID();
 const headerJson=Buffer.from('{"version":"dp:4.25.1"}');
 const header=Buffer.alloc(8);header.write('DPREC\0',0,'ascii');header.writeUInt16BE(headerJson.length,6);
 const dab=(x)=>{const d=Buffer.alloc(26);d.writeUInt16BE(22);d[2]=149;d[3]=1;d.writeUIntBE(1,5,3);d.writeInt32BE(x,8);d.writeInt32BE(1,12);
  d.writeUInt32BE(0xffe53935,16);d[20]=1;d.writeUInt16BE(3,23);d[25]=255;return d;};
 const up=Buffer.from('00038c01000001','hex'),recording=Buffer.concat([header,headerJson,dab(1),dab(2),up]);
 const sha=createHash('sha256').update(recording).digest('hex');
 async function text(){
  const child=spawn('/usr/local/bin/dprectool',['--acl','--format','text','/recordings/'+sessionId+'.dprec'],{stdio:['ignore','pipe','pipe']});
  const chunks=[];child.stdout.on('data',b=>chunks.push(b));child.stderr.on('data',()=>{});
  await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(Error('Native permission filtering failed')));});
  return Buffer.concat(chunks).toString('utf8').split('\n').flatMap(line=>{const m=/^\d+ (\w+) (\{.*\})$/u.exec(line);return m?[{kind:m[1],body:JSON.parse(m[2])}]:[];});
 }
 const before=await text();
 const created=before.filter(c=>c.kind==='layertreecreate'||c.kind==='newlayer');
 const route0=created.filter(c=>(c.body.title??c.body.name)===route.request.layerName).at(-1);
 assert.ok(route0,'Route layer was not found: '+JSON.stringify(created.map(c=>c.body)));
 const layerId=route0.body.id;
 const request=(target)=>({schemaVersion:1,commandTopic:'drawpile.topo_contribution.replay',idempotencyKey:'drawpile-contribution:'+contributionId,
  payloadSha256:'a'.repeat(64),drawingDocumentId:route.request.drawingDocumentId,drawpileSessionUlid:sessionId,
  contributionId,lineId:route.request.lineId,semanticLayerId:route.request.semanticLayerId,stableCode:route.request.stableCode,
  actorUserId:actor,baseResetStartId:Number(resetId),baseHistoryPosition:Number(historyPosition),
  backgroundPixelSha256:route.provisionEvidence.backgroundPixelSha256,recordingSha256:sha,recordingByteSize:recording.length,
  layerName:route.request.stableCode+' contribution '+actor+' '+contributionId.slice(0,8),replayPolicy:'SOURCE_IMPORT_ROUTE_LAYER_V1',targetRouteLayerId:target});
 async function replay(target){
  const envelope={schemaVersion:1,operation:'contribution-replay',server:route.server,request:request(target),
   provisionEvidence:route.provisionEvidence,recording:{byteLength:recording.length,sha256:sha}};
  const child=spawn('/usr/local/bin/topomare-drawpile-native',['contribution-replay'],{stdio:['ignore','pipe','pipe','pipe','pipe','pipe','pipe','pipe']});
  const out=[];child.stdout.on('data',b=>out.push(b));child.stderr.on('data',()=>{});
  const exited=new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',code=>resolve(code));});
  for(const [fd,bytes] of [[3,Buffer.from(JSON.stringify(envelope))],[4,password],[5,root],[6,recording],[7,cert]])child.stdio[fd].end(bytes);
  assert.equal(await exited,0,'Native route ink companion failed');
  return JSON.parse(Buffer.concat(out));
 }
 try{
  const first=await replay(layerId);
  assert.equal(first.status,'succeeded','Route ink was rejected: '+JSON.stringify(first));
  assert.equal(first.drawpileLayerId,layerId);
  const retried=await replay(layerId);
  assert.equal(retried.status,'succeeded','The retry was rejected: '+JSON.stringify(retried));
  const unknown=await replay(8000000);
  assert.equal(unknown.status,'rejected','A missing layer must be refused');
  const after=await text();
  const dabs=after.filter(c=>c.kind==='pixeldabs'&&c.body.layer===layerId);
  assert.equal(dabs.length,4,'Permission filtering discarded or duplicated source ink: '+dabs.length);
  assert.equal(after.filter(c=>c.kind==='fillrect'&&c.body.layer===layerId).length,1,'The retry must clear the interrupted ink once');
  assert.equal(after.filter(c=>(c.kind==='layertreecreate'||c.kind==='newlayer')).length,created.length,'A source import must not add a layer');
  const acl=after.filter(c=>c.kind==='layeracl'&&c.body.id===layerId).at(-1);
  console.log(JSON.stringify({nativeRouteInk:true,layerId,inkOnRouteLayer:dabs.length/2,retryReplacedInk:true,missingLayerRefused:unknown.code,layerAclFlags:acl?.body.flags}));
 }finally{password.fill(0);root.fill(0);}
}
const child=spawn('docker',['run','--rm','-i','--pull','never','--network','container:'+server,'--read-only',
 '--cap-drop','ALL','--security-opt','no-new-privileges:true','--pids-limit','256','--memory','1024m',
 '--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777','--volume',volume+':/inputs:ro',
 '--volume',sessions+':/recordings:ro,z','--entrypoint','node',image,'--input-type=module','-',sessionId,resetId,historyPosition,hooks??'0'],
 {stdio:['pipe','inherit','inherit']});
child.stdin.end('await ('+inside.toString()+')();');
process.exitCode=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',code=>resolve(code??1));});
