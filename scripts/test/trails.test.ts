import { describe, expect, it } from "vitest";
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {
  buildTrailArtifacts,
  clipLineToArea,
  deriveTrailAccessClass,
  normalizePhysicalTrail,
} from "../build-trail-artifacts.js";

const area = {
  type: "Polygon" as const,
  coordinates: [[
    [-9, 38.4] as [number, number], [-8.9, 38.4] as [number, number],
    [-8.9, 38.6] as [number, number], [-9, 38.6] as [number, number],
    [-9, 38.4] as [number, number],
  ]],
};

describe("physical Arrábida trail extraction", () => {
  it('renders trail lines without creating a routing graph',async()=>{
    const root=await mkdtemp(join(tmpdir(),'trail-render-'));
    try{
      const source=join(root,'source.geojsonseq'),land=join(root,'land.json'),trails=join(root,'trails.geojsonseq');
      await writeFile(source,JSON.stringify({type:'Feature',properties:{'@id':'way/12',highway:'path'},
        geometry:{type:'LineString',coordinates:[[-8.98,38.5],[-8.92,38.5]]}})+'\n');
      await writeFile(land,JSON.stringify(area));
      await buildTrailArtifacts({geoJsonSequencePath:source,landAreaPath:land,outputTrailsPath:trails,
        outputJunctionsPath:join(root,'junctions.geojsonseq'),sourceSnapshot:'2026-09-30T00:00:00Z'});
      expect(await readFile(trails,'utf8')).toContain('"trailClass":"PATH"');
      expect((await readdir(root)).some(name=>name.endsWith('.pbf'))).toBe(false);
    }finally{await rm(root,{recursive:true,force:true});}
  });
  it("keeps path geometry and rejects paved roads and route-like non-trails", () => {
    expect(normalizePhysicalTrail({ "@id": "way/12", highway: "path" })).toMatchObject({
      osmWayId: "12", trailClass: "PATH", accessClass: "UNKNOWN",
    });
    expect(normalizePhysicalTrail({ "@id": 15, highway: "track" })).toMatchObject({
      osmWayId: "15", trailClass: "TRACK", accessClass: "UNKNOWN",
    });
    expect(normalizePhysicalTrail({ "@id": "way/13", highway: "service", surface: "asphalt" }))
      .toBeUndefined();
    expect(normalizePhysicalTrail({ "@id": "relation/14", route: "hiking" })).toBeUndefined();
  });

  it("uses foot access before generic access", () => {
    expect(deriveTrailAccessClass({ foot: "yes", access: "private" })).toBe("ALLOWED");
    expect(deriveTrailAccessClass({ access: "private" })).toBe("PRIVATE");
  });

  it("clips line segments to the exact land polygon boundary", () => {
    expect(clipLineToArea([[-9.1, 38.5], [-8.95, 38.5], [-8.8, 38.5]], area)).toEqual([
      [[-9, 38.5], [-8.95, 38.5], [-8.9, 38.5]],
    ]);
  });
});
