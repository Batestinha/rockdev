// Exercise the integrated Imports workflow without a server account or real decision.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import tailwindcss from '@tailwindcss/vite';
import {createServer} from 'vite';

const root=fileURLToPath(new URL('../',import.meta.url));
const server=await createServer({
  root, configFile:false, publicDir:false,
  plugins:[tailwindcss()], esbuild:{jsx:'automatic'},
  server:{host:'127.0.0.1',port:0,fs:{allow:[fileURLToPath(new URL('../../../',import.meta.url))]}},
});
let browser;
try {
  await server.listen();
  const origin=new URL(server.resolvedUrls.local[0]).origin;
  browser=await chromium.launch({args:['--no-sandbox']});
  for(const [width,theme] of [[390,'dark'],[1280,'light']]) {
    const page=await browser.newPage({viewport:{width,height:844}});
    const writes=[],errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname==='/api/rockdev/ingestion/v1/sources/fixture/climb-proposals/decisions'){
        const body=request.postDataJSON();
        writes.push(body);
        return route.fulfill({json:{requestId:body.requestId}});
      }
      if(request.method()!=='GET'||url.pathname.startsWith('/api/'))return route.abort();
      return route.continue();
    });
    await page.goto(origin+'/test/import-review.html?theme='+theme);
    const action=page.getByRole('button',{name:'Approve selected',exact:true});
    await action.waitFor();
    assert(await action.isDisabled());
    await page.getByRole('checkbox',{name:/Select proposal.*Fixture climb/}).check();
    await action.click();
    const modal=page.getByRole('alertdialog');
    await modal.waitFor();
    const box=await modal.boundingBox();
    assert(box && box.x>=0 && box.y>=0 && box.x+box.width<=width+1 && box.y+box.height<=845,'Approval dialog fits the viewport');
    await modal.getByRole('button',{name:'Cancel'}).click();
    assert.equal(writes.length,0);
    await action.click();
    await modal.getByRole('button',{name:'Approve',exact:true}).click();
    await page.getByText('Selected proposals approved').waitFor();
    assert.equal(writes.length,1);
    assert.deepEqual(writes[0].proposals,[{proposalId:'10000000-0000-4000-8000-000000000001',reviewSha256:'a'.repeat(64)}]);
    assert(await action.isDisabled());
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),theme);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    assert.deepEqual(errors,[]);
    await page.close();
    console.log('Passed Imports selection, cancellation and approval',width,theme);
  }
} finally {
  await browser?.close();
  await server.close();
}
