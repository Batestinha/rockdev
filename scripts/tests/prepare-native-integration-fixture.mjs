// Development fixture only. Preserve the production overlay and immutable source identity.
import assert from 'node:assert/strict';
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createHash} from 'node:crypto';
const [source,output,expectedSha]=process.argv.slice(2);
for(const path of [source,output])assert.equal(path,resolve(path));
assert.match(expectedSha??'',/^[a-f0-9]{64}$/u);
process.umask(0o077);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const input=await open(source,constants.O_RDONLY|constants.O_NOFOLLOW);
let original;
try{const s=await input.stat();assert.ok(s.isFile()&&s.size<=262144);original=await input.readFile('utf8');}
finally{await input.close();}
assert.equal(hash(original),expectedSha,'Fixture changed; review its boundaries before adapting it');
let prepared=original;
for(const [from,to,min,max] of [
  [':Z"',':z"',1,10],[':ro,Z"',':ro,z"',1,10],
  ['drawpile://127.0.0.1:27750','drawpile://drawpile-srv:27750',5,12],
  ["'/CN=127.0.0.1'","'/CN=drawpile-srv'",2,2],
  ["'subjectAltName=IP:127.0.0.1'","'subjectAltName=DNS:drawpile-srv,IP:127.0.0.1'",2,2],
  ['--name "${server_container}" \\\n','--name "${server_container}" \\\n\t\t--add-host drawpile-srv:127.0.0.1 \\\n',1,1],
]){
  const count=prepared.split(from).length-1;assert.ok(count>=min&&count<=max,'Unexpected fixture boundary: '+from);
  prepared=prepared.replaceAll(from,to);
}
const file=await open(output,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
try{await file.writeFile(prepared);await file.sync();}finally{await file.close();}
console.log(JSON.stringify({inputSha256:hash(original),preparedSha256:hash(prepared),
  sharedSelinuxState:true,canonicalServiceHostname:true,certificateValidation:true,productionSourceChanged:false}));
