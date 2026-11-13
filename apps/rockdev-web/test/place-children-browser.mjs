import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import {ClimbingExplorerIndex} from '@topomare/rockexplorer/climbing/explorer';
import {ClimbingEditorPlacesIndex} from '@topomare/rockexplorer/climbing/editor-places';
const base=(id,kind,parentId,name)=>ClimbingRecordSchema.parse({id,kind,parentId,revision:1,name,
 description:'',visibility:'PUBLIC',stage:'DEVELOPMENT_ADVANCED',generated:false,
 spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
 sources:[],characteristics:[],media:[],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
const records=[base('sector','SECTOR',null,'Sector'),base('cliff','CLIFF','sector','Unlocated cliff'),
 base('boulder','BOULDER','sector','Unlocated boulder'),base('other-sector','SECTOR',null,'Other sector'),base('other-cliff','CLIFF','other-sector','Other cliff')];
const places=new ClimbingEditorPlacesIndex(new ClimbingExplorerIndex(records.map(record=>({record,updatedAt:'2026-11-13T00:00:00Z'})),new Map(),'fixture')).workspace().places;
const root=fileURLToPath(new URL('./fixtures/place-children/',import.meta.url));
const server=await createServer({root,configFile:false,esbuild:{jsx:'automatic'},server:{host:'127.0.0.1',port:0,fs:{allow:[fileURLToPath(new URL('../../../..',import.meta.url))]}}});
let browser;
try{
 await server.listen();browser=await chromium.launch({headless:true,args:['--no-sandbox']});
 const page=await browser.newPage(),errors=[],requests=[];let fail=true;page.setDefaultTimeout(15000);
 page.on('pageerror',error=>{errors.push(error.message);console.error('Fixture page error:',error.message);});
 page.on('console',message=>{if(message.type()==='error')console.error('Fixture console:',message.text());});
 await page.route('**/api/v5/rockdev/places?**',route=>{
  const query=new URL(route.request().url()).searchParams;requests.push(query);
  assert.equal(query.get('maximumDepth'),'1');assert.equal(query.get('includeArchived'),'false');
  for(const key of ['west','east','north','south','zoom'])assert.equal(query.has(key),false);
  if(fail){fail=false;return route.fulfill({status:503,json:{error:'fixture unavailable'}});}
  return route.fulfill({json:{schemaVersion:1,contract:'rockexplorer.editor-places.v1',places,nodes:[],parentPlaceId:query.get('rootPlaceId'),truncated:false,nextCursor:null,revision:'fixture'}});
 });
 await page.goto(server.resolvedUrls.local[0]);
 await page.getByRole('button',{name:'Retry',exact:true}).waitFor();await page.getByRole('button',{name:'Retry',exact:true}).click();
 await page.getByRole('button',{name:'Unlocated cliff',exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Unlocated boulder',exact:true}).count(),1);
 await page.getByRole('button',{name:'Unlocated cliff',exact:true}).click();assert.equal(await page.locator('body').getAttribute('data-selected'),'cliff');
 await page.getByRole('button',{name:'Other sector',exact:true}).click();await page.getByRole('button',{name:'Other cliff',exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Unlocated cliff',exact:true}).count(),0);
 const count=requests.length;await page.getByRole('button',{name:'Go offline',exact:true}).click();
 await page.getByRole('button',{name:'Offline unlocated cliff',exact:true}).waitFor();assert.equal(requests.length,count);
 assert.equal(await page.getByRole('button',{name:'Other cliff',exact:true}).count(),0);assert.deepEqual(errors,[]);
 console.log('Place children browser passed: unlocated cliff and boulder, retry, selection change, offline hierarchy.');
}finally{await browser?.close();await server.close();}
