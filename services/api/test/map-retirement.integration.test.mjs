import {readFile,mkdtemp,mkdir,writeFile,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {RockdevGeospatialDeploymentV4Schema,canonicalJson} from '@topomare/rockdev-contracts';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {retireLocalMapRasters,applyMapRetirement} from '../../../scripts/retire-local-map-rasters.mjs';
const database=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE,sha=b=>createHash('sha256').update(b).digest('hex');
describe.skipIf(!database)('national map archive retirement',()=>{
  it('publishes an archive-free imagery catalogue, removes only retired files and old tile cache, and preserves national maps and receipts',async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-map-retirement-'));
    try {await discoveryDatabaseFixture(database,async(c,pool)=>{
      let before=JSON.parse(await readFile(new URL('../../../ops/production/test-fixtures/discovery-geospatial.json',import.meta.url),'utf8'));
      const bindings=[...before.catalog.sources,...before.catalog.coverage.flatMap(s=>s.hosted),...before.catalog.trailRoutingGraph.shards];
      for(const a of before.artifacts){const bytes=Buffer.from(`fixture ${a.sourceId}`);a.sha256=sha(bytes);a.byteSize=bytes.length;
        for(const b of bindings)if(b.archiveUrl===`${before.publicMapOrigin}/maps/${a.fileName}`){b.archiveSha256=a.sha256;b.archiveByteSize=a.byteSize;}
        await writeFile(join(root,a.fileName),bytes);
      }
      before.derivationReceipts=[];
      for(const d of before.nationalDerivations){for(const o of d.outputs)o.sha256=before.artifacts.find(a=>a.artifactId===o.artifactId).sha256;d.receipt={fixture:true};d.receiptSha256=sha(canonicalJson(d.receipt));}
      before=RockdevGeospatialDeploymentV4Schema.parse(before);const after=retireLocalMapRasters(before).manifest;
      await writeFile(join(root,'catalog.json'),JSON.stringify(before.catalog));await writeFile(join(root,'historical-manifest.json'),JSON.stringify(before));
      await writeFile(join(root,'catalog.json.retirement-pending'),JSON.stringify(after.catalog));
      await writeFile(join(root,'arrabida-terrain-render-obsolete.pmtiles'),'obsolete archive');
      const key='e'.repeat(64);await mkdir(join(root,'national-cache'));await writeFile(join(root,'national-cache',key),'old tile');
      await c.query('INSERT INTO rockdev.national_tile_cache(cache_key,byte_size) VALUES($1,8)',[key]);
      const result=await applyMapRetirement(before,after,root,pool);expect(result.cache.files).toBe(1);
      const current=JSON.parse(await readFile(join(root,'catalog.json'),'utf8'));
      expect(current.sources.some(s=>s.sourceId.startsWith('arrabida-'))).toBe(false);
      expect(current.coverage.filter(c=>c.product==='ORTHOPHOTO').every(c=>c.hosted.length===0)).toBe(true);
      expect(JSON.parse(await readFile(join(root,'historical-manifest.json'),'utf8'))).toEqual(before);
      for(const a of after.artifacts)expect(sha(await readFile(join(root,a.fileName)))).toBe(a.sha256);
      for(const a of result.removed)await expect(readFile(join(root,a.fileName))).rejects.toMatchObject({code:'ENOENT'});
      const events=(await c.query("SELECT action,count(*)::int n FROM rockdev.discovery_storage_retention_events WHERE scope IN ('RETIRED_MAP_ARCHIVE','RETIRED_MAP_CACHE') GROUP BY action")).rows;
      expect(events.find(r=>r.action==='AUTHORIZED').n).toBeGreaterThanOrEqual(result.removed.length+1);
      expect((await applyMapRetirement(before,after,root,pool)).removed).toEqual([]);
      await writeFile(join(root,'protected'),'keep');await symlink(join(root,'protected'),join(root,'arrabida-unsafe.pmtiles'));
      await expect(applyMapRetirement(before,after,root,pool)).rejects.toThrow('regular file');expect(await readFile(join(root,'protected'),'utf8')).toBe('keep');
    });}finally{await rm(root,{recursive:true,force:true});}
  });
});
