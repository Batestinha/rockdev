// Run only in the isolated acceptance network, using generated fixture accounts.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {MerginFieldTemplateTransport,fieldV3TemplateFiles} from '../lib/mergin-field-template.js';
import {createRockdevFieldGeoPackageExtractor} from '../../services/api/src/rockdev/mergin-rockdev-field-extractor.js';
const origin='http://server:5000',credential={login:process.env.MERGIN_ACCEPTANCE_SCOUT_A_LOGIN!,password:process.env.MERGIN_ACCEPTANCE_SCOUT_A_PASSWORD!};
if(process.env.COMPOSE_PROJECT_NAME?.startsWith('rockdev-national-field-test-')!==true||!credential.login||!credential.password)throw new Error('isolated native field fixture required');
const headers={'content-type':'application/json'};
const login=await fetch(origin+'/v1/auth/login',{method:'POST',headers,body:JSON.stringify(credential)});assert.equal(login.status,200);
const token=(await login.json() as {session:{token:string}}).session.token,auth={authorization:`Bearer ${token}`};
const created=await fetch(origin+'/v1/project/topomare',{method:'POST',headers:{...headers,...auth},body:JSON.stringify({name:'rockdev-field-v3',public:false})});assert.equal(created.status,200);
const project=await (await fetch(origin+'/v1/project/topomare/rockdev-field-v3',{headers:auth})).json() as {id:string};
const files=await fieldV3TemplateFiles('/template'),transport=new MerginFieldTemplateTransport(origin),input={upstreamProjectId:project.id,projectPath:'topomare/rockdev-field-v3',credential,files};
const first=await transport.initialize(input),again=await transport.initialize(input);assert.equal(first.nativeVersion,1);assert.equal(again.recovered,true);assert.equal(again.nativeManifestSha256,first.nativeManifestSha256);
const response=await fetch(origin+'/v1/project/raw/topomare/rockdev-field-v3?file=rockdev.gpkg&version=v1',{headers:auth});assert.equal(response.status,200);const bytes=Buffer.from(await response.arrayBuffer());
assert.ok(bytes.length<2*1024**2);const hash=(algorithm:string)=>createHash(algorithm).update(bytes).digest('hex');
const extraction=z.object({fieldSchemaVersion:z.literal('rockdev-field-v3'),changes:z.array(z.unknown()).length(0)}).strict().parse(await createRockdevFieldGeoPackageExtractor()({providerNamespace:'isolated-national-field',upstreamProjectId:project.id,projectPath:'topomare/rockdev-field-v3',projectVersion:1,expectedFieldSchemaVersion:'rockdev-field-v3',merginAuthor:credential.login,
  sourceGeoPackage:{path:'rockdev.gpkg',bytes,size:bytes.length,sha1:hash('sha1'),sha256:hash('sha256'),changeKind:'ADDED'},nativeChangeset:null,nativeChangesetSha256:null}));
assert.equal(extraction.fieldSchemaVersion,'rockdev-field-v3');assert.equal(extraction.changes.length,0);
console.log(JSON.stringify({passed:true,nativeVersion:1,files:files.length,templateReceiptSha256:first.nativeManifestSha256,nativeGeoPackageSha256:hash('sha256'),extractedFieldSchema:extraction.fieldSchemaVersion}));
