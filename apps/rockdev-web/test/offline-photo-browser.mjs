import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {build} from "esbuild";
import {chromium,firefox} from "playwright-core";

const repository=path.resolve(import.meta.dirname,"../../..");
const directory=await mkdtemp(path.join(tmpdir(),"rockdev-offline-photo-browser-"));
await build({absWorkingDir:repository,entryPoints:["apps/rockdev-web/test/browser-offline-photo.tsx"],
  bundle:true,format:"esm",platform:"browser",jsx:"automatic",target:"es2022",
  outfile:path.join(directory,"bundle.js"),define:{"process.env.NODE_ENV":"\"production\"","import.meta.env":"{}"},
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
      const errors=[];page.on("pageerror",error=>errors.push(String(error)));
      await page.goto(base);await page.getByRole("button",{name:"Open saved photo"}).waitFor();
      await page.context().setOffline(true);
      await page.route("**/*",route=>route.abort());
      await page.getByRole("button",{name:"Open saved photo"}).click();
      await page.waitForFunction(()=>[...document.querySelectorAll('img[alt="Saved photo for Saved Boulder"]')]
        .some(image=>image.complete&&image.naturalWidth===1&&image.src.startsWith("blob:")));
      assert.deepEqual(errors,[]);
      report.push({browser:name,photo:"decrypted and rendered",network:"disabled before opening"});
    }finally{await browser.close();}
  }
  process.stdout.write(`${JSON.stringify({passed:true,report})}\n`);
}finally{server.close();await rm(directory,{recursive:true,force:true});}
