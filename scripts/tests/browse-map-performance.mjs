// Isolated PostGIS proof for the production-scale interactive read budget.
// node --import tsx scripts/tests/browse-map-performance.mjs /absolute/database-url-file /absolute/report.json
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {performance} from 'node:perf_hooks';
import {discoveryDatabaseFixture} from '../../services/api/test/discovery-database-fixture.ts';
import {RockdevBrowseV2Service} from '../../services/api/src/rockdev/browse-v2-service.ts';
import {RockdevPlaceService} from '../../services/api/src/rockdev/place-service.ts';

const [databaseFile,reportFile]=process.argv.slice(2);
assert(databaseFile&&reportFile&&isAbsolute(databaseFile)&&isAbsolute(reportFile),
  'Provide an isolated loopback database URL file and absolute report path');
const samples={browseFlat:[],browseTree:[],browseSearch:[],mapViewport:[]};
const measure=async(name,work)=>{
  const start=performance.now(),result=await work();
  samples[name].push(Math.round((performance.now()-start)*100)/100);
  return result;
};
const p95=values=>[...values].sort((a,b)=>a-b)[Math.ceil(values.length*.95)-1];

await discoveryDatabaseFixture(databaseFile,async(owner,pool)=>{
  const actor=randomUUID();
  await owner.query(`SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,
    'isolated-interactive-performance',$2::uuid) WHERE NOT EXISTS
    (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)`,['a'.repeat(64),actor]);
  await owner.query(`INSERT INTO rockdev.boulders
    (id,site_id,name,source_kind,created_by,place_epoch,location,position_source,creation_origin,
      standalone_lifecycle,feature_kind)
    SELECT md5('browse-map-performance:'||n::text)::uuid,NULL,
      'Fixture boulder '||lpad(n::text,6,'0'),'DIRECT',$1,2,
      ST_SetSRID(ST_Point(-9.25+(n%200)*.002,38.3+floor(n/200.0)*.002),4326),
      'MANUAL','DIRECT','DEVELOPMENT_STARTED','BOULDER'
    FROM generate_series(1,20000) n`,[actor]);
  await owner.query('ANALYZE rockdev.boulders');
  await owner.query('SET LOCAL ROLE rockdev_api');
  const access={check:async()=>({allowed:true})};
  const browse=new RockdevBrowseV2Service(pool),places=new RockdevPlaceService(pool,access);
  const browseInput={archive:'ACTIVE',limit:100,characteristicFilters:[]};
  const mapInput={includeArchived:false,west:-9.10,south:38.35,east:-9.0,north:38.45,
    zoom:13,limit:5000,characteristicFilters:[]};
  // Warm each prepared query and its indexes before measuring interactive reads.
  await browse.page({...browseInput,mode:'FLAT'});
  await browse.page({...browseInput,mode:'TREE'});
  await browse.page({...browseInput,mode:'FLAT',q:'Fixture boulder 015000'});
  await places.viewport(actor,mapInput);
  for(let iteration=0;iteration<20;iteration++){
    const flat=await measure('browseFlat',()=>browse.page({...browseInput,mode:'FLAT'}));
    assert.equal(flat.nodes.length,100);
    const tree=await measure('browseTree',()=>browse.page({...browseInput,mode:'TREE'}));
    assert(tree.nodes.length>0);
    const search=await measure('browseSearch',()=>browse.page({...browseInput,mode:'FLAT',q:'Fixture boulder 015000'}));
    assert(search.nodes.some(node=>node.name==='Fixture boulder 015000'));
    const map=await measure('mapViewport',()=>places.viewport(actor,mapInput));
    assert(map.places.length>0);
  }
});
const metrics=Object.fromEntries(Object.entries(samples).map(([name,values])=>[name,{
  samplesMs:values,p95Ms:p95(values),maxMs:Math.max(...values),
}]));
const passed=Object.values(metrics).every(metric=>metric.p95Ms<5000&&metric.maxMs<30000);
await writeFile(reportFile,JSON.stringify({contract:'rockdev.local-interactive-performance.v1',
  syntheticBoulders:20000,iterations:20,targetP95Ms:5000,browserTimeoutMs:30000,passed,metrics},null,2)+'\n',
{mode:0o600,flag:'wx'});
console.log(JSON.stringify({passed,metrics:Object.fromEntries(Object.entries(metrics).map(([key,value])=>[key,
  {p95Ms:value.p95Ms,maxMs:value.maxMs}]))}));
if(!passed)process.exitCode=1;
