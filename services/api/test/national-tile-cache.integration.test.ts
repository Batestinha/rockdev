import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, symlink, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import pg from "pg";
import { describe, it, expect } from "vitest";
import { NationalTileCache } from "@topomare/rockdev-map-delivery";

const file=process.env.ROCKDEV_NATIONAL_TEST_DATABASE_FILE;
describe.skipIf(!file)("bounded national imagery cache",()=>{
  it("evicts LRU tiles, honors pins, resumes counted partial files, and never follows a symlink",async()=>{
    const url=new URL((await readFile(file!,"utf8")).trim());
    if(url.hostname!=="127.0.0.1"||url.port!==(process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_PORT??"55487")||url.pathname!=="/rockdev")throw new Error("requires the owned isolated national fixture");
    const pool=new pg.Pool({connectionString:url.toString(),options:"-c role=rockdev_api",max:2});
    const root=await mkdtemp(join(tmpdir(),"national-cache-")),keys=Array.from({length:4},()=>randomBytes(32).toString("hex"));
    const cache=new NationalTileCache(pool,root,10,0),bytes=Buffer.from("123456");
    try {
      await cache.put(keys[0]!,bytes);expect(await cache.get(keys[0]!)).toEqual(bytes);
      await cache.put(keys[1]!,bytes);expect(await cache.get(keys[0]!)).toBeUndefined();
      await pool.query("UPDATE rockdev.national_tile_cache SET pinned_until=clock_timestamp()+interval '1 hour' WHERE cache_key=$1",[keys[1]]);
      await cache.put(keys[2]!,bytes);expect(await cache.get(keys[1]!)).toEqual(bytes);expect(await cache.get(keys[2]!)).toBeUndefined();
      await pool.query("UPDATE rockdev.national_tile_cache SET pinned_until=NULL WHERE cache_key=$1",[keys[1]]);
      // An interrupted reservation has durable accounting even without a final tile.
      await rm(join(root,keys[1]!));await writeFile(join(root,`.${keys[1]}.partial`),bytes);
      await cache.put(keys[2]!,bytes);
      expect(await readdir(root)).toEqual([keys[2]]);
      // Replacing the same key clears an interrupted stage before re-reserving.
      await writeFile(join(root,`.${keys[2]}.partial`),Buffer.from("12"));
      await cache.put(keys[2]!,bytes);
      const retained=await readdir(root);expect(retained).toEqual([keys[2]]);
      expect((await Promise.all(retained.map(async name=>(await stat(join(root,name))).size))).reduce((a,b)=>a+b,0)).toBeLessThanOrEqual(10);
      const total=(await pool.query("SELECT sum(byte_size)::int n FROM rockdev.national_tile_cache WHERE cache_key=ANY($1::text[])",[keys])).rows[0].n;
      expect(total).toBe(6);
      await pool.query("UPDATE rockdev.national_tile_cache SET last_used_at=clock_timestamp()-interval '8 days' WHERE cache_key=$1",[keys[2]]);
      await new NationalTileCache(pool,root,100,0).put(keys[0]!,bytes);
      expect(await cache.get(keys[2]!)).toBeUndefined();expect(await cache.get(keys[0]!)).toEqual(bytes);
      await symlink(join(root,keys[0]!),join(root,keys[3]!));
      await expect(cache.get(keys[3]!)).rejects.toThrow();
    } finally {
      await pool.query("DELETE FROM rockdev.national_tile_cache WHERE cache_key=ANY($1::text[])",[keys]);
      await pool.end();await rm(root,{recursive:true,force:true});
    }
  });
});
