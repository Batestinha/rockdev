import {describe,expect,it} from "vitest";
import {DiscoveryMetricsSchema} from "../src/rockdev-discovery.js";

const metrics={heightMetres:null,heightUncertaintyMetres:null,faceSlopeDegrees:null,baseMeanSlopeDegrees:null,
  baseP90SlopeDegrees:null,baseMaxStepMetres:null,prominenceMetres:null,areaSquareMetres:9};
describe("discovery measured height evidence",()=>{
  it("retains unknown and finite out-of-range measurements without clamping immutable evidence",()=>{
    for(const heightMetres of [null,1.9,2,5,5.1,8.633])
      expect(DiscoveryMetricsSchema.parse({...metrics,heightMetres}).heightMetres).toBe(heightMetres);
  });
  it("rejects nonfinite, negative and numeric-looking string height values",()=>{
    for(const field of ["heightMetres","heightUncertaintyMetres"])
      for(const value of [NaN,Infinity,-Infinity,-1,"3"])
        expect(DiscoveryMetricsSchema.safeParse({...metrics,[field]:value}).success).toBe(false);
  });
});
