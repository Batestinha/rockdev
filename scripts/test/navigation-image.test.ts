import {createHash} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe,it,expect} from 'vitest';
import {prepareNavigationImage} from '../prepare-navigation-image.js';
import {navigationDatasetFixture} from '../tests/navigation-dataset-fixture.js';
const sha=(value:Buffer)=>createHash('sha256').update(value).digest('hex');
async function fixture(run:(value:{root:string;bundle:string;output:string;native:Buffer;receipt:unknown;entries:ReturnType<typeof navigationDatasetFixture>['entries']})=>Promise<void>){
  const root=await mkdtemp(join(tmpdir(),'rockdev-native-image-test-'));
  try{
    const {dataset,bytes,entries}=navigationDatasetFixture();
    dataset.graphBuilderImageDigest='sha256:18cb42988e03c70dc4bc4ca095a259ec4db5e5df928be65956fc1c64c280b47a';
    const native=Buffer.from(JSON.stringify({additional_data:{elevation:'/build/dem'},logging:{color:true},
      mjolnir:{tile_dir:'/build/tiles',admin:'/build/admin.sqlite',timezone:'/build/timezones.sqlite'},loki:{actions:['route','locate']},
      thor:{},service_limits:{auto:{max_locations:20},bicycle:{max_locations:20},pedestrian:{max_locations:20}},
      httpd:{service:{listen:'tcp://*:8002'}}}));
    const receipt={schemaVersion:1,contract:'topomare.rockdev.navigation-build.v1',dataset,osmSha256:'a'.repeat(64),
      nativeConfigSha256:sha(native),implementationSha256:'c'.repeat(64),selection:'COMPLETE_GRAPH_ALL_HIERARCHY_LEVELS'};
    const bundle=join(root,'graph.nav'),output=join(root,'context');await writeFile(bundle,bytes);
    await run({root,bundle,output,native,receipt,entries});
  }finally{await rm(root,{recursive:true});}
}
describe('native graph release context',()=>{
  it('verifies every offline asset and reproduces the constrained native graph',async()=>fixture(async f=>{
    const receipt=await prepareNavigationImage(f.receipt,f.native,f.bundle,f.output);
    for(const entry of f.entries.filter(e=>e.path.endsWith('.gph')))
      expect(await readFile(join(f.output,'tiles',entry.path))).toEqual(entry.bytes);
    const bytes=await readFile(join(f.output,'config.json')),config=JSON.parse(bytes.toString());
    expect(receipt.runtimeConfigSha256).toBe(sha(bytes));
    expect(config.mjolnir).toMatchObject({tile_dir:'/graph/tiles',max_cache_size:134217728,concurrency:1});
    expect(config.mjolnir.admin).toBeUndefined();expect(config.mjolnir.timezone).toBeUndefined();
    expect(config.additional_data).toEqual({});expect(config.loki.actions).toEqual(['route','status']);
    expect(config.service_limits.pedestrian.max_locations).toBe(2);
  }));
  it('rejects modified configuration or graph bytes and removes only its partial context',async()=>fixture(async f=>{
    await expect(prepareNavigationImage(f.receipt,Buffer.from('{}'),f.bundle,f.output)).rejects.toThrow(/configuration/);
    const bytes=await readFile(f.bundle);bytes[bytes.length-1]!^=1;await writeFile(f.bundle,bytes);
    await expect(prepareNavigationImage(f.receipt,f.native,f.bundle,f.output)).rejects.toThrow(/digest/);
    await expect(access(f.output)).rejects.toThrow();
  }));
  it('preserves an existing context on refusal',async()=>fixture(async f=>{
    await writeFile(f.output,'owned by another build');
    await expect(prepareNavigationImage(f.receipt,f.native,f.bundle,f.output)).rejects.toThrow();
    expect(await readFile(f.output,'utf8')).toBe('owned by another build');
  }));
});
