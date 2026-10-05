import {describe,expect,it} from "vitest";
import {RockdevBrowseQueryV2Schema,RockdevSearchQueryV6Schema,RockdevIncludeBustedQuerySchema,
  rockdevPlacePageScopeV3,shouldIncludeBusted} from "../src/index.js";

describe("busted visibility query compatibility",()=>{
  it("distinguishes URL false from true and rejects ambiguous flags",()=>{
    expect(RockdevIncludeBustedQuerySchema.parse("false")).toBe(false);
    expect(RockdevIncludeBustedQuerySchema.parse("true")).toBe(true);
    expect(()=>RockdevIncludeBustedQuerySchema.parse("no")).toThrow();
    expect(shouldIncludeBusted(undefined)).toBe(false);
    expect(shouldIncludeBusted(false,"BUSTED")).toBe(true);
    expect(shouldIncludeBusted(true)).toBe(true);
  });
  it("keeps older echoed queries unchanged when the new flag was not sent",()=>{
    expect(RockdevSearchQueryV6Schema.parse({})).not.toHaveProperty("includeBusted");
    expect(rockdevPlacePageScopeV3("SEARCH",{})).not.toHaveProperty("includeBusted");
    expect(rockdevPlacePageScopeV3("SEARCH",{includeBusted:false})).toHaveProperty("includeBusted",false);
    expect(RockdevBrowseQueryV2Schema.parse({includeBusted:"false"})).toHaveProperty("includeBusted",false);
  });
});
