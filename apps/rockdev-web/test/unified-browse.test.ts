import {describe,expect,it} from "vitest";
import {CharacteristicFilterQueryV2Schema,type RockdevPlaceV5} from "@topomare/rockdev-contracts";
import {browseTreeFromMatches,offlineBrowseNodes} from "../src/PlaceInventory.js";

const id="11111111-1111-4111-8111-111111111111",time="2026-09-24T00:00:00.000Z";
const place={placeId:id,parentPlaceId:null,kind:"BOULDER",featureKind:"BOULDER",name:"Standalone tide boulder",
  lifecycle:"DEVELOPMENT_ADVANCED",updatedAt:time,characteristics:[{key:"TIDE_DEPENDENT",valueSchemaVersion:1,
    resolution:"DIRECT",sourceSubject:{kind:"PLACE",subjectId:id},value:{maximumUsableHeightMetres:1.2,
      referenceStation:"Cascais",datum:"CHART_DATUM"}}]} as RockdevPlaceV5;
const base={offlinePlaces:[place],query:"",archive:"ACTIVE" as const,sort:"path" as const};

describe("unified offline Browse",()=>{
  it("filters recorded place characteristics and gives Tree the same matched identities as Flat",()=>{
    const filters=CharacteristicFilterQueryV2Schema.parse([{key:"TIDE_DEPENDENT",facetId:"usableHeight",value:1}]);
    const nodes=offlineBrowseNodes({...base,characteristicFilters:filters});
    expect(nodes.map(node=>node.nodeId)).toEqual([`place:${id}`]);
    expect(nodes[0]?.path.map(part=>part.name)).toEqual(["Ungrouped","Standalone tide boulder"]);
    const tree=browseTreeFromMatches(nodes);
    expect(tree[0]?.children[0]?.record?.nodeId).toBe(nodes[0]?.nodeId);
    expect(offlineBrowseNodes({...base,characteristicFilters:CharacteristicFilterQueryV2Schema.parse([
      {key:"TIDE_DEPENDENT",facetId:"usableHeight",value:2}])})).toEqual([]);
  });
  it("does not invent problem or approach rows from a downloaded place",()=>{
    expect(offlineBrowseNodes({...base,kind:"PROBLEM",characteristicFilters:[]})).toEqual([]);
    expect(offlineBrowseNodes({...base,characteristicFilters:CharacteristicFilterQueryV2Schema.parse([{key:"LANDING"}])})).toEqual([]);
  });
});
