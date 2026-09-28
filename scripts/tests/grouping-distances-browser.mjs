// Isolated UI journey: real React controls and HTTP, no production accounts.
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
const root=resolve('.'),out=await mkdtemp(join(tmpdir(),'rockdev-grouping-ui-'));
const actor='05dfbe71-f768-49fa-b77a-acfa39d8e420';
let policy={schemaVersion:1,revision:1,distances:{sectorMetres:50,areaMetres:500,regionMetres:5000},updatedAt:'2026-09-28T00:00:00Z',updatedBy:null};
const changes={SECTOR:{created:0,retired:1,movedMembers:1},AREA:{created:0,retired:1,movedMembers:1},REGION:{created:0,retired:1,movedMembers:1}};
const requests=[],applyIds=[];let applied;
await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';
  import {GroupingDistances} from './apps/rockdev-web/src/GroupingDistances.tsx';
  const query=new URLSearchParams(location.search);createRoot(document.getElementById('root')).render(
    <GroupingDistances canEdit={query.has('admin')} online={!query.has('offline')} onApplied={()=>{window.applied=true;}}/>);`,
  resolveDir:root,sourcefile:'grouping-ui-fixture.tsx',loader:'tsx'},bundle:true,format:'esm',platform:'browser',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"production"'},outfile:join(out,'ui.js')});
const server=createServer(async(request,response)=>{
  try{
    const path=new URL(request.url,'http://127.0.0.1').pathname;
    if(path==='/ui.js'){response.setHeader('content-type','application/javascript');response.end(await readFile(join(out,'ui.js')));return;}
    if(path.startsWith('/api/v1/rockdev/grouping-policy')){
      response.setHeader('content-type','application/json');
      if(request.method==='GET'){response.end(JSON.stringify(policy));return;}
      assert.equal(request.headers['content-type'],'application/json');assert.equal(request.headers['x-topomare-csrf'],'fixture');
      const buffers=[];for await(const chunk of request)buffers.push(chunk);const body=JSON.parse(Buffer.concat(buffers).toString());
      requests.push({path,body});
      if(path.endsWith('/preview')){response.end(JSON.stringify({schemaVersion:1,...body,stateSha256:'a'.repeat(64),changes}));return;}
      applyIds.push(body.mutationId);
      if(!applied){policy={schemaVersion:1,revision:2,distances:body.distances,updatedAt:'2026-09-28T01:00:00Z',updatedBy:actor};
        applied={schemaVersion:1,mutationId:body.mutationId,policy,changes};request.socket.destroy();return;}
      assert.equal(body.mutationId,applied.mutationId);response.end(JSON.stringify(applied));return;
    }
    response.setHeader('content-type','text/html');response.setHeader('set-cookie','topomare_csrf=fixture; Path=/');
    response.end('<div id="root"></div><script type="module" src="/ui.js"></script>');
  }catch{response.writeHead(500);response.end('Isolated fixture contract failed');}
});
server.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({headless:true,executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage']});
try{
  const page=await browser.newPage();await page.goto(origin);
  await page.getByText('50 m',{exact:true}).waitFor();assert.equal(await page.getByRole('spinbutton').count(),0);
  await page.goto(origin+'/?admin');const preview=page.getByRole('button',{name:'Preview grouping changes',exact:true});
  await page.getByRole('spinbutton',{name:'Sector distance in metres'}).fill('600');
  await page.getByText('Area distance must be at least the Sector distance',{exact:true}).waitFor();assert.equal(await preview.isDisabled(),true);
  for(const [name,value] of [['Sector','100'],['Area','1000'],['Region','10000']])
    await page.getByRole('spinbutton',{name:name+' distance in metres'}).fill(value);
  await preview.click();await page.getByRole('region',{name:'Grouping change preview'}).waitFor();
  assert.deepEqual(requests[0].body,{expectedRevision:1,distances:{sectorMetres:100,areaMetres:1000,regionMetres:10000}});
  const apply=page.getByRole('button',{name:'Apply grouping distances',exact:true});await apply.click();
  const outcome=await Promise.race([page.getByRole('alert').waitFor().then(()=>'error'),
    page.getByText('Grouping distances saved.',{exact:true}).waitFor().then(()=>'saved')]);
  if(outcome==='error')await apply.click();await page.getByText('Grouping distances saved.',{exact:true}).waitFor();
  assert.equal(applyIds.length,2);assert.equal(applyIds[0],applyIds[1]);assert.equal(await page.evaluate(()=>window.applied),true);
  await page.goto(origin+'/?admin&offline');await page.getByText('Last loaded distances. Connect to preview or apply changes.',{exact:true}).waitFor();
  assert.equal(await page.getByRole('spinbutton').count(),0);assert.equal(await page.getByRole('button',{name:'Apply grouping distances'}).count(),0);
  await page.getByText('10,000 m',{exact:true}).waitFor();
  console.log(JSON.stringify({passed:true,checks:['viewer read only','distance validation','reviewed changes','JSON and CSRF contract','lost acknowledgement keeps mutation ID','offline cached read only']}));
}finally{await browser.close();await new Promise(done=>server.close(done));await rm(out,{recursive:true,force:true});}
