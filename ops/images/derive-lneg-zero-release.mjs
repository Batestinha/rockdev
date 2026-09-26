#!/usr/bin/env node
// Derive an image-only Rockdev API cutover from the exact active signed release.
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {open,realpath,readFile} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';

const active='/etc/topomare/enabled-release-set.json';
const digest=/^[a-f0-9]{64}$/u;
const releasePattern=/^rockdev-lneg-zero-api-[a-f0-9]{8}-20260926$/u;
const imageRoot='ghcr.io/batestinha/rockdev-api';
const canonical=value=>Array.isArray(value)?`[${value.map(canonical).join(',')}]`:
  value&&typeof value==='object'?`{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`:
    JSON.stringify(value);
const hash=value=>createHash('sha256').update(value).digest('hex');
const values={};
const args=process.argv.slice(2);
if(args.length!==10)throw Error('Expected --active-sha256 SHA --old-digest SHA --new-digest SHA --release-id ID --output ABSOLUTE_PATH');
for(let i=0;i<args.length;i+=2){
  const key=args[i],value=args[i+1];
  if(!['--active-sha256','--old-digest','--new-digest','--release-id','--output'].includes(key)||!value||values[key])
    throw Error('Invalid release option');
  values[key]=value;
}
if(process.geteuid?.()!==0||!digest.test(values['--active-sha256'])||
  !digest.test(values['--old-digest'])||!digest.test(values['--new-digest'])||
  !releasePattern.test(values['--release-id'])||
  !values['--output'].startsWith('/srv/topomare-private/rockdev-live-e2e/')||
  resolve(values['--output'])!==values['--output'])throw Error('Invalid root-only release derivation');
const activePath=await realpath(active);
if(!activePath.startsWith('/etc/topomare/release-sets/'))throw Error('Active release target is outside the signed store');
const raw=await readFile(activePath,'utf8');
if(hash(raw)!==values['--active-sha256'])throw Error('Active release changed since review');
const current=JSON.parse(raw);
if(raw!==`${canonical(current)}\n`||current.signing?.method!=='ssh-verify-blob')
  throw Error('Active release is not the expected canonical local-signed inventory');
const candidate=structuredClone(current);
const rockdev=candidate.services.filter(service=>service.name==='rockdev');
if(rockdev.length!==1)throw Error('Active Rockdev service is missing or ambiguous');
const images=rockdev[0].images.filter(image=>image.name==='ROCKDEV_API_IMAGE');
if(images.length!==1||images[0].platform!=='linux/amd64'||
  images[0].digest!==`sha256:${values['--old-digest']}`||
  images[0].reference!==`${imageRoot}@sha256:${values['--old-digest']}`)
  throw Error('Active Rockdev API image differs from the reviewed base');
images[0].digest=`sha256:${values['--new-digest']}`;
images[0].reference=`${imageRoot}@sha256:${values['--new-digest']}`;
candidate.releaseSetId=values['--release-id'];
candidate.createdAt=new Date().toISOString();
const parent=await realpath(dirname(values['--output']));
if(!parent.startsWith('/srv/topomare-private/rockdev-live-e2e/')||
  parent!==dirname(values['--output']))throw Error('Release directory is indirect');
const handle=await open(values['--output'],constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
try{await handle.writeFile(`${canonical(candidate)}\n`);await handle.sync();}finally{await handle.close();}
console.log(JSON.stringify({from:current.releaseSetId,to:candidate.releaseSetId,
  apiImage:images[0].reference,releaseSha256:hash(`${canonical(candidate)}\n`)}));
