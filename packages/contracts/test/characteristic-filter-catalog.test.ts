import {describe,expect,it} from "vitest";
import {randomUUID} from "node:crypto";
import {
  CHARACTERISTIC_DEFINITIONS,CHARACTERISTIC_FILTER_CATALOG,CHARACTERISTIC_FILTER_FACETS,
  CHARACTERISTIC_REGISTRY_SHA256,CharacteristicFilterQueryV2Schema,characteristicFilterCatalogEntries,
  characteristicFiltersRequireRemoteSubjects,matchesCharacteristicPath,type CharacteristicReadValue,
} from "../src/index.js";

function value(key:CharacteristicReadValue["key"],payload:Record<string,unknown>,subject:"PROBLEM"|"APPROACH_ROUTE"|"PLACE"){
  return {key,valueSchemaVersion:1,resolution:key==="APPROACH_DISTANCE"?"DERIVED":"DIRECT",
    sourceSubject:{kind:subject,subjectId:randomUUID()},value:payload} as CharacteristicReadValue;
}

describe("versioned characteristic filter catalog",()=>{
  it("lists every registered key and gives a new key a presence control without viewport code",()=>{
    // The 13 qualified observation keys join the existing 10 characteristics.
    expect(CHARACTERISTIC_FILTER_CATALOG.entries).toHaveLength(23);
    expect(CHARACTERISTIC_FILTER_CATALOG.entries.find(entry=>entry.key==='DRYING_TIME')).toMatchObject({facets:[]});
    const entries=characteristicFilterCatalogEntries({...CHARACTERISTIC_DEFINITIONS,
      EXPOSURE:{presentation:{label:"Exposure",description:"Exposed climbing"},appliesTo:["PROBLEM"]}},
      CHARACTERISTIC_FILTER_FACETS);
    expect(entries.find(entry=>entry.key==="EXPOSURE")).toMatchObject({label:"Exposure",facets:[]});
    expect(CHARACTERISTIC_REGISTRY_SHA256).toBe("fcebdfb6110eaad6298e208b7bfa1e11c6bd1ea523f55c5275060ea9795ba54f");
  });
  it("validates catalog facets and star OR selections",()=>{
    expect(CharacteristicFilterQueryV2Schema.safeParse([{key:"LANDING",facetId:"stars",value:[1,3]}]).success).toBe(true);
    expect(CharacteristicFilterQueryV2Schema.safeParse([{key:"LANDING",facetId:"stars",value:[1,1]}]).success).toBe(false);
    expect(CharacteristicFilterQueryV2Schema.safeParse([{key:"HIGHBALL",facetId:"minimumHeight",value:101}]).success).toBe(false);
    expect(CharacteristicFilterQueryV2Schema.safeParse([{key:"LANDING",facetId:"height",value:3}]).success).toBe(false);
    expect(characteristicFiltersRequireRemoteSubjects([{key:"LANDING"}])).toBe(true);
    expect(characteristicFiltersRequireRemoteSubjects([{key:"TIDE_DEPENDENT"}])).toBe(false);
  });
  it("requires problem facets on one problem and approach facets on one approach",()=>{
    const landing=value("LANDING",{stars:2},"PROBLEM"),highball=value("HIGHBALL",{heightMetres:6},"PROBLEM");
    const steep=value("APPROACH_STEEPNESS",{stars:3},"APPROACH_ROUTE"),safe=value("APPROACH_SAFETY",{stars:3},"APPROACH_ROUTE");
    const problemFilters=CharacteristicFilterQueryV2Schema.parse([{key:"LANDING",facetId:"stars",value:[1,2]},
      {key:"HIGHBALL",facetId:"minimumHeight",value:5}]);
    expect(matchesCharacteristicPath({places:[],problems:[[landing],[highball]],approaches:[]},problemFilters)).toBe(false);
    expect(matchesCharacteristicPath({places:[],problems:[[landing,highball]],approaches:[]},problemFilters)).toBe(true);
    const approachFilters=CharacteristicFilterQueryV2Schema.parse([{key:"APPROACH_STEEPNESS",facetId:"stars",value:[3]},
      {key:"APPROACH_SAFETY",facetId:"stars",value:[3]}]);
    expect(matchesCharacteristicPath({places:[],problems:[],approaches:[[steep],[safe]]},approachFilters)).toBe(false);
    expect(matchesCharacteristicPath({places:[],problems:[],approaches:[[steep,safe]]},approachFilters)).toBe(true);
  });
  it("matches derived approach distance and path tide with problem conditions",()=>{
    const filters=CharacteristicFilterQueryV2Schema.parse([{key:"APPROACH_DISTANCE",facetId:"maximumDistance",value:900},
      {key:"APPROACH_DISTANCE",facetId:"stars",value:[2,3]}]);
    expect(matchesCharacteristicPath({places:[],problems:[],approaches:[[
      value("APPROACH_DISTANCE",{stars:2,distanceMetres:800},"APPROACH_ROUTE")]]},filters)).toBe(true);
    const tideAndLanding=CharacteristicFilterQueryV2Schema.parse([{key:"TIDE_DEPENDENT"},{key:"LANDING"}]);
    expect(matchesCharacteristicPath({places:[[value("TIDE_DEPENDENT",{},"PLACE")]],
      problems:[[value("LANDING",{stars:2},"PROBLEM")]],approaches:[]},tideAndLanding)).toBe(true);
    expect(matchesCharacteristicPath({places:[],problems:[[value("LANDING",{stars:2},"PROBLEM")],
      [value("TIDE_DEPENDENT",{},"PROBLEM")]],approaches:[]},tideAndLanding)).toBe(false);
  });
});
