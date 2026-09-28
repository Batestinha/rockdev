// Invoked by the disposable native integration fixture after its export is released.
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
 const dab=Buffer.alloc(26);dab.writeUInt16BE(22);dab[2]=149;dab[3]=1;dab.writeUIntBE(1,5,3);
 dab.writeUInt32BE(0xffe53935,16);dab[20]=1;dab.writeUInt16BE(3,23);dab[25]=255;
 const up=Buffer.from('00038c01000001','hex'),recording=Buffer.concat([header,headerJson,dab,up]);
 const sha=createHash('sha256').update(recording).digest('hex');
 const request={schemaVersion:1,commandTopic:'drawpile.topo_contribution.replay',idempotencyKey:'drawpile-contribution:'+contributionId,
  payloadSha256:'a'.repeat(64),drawingDocumentId:route.request.drawingDocumentId,drawpileSessionUlid:sessionId,
  contributionId,lineId:route.request.lineId,semanticLayerId:route.request.semanticLayerId,stableCode:route.request.stableCode,
  actorUserId:actor,baseResetStartId:Number(resetId),baseHistoryPosition:Number(historyPosition),
  backgroundPixelSha256:route.provisionEvidence.backgroundPixelSha256,recordingSha256:sha,recordingByteSize:recording.length,
  layerName:route.request.stableCode+' contribution '+actor+' '+contributionId.slice(0,8),replayPolicy:'ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1'};
 const envelope={schemaVersion:1,operation:'contribution-replay',server:route.server,request,
  provisionEvidence:route.provisionEvidence,recording:{byteLength:recording.length,sha256:sha}};
 async function replay(cut=false){
  const child=spawn('/usr/local/bin/topomare-drawpile-native',['contribution-replay'],{
   env:{...process.env,...(cut?{TOPOMARE_NATIVE_TEST_CUTPOINT:'contribution-after-write-acl'}:{})},
   stdio:['ignore','pipe','pipe','pipe','pipe','pipe','pipe','pipe']});
  const out=[],errors=[];child.stdout.on('data',b=>out.push(b));child.stderr.on('data',b=>errors.push(b));
  const exited=new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',code=>resolve(code));});
  for(const [fd,bytes] of [[3,Buffer.from(JSON.stringify(envelope))],[4,password],[5,root],[6,recording],[7,cert]])child.stdio[fd].end(bytes);
  const code=await exited;for(const b of errors)b.fill(0);
  if(cut){assert.equal(code,92);return;}
  assert.equal(code,0,'Native contribution companion failed');const result=JSON.parse(Buffer.concat(out));
  assert.equal(result.status,'succeeded','Native contribution replay rejected');assert.equal(result.replayedMessageCount,2);return result;
 }
 try{
  if(hooks==='1')await replay(true);
  const first=await replay(),second=await replay();assert.equal(second.drawpileLayerId,first.drawpileLayerId);
  async function text(){
   const child=spawn('/usr/local/bin/dprectool',['--acl','--format','text','/recordings/'+sessionId+'.dprec'],{stdio:['ignore','pipe','pipe']});
   const chunks=[];child.stdout.on('data',b=>chunks.push(b));child.stderr.on('data',()=>{});
   await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(Error('Native permission filtering failed')));});
   return Buffer.concat(chunks).toString('utf8').split('\n');
  }
  const lines=await text(),commands=lines.flatMap(line=>{const m=/^\d+ (\w+) (\{.*\})$/u.exec(line);return m?[{kind:m[1],body:JSON.parse(m[2])}]:[];});
  const painted=commands.filter(c=>c.kind==='pixeldabs'&&c.body.layer===first.drawpileLayerId);
  assert.equal(painted.length,1,'Native permissions discarded or duplicated the contribution stroke');
  assert.equal(commands.filter(c=>c.kind==='retitlelayer'&&c.body.id===first.drawpileLayerId&&c.body.title===request.layerName).length,1);
  const acl=commands.filter(c=>c.kind==='layeracl'&&c.body.id===first.drawpileLayerId).at(-1);assert.equal(acl?.body.flags,224);
  console.log(JSON.stringify({nativeReplay:true,replayedIdentityStable:true,permissionFilteredStrokes:painted.length,completedLayerLocked:true,recoveredCut:hooks==='1'}));
 }finally{password.fill(0);root.fill(0);}
}
const child=spawn('docker',['run','--rm','-i','--pull','never','--network','container:'+server,'--read-only',
 '--cap-drop','ALL','--security-opt','no-new-privileges:true','--pids-limit','256','--memory','1024m',
 '--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777','--volume',volume+':/inputs:ro',
 '--volume',sessions+':/recordings:ro,z','--entrypoint','node',image,'--input-type=module','-',sessionId,resetId,historyPosition,hooks??'0'],
 {stdio:['pipe','inherit','inherit']});
child.stdin.end('await ('+inside.toString()+')();');
process.exitCode=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('exit',code=>resolve(code??1));});
