import {describe,expect,it} from "vitest";
import {DiscoveryGeologicalUnitGeometrySchema} from "../src/rockdev/discovery-geology-import.js";

describe("geological source geometry bounds",()=>{
  it("retains long source-unit rings while enforcing closure and a total vertex bound",()=>{
    const ring:Array<[number,number]>=Array.from({length:20_001},(_,i)=>[-8+.01*Math.cos(i*2*Math.PI/20_001),40+.01*Math.sin(i*2*Math.PI/20_001)]);
    ring.push(ring[0]!);
    expect(DiscoveryGeologicalUnitGeometrySchema.safeParse({type:"Polygon",coordinates:[ring]}).success).toBe(true);
    expect(DiscoveryGeologicalUnitGeometrySchema.safeParse({type:"Polygon",coordinates:[[]]}).success).toBe(false);
    expect(DiscoveryGeologicalUnitGeometrySchema.safeParse({type:"Polygon",coordinates:[ring.slice(0,-1)]}).success).toBe(false);
    // Multiple individually bounded rings cannot evade the unit-wide limit.
    expect(DiscoveryGeologicalUnitGeometrySchema.safeParse({type:"MultiPolygon",coordinates:Array.from({length:13},()=>[ring])}).success).toBe(false);
  });
});
