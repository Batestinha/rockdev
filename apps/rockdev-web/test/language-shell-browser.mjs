import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {once} from 'node:events';
import {chromium} from 'playwright-core';

// Run after `npm run build -w @topomare/rockdev-web`.
const dist=process.env.ROCKDEV_PRODUCTION_BUILD?path.resolve(process.env.ROCKDEV_PRODUCTION_BUILD):path.resolve(import.meta.dirname,'../dist');
const types={'.js':'text/javascript','.css':'text/css','.html':'text/html','.json':'application/json',
  '.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.webmanifest':'application/manifest+json'};
const server=createServer(async(request,response)=>{
  const pathname=new URL(request.url,'http://127.0.0.1').pathname;
  const file=path.resolve(dist,pathname.slice(1)||'index.html');
  if(!file.startsWith(`${dist}/`)){response.writeHead(403);response.end();return;}
  try{const bytes=await readFile(file);response.writeHead(200,{'content-type':types[path.extname(file)]??'application/octet-stream',
    'cache-control':'no-store'});response.end(bytes);}
  catch{response.writeHead(404);response.end();}
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const base=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',slowMo:Number(process.env.ROCKDEV_BROWSER_SLOW_MO??0),
  executablePath:process.env.CHROMIUM_BINARY??'/usr/lib64/chromium-browser/chromium-browser',
  args:['--no-sandbox','--disable-dev-shm-usage']});
try{
  const context=await browser.newContext({locale:'en-GB'});
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(String(error)));
  // Signed out explicitly: the sign-in screen (with its language selector) stays.
  await page.route('**/platform-api/v1/auth/session',route=>route.fulfill({status:401,json:{error:'session_signed_out'}}));
  await page.goto(base);
  await page.getByText('Iniciar sessão no Topomare').waitFor();
  await page.getByText('Português',{exact:true}).click();
  await page.getByText('English',{exact:true}).last().click();
  await page.getByText('Sign in to Topomare').waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.lang),'en');
  await page.reload();
  await page.getByText('Sign in to Topomare').waitFor();
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('topomare-ui-preferences-v1')).language),'en');
  assert.deepEqual(errors,[]);
  await context.close();
  const signedIn=await browser.newContext({locale:'pt-PT'});
  const workspace=await signedIn.newPage(),workspaceErrors=[];
  workspace.on('pageerror',error=>workspaceErrors.push(String(error)));
  await workspace.route('**/platform-api/v1/auth/session',route=>route.fulfill({json:{authenticated:true,
    user:{id:'10000000-0000-4000-8000-000000000099',displayName:'Fixture user'}}}));
  await workspace.goto(base);
  await workspace.getByText('Descobrir · Desenvolver · Publicar').waitFor();
  await workspace.getByRole('button',{name:'Terminar sessão'}).waitFor();
  // Signed in, language lives in the header's Preferences panel.
  await workspace.getByRole('button',{name:'Preferências',exact:true}).click();
  await workspace.getByText('Português',{exact:true}).last().click();
  await workspace.getByText('English',{exact:true}).last().click();
  await workspace.getByText('Discover · Develop · Publish').waitFor();
  await workspace.getByRole('button',{name:'Sign out'}).waitFor();
  assert.deepEqual(workspaceErrors,[]);
  await signedIn.close();
  // No Rockdev session yet: go straight to the Topomare sign-in (it answers at once
  // when the Topomare session exists). A second 401 within two minutes shows the
  // screen instead of looping.
  const anonymous=await browser.newContext({locale:'pt-PT'});
  const fresh=await anonymous.newPage(),freshErrors=[],logins=[];
  fresh.on('pageerror',error=>freshErrors.push(String(error)));
  await fresh.route('**/platform-api/v1/auth/session',route=>route.fulfill({status:401,json:{error:'authentication_required'}}));
  await fresh.route('**/platform-api/v1/auth/login?*',route=>{logins.push(new URL(route.request().url()));
    return route.fulfill({contentType:'text/html',body:'<!doctype html><title>login</title><p>login stub</p>'});});
  await fresh.goto(`${base}/?view=map#sector`);
  await fresh.getByText('login stub').waitFor();
  assert.equal(logins.length,1);
  assert.equal(logins[0].searchParams.get('returnTo'),'/?view=map#sector');
  await fresh.goto(base);
  await fresh.getByText('Iniciar sessão no Topomare').waitFor();
  assert.equal(logins.length,1);
  assert.deepEqual(freshErrors,[]);
  await anonymous.close();
  console.log(JSON.stringify({passed:true,checks:['built app switches language before sign-in','preference persists after reload',
    'authenticated shell and sign-out switch in place','no session signs in automatically','repeat 401 shows the screen instead of looping']}));
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
