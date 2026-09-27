import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {build} from "esbuild";
import {chromium,firefox} from "playwright-core";

const repository=path.resolve(import.meta.dirname,"../../..");
const directory=await mkdtemp(path.join(tmpdir(),"rockdev-offline-photo-browser-"));
await build({absWorkingDir:repository,entryPoints:["apps/rockdev-web/test/offline-photo-browser-fixture.ts"],
  bundle:true,format:"esm",platform:"node",target:"node22",outfile:path.join(directory,"fixture.mjs"),
  alias:{"@topomare/rockdev-contracts":path.join(repository,"packages/contracts/src/index.ts")}});
const fixture=(await import(pathToFileURL(path.join(directory,"fixture.mjs")).href)).photoBrowserFixture();
await build({absWorkingDir:repository,entryPoints:["apps/rockdev-web/test/browser-offline-photo.tsx"],
  bundle:true,format:"esm",platform:"browser",jsx:"automatic",target:"es2022",
  outfile:path.join(directory,"bundle.js"),define:{"process.env.NODE_ENV":"\"production\"",
    "import.meta.env":JSON.stringify({VITE_ROCKDEV_OFFLINE_FIELD_ENABLED:"true"}),
    __OFFLINE_PHOTO_FIXTURE__:JSON.stringify(fixture)},
  alias:{"@topomare/rockdev-contracts":path.join(repository,"packages/contracts/src/index.ts")}});
const server=createServer(async(request,response)=>{
  if(request.url==="/bundle.js"){
    response.writeHead(200,{"content-type":"text/javascript"});response.end(await readFile(path.join(directory,"bundle.js")));return;
  }
  response.writeHead(200,{"content-type":"text/html"});
  response.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><div id="root"></div><script type="module" src="/bundle.js"></script>');
});
server.listen(0,"127.0.0.1");await once(server,"listening");
const base=`http://127.0.0.1:${server.address().port}`,report=[];
try{
  for(const [name,engine,viewport] of [["chromium",chromium,{width:1280,height:800}],
    ["mobile chromium",chromium,{width:390,height:844}],["firefox",firefox,{width:1280,height:800}]]){
    const browser=name==="firefox"?await engine.launch({headless:true}):
      await engine.launch({headless:true,executablePath:process.env.CHROMIUM_BINARY??"/usr/lib64/chromium-browser/chromium-browser",args:["--no-sandbox"]});
    try{
      const page=await browser.newPage({viewport});
      // The fixture represents an enrolled, qualified device. OPFS, encryption,
      // signature verification and journal writes still use the browser itself.
      await page.addInitScript(()=>Object.defineProperty(navigator.storage,"persisted",{value:async()=>true}));
      const errors=[];page.on("pageerror",error=>errors.push(String(error)));
      await page.goto(base);
      try{await page.getByRole("button",{name:"Open saved photo"}).waitFor();}
      catch(error){process.stderr.write(JSON.stringify({browser:name,errors,body:await page.locator("body").innerText()})+"\n");throw error;}
      await page.context().setOffline(true);
      await page.route("**/*",route=>route.abort());
      await page.getByRole("button",{name:"Open saved photo"}).click();
      await page.waitForFunction(()=>[...document.querySelectorAll('img[alt="Saved photo for Saved Boulder"]')]
        .some(image=>image.complete&&image.naturalWidth===1&&image.src.startsWith("blob:")));
      await page.getByRole("button",{name:"Edit saved problem details"}).click();
      await page.getByLabel("Problem name",{exact:true}).fill("Field Problem");
      await page.getByLabel("Font grade",{exact:true}).fill("6B");
      await page.getByLabel("Description",{exact:true}).fill("Observed without a connection");
      await page.getByLabel("Highball",{exact:true}).click();
      await page.getByRole("button",{name:"Save on device",exact:true}).click();
      await page.getByText("Problem details saved on this device",{exact:true}).waitFor();
      await page.getByRole("button",{name:"Archive saved problem"}).click();
      await page.getByLabel("Reason",{exact:true}).fill("Field evidence");
      await page.getByRole("button",{name:"Save on device",exact:true}).click();
      await page.getByText("Archive change saved on this device",{exact:true}).waitFor();
      const recovered=await page.evaluate(async()=>{
        const value=await window.offlinePhotoRestart();
        return {entries:value.entries,photoBytes:value.photo?.length};
      });
      assert.equal(recovered.entries.length,2);assert.ok(recovered.photoBytes>0);
      assert.deepEqual(recovered.entries[0].batch.operations.map(operation=>operation.fieldKey),
        ["PROBLEM_NAME","GRADE_VALUE","DESCRIPTION","CHARACTERISTIC_HIGHBALL"]);
      assert.equal(recovered.entries[1].batch.operations[0].archiveState,"ARCHIVED");
      assert.ok(recovered.entries.every(entry=>entry.batch.accountId===fixture.snapshot.identity.id));
      await page.getByText("Field Problem",{exact:true}).waitFor();
      await page.getByText("Archived",{exact:true}).waitFor();
      assert.deepEqual(errors,[]);
      report.push({browser:name,photo:"decrypted and rendered",fieldJournal:"details and archive durable after unlock",
        network:"disabled before opening or editing",persistence:"qualified device fixture"});
    }finally{await browser.close();}
  }
  process.stdout.write(`${JSON.stringify({passed:true,report})}\n`);
}finally{server.close();await rm(directory,{recursive:true,force:true});}
