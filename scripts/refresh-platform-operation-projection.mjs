import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';

const [cataloguePath,outputPath='services/api/src/platform-integration-operations.v1.json']=process.argv.slice(2);
if(!cataloguePath)throw Error('Provide the authoritative Platform integration catalogue path');
const bytes=await readFile(resolve(cataloguePath)),catalogue=JSON.parse(bytes.toString('utf8'));
if(catalogue.schemaVersion!=='topomare.integration-catalogue.v1'||!Array.isArray(catalogue.operations))
  throw Error('Platform integration catalogue v1 is required');
const operations=catalogue.operations.filter(operation=>operation.applicationKey==='rockdev'&&operation.provider==='platform'&&
  operation.kind==='request-authorization').map(operation=>{
    const {id,method,routeTemplate,parameterPatterns}=operation;
    if(typeof id!=='string'||!['DELETE','GET','HEAD','PATCH','POST','PUT'].includes(method)||typeof routeTemplate!=='string'||
      !parameterPatterns||typeof parameterPatterns!=='object'||Array.isArray(parameterPatterns))
      throw Error(`Invalid Rockdev Platform operation ${String(id)}`);
    return {id,method,routeTemplate,parameterPatterns};
  });
if(!operations.length)throw Error('Platform catalogue contains no Rockdev request authorizations');
const projection={schemaVersion:1,catalogueSha256:createHash('sha256').update(bytes).digest('hex'),operations};
await writeFile(resolve(outputPath),`${JSON.stringify(projection,null,2)}\n`);
