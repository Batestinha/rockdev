import {describe,expect,it} from "vitest";
import {
  characteristicStarOptions,
  problemCharacteristicMutations,
  problemMetadataChanged,
} from "../src/TopoProblemDetails.js";

const metadata={problemName:"North arete",gradeValue:"6A",description:"Sit start."};

describe("problem characteristic editor",()=>{
  it("does not create a metadata revision for a characteristic-only edit",()=>{
    expect(problemMetadataChanged(metadata,{
      ...metadata,landing:3,highball:true,highballHeightMetres:6,
    })).toBe(false);
    expect(problemMetadataChanged(metadata,{...metadata,description:"Stand start."})).toBe(true);
    expect(problemMetadataChanged(metadata,{...metadata,gradeValue:" 6A "})).toBe(false);
  });

  it("builds the complete direct set and exposes text equivalents for stars",()=>{
    expect(problemCharacteristicMutations({
      ...metadata,landing:2,highball:true,highballHeightMetres:6,tideDependent:true,
      tideMaximumHeightMetres:1.2,tideReferenceStation:" Cascais ",
    })).toEqual([
      {key:"HIGHBALL",valueSchemaVersion:1,value:{heightMetres:6}},
      {key:"LANDING",valueSchemaVersion:1,value:{stars:2}},
      {key:"TIDE_DEPENDENT",valueSchemaVersion:1,value:{maximumUsableHeightMetres:1.2,
        referenceStation:"Cascais",datum:"CHART_DATUM"}},
    ]);
    expect(characteristicStarOptions("LANDING")).toContainEqual({
      value:2,label:"★★ · Adequate · 2 of 3 stars",
    });
  });
});
