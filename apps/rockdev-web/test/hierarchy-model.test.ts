import type { RockdevPlaceV4 } from "@topomare/rockdev-contracts";
import { RockdevPlaceTreeQuerySchema, RockdevPlaceViewportQuerySchema } from "@topomare/rockdev-contracts";
import { describe,expect,it } from "vitest";
import { offlinePlacePage } from "../src/hierarchy-model.js";
const id=(value:number)=>`10000000-0000-4000-8000-${String(value).padStart(12,"0")}`;
// Browse uses only these current place fields. Geometry/actions are loaded by the selected-detail boundary.
const place=(value:number,kind:RockdevPlaceV4["kind"],name:string,parent:number|null,depth:number,lifecycle="DEVELOPMENT_STARTED",located=true)=>({
  placeId:id(value),kind,name,parentPlaceId:parent===null?null:id(parent),depth,lifecycle,source:"DIRECT",
  ...(kind==="BOULDER"?{location:located?{type:"Point",coordinates:[-9,38]}:null}:{labelPoint:{type:"Point",coordinates:[-9,38]}}),
} as RockdevPlaceV4);
const places=[place(1,"REGION","Main",null,0),place(2,"AREA","Area",1,1),place(3,"SECTOR","Sector",2,2),
  place(4,"BOULDER","Ｎｅｅｄｌｅ 100%",3,3),place(5,"BOULDER","Needle two",3,3,"DEVELOPMENT_STARTED",false),
  place(10,"REGION","Busted",null,0,"BUSTED"),place(11,"AREA","Hidden Area",10,1),place(12,"SECTOR","Hidden Sector",11,2),place(13,"BOULDER","Hidden Boulder",12,3)];
describe("current offline place browsing",()=>{
  it("loads immediate branches and bounded pages without promoting filtered descendants to roots",()=>{
    const roots=offlinePlacePage(places,"CHILDREN",{});expect(roots.places.map(row=>row.placeId)).toEqual([id(1)]);expect(roots.places[0]!.hasChildren).toBe(true);
    expect(offlinePlacePage(places,"CHILDREN",{includeBusted:true}).places.map(row=>row.placeId)).toEqual([id(10),id(1)]);
    const first=offlinePlacePage(places,"CHILDREN",{parentPlaceId:id(3),limit:1});expect(first.places).toHaveLength(1);expect(first.nextCursor).not.toBeNull();
    const next=offlinePlacePage(places,"CHILDREN",{parentPlaceId:id(3),limit:1,cursor:first.nextCursor});expect(next.places[0]!.placeId).not.toBe(first.places[0]!.placeId);expect(next.nextCursor).toBeNull();
    expect(next.places[0]!.hasChildren).toBe(false);
    expect(()=>offlinePlacePage(places,"CHILDREN",{parentPlaceId:id(2),cursor:first.nextCursor})).toThrow(/cursor/u);
  });
  it("searches the whole downloaded hierarchy with literal Unicode text and all four active stages",()=>{
    const found=offlinePlacePage(places,"SEARCH",{q:"needle",kind:"BOULDER"});expect(found.places).toHaveLength(2);
    expect(found.places[0]!.breadcrumbs.map(row=>row.placeId)).toEqual([id(1),id(2),id(3)]);
    expect(offlinePlacePage(places,"SEARCH",{q:"%"}).places.map(row=>row.placeId)).toEqual([id(4)]);
    expect(offlinePlacePage(places,"SEARCH",{q:"hidden"}).places).toHaveLength(0);
    expect(offlinePlacePage(places,"SEARCH",{q:"hidden",includeArchived:true}).places).toHaveLength(0);
    expect(offlinePlacePage(places,"SEARCH",{q:"hidden",includeBusted:true}).places).toHaveLength(3);
    expect(offlinePlacePage(places,"SEARCH",{lifecycle:"BUSTED"}).places.map(row=>row.placeId)).toEqual([id(10)]);
    expect(found.places.find(row=>row.placeId===id(5))!.location).toBeNull();
    expect(offlinePlacePage(places,"SEARCH",{ancestorPlaceId:id(2),kind:"BOULDER"}).places).toHaveLength(2);
    expect(offlinePlacePage(places,"SEARCH",{ancestorPlaceId:id(11),includeBusted:true,kind:"BOULDER"}).places.map(row=>row.placeId)).toEqual([id(13)]);
    expect(offlinePlacePage(places,"SEARCH",{ancestorPlaceId:id(11)}).places).toHaveLength(0);
  });
  it("parses false as an archived-visibility flag and rejects ambiguous URL values",()=>{
    expect(RockdevPlaceTreeQuerySchema.parse({includeArchived:"false"}).includeArchived).toBe(false);
    expect(RockdevPlaceViewportQuerySchema.parse({west:-9,south:38,east:-8.9,north:38.1,zoom:19.79,includeArchived:"false"}).includeArchived).toBe(false);
    expect(()=>RockdevPlaceTreeQuerySchema.parse({includeArchived:"no"})).toThrow();
  });
});
