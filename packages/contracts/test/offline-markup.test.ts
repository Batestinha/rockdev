import {describe,expect,it} from "vitest";
import {RockdevOfflineMarkupV1Schema} from "../src/rockdev-offline-markup.js";

const markup={schemaVersion:1,contract:"topomare.rockdev.offline-markup.v1",
  image:{sha256:"a".repeat(64),width:100,height:200},
  strokes:[{colour:"RED",widthFraction:0.01,points:[{x:0.25,y:0.5},{x:1,y:1}]}]};
describe("canonical offline photo markup",()=>{
  it("bounds image coordinates, image identity and total replay points",()=>{
    expect(RockdevOfflineMarkupV1Schema.parse(markup)).toEqual(markup);
    for(const changed of [{...markup,image:{...markup.image,sha256:"wrong"}},
      {...markup,image:{...markup.image,width:5000,height:5000}},
      {...markup,strokes:[{...markup.strokes[0],points:[{x:-0.01,y:0}]}]},
      {...markup,strokes:[{...markup.strokes[0],points:[{x:0,y:Infinity}]}]},
      {...markup,strokes:[{...markup.strokes[0],widthFraction:100}]},
      {...markup,strokes:[1,2].map(()=>({...markup.strokes[0],points:Array.from({length:600},()=>({x:0.5,y:0.5}))}))}])
      expect(()=>RockdevOfflineMarkupV1Schema.parse(changed)).toThrow();
    expect(RockdevOfflineMarkupV1Schema.parse({...markup,image:{...markup.image,width:20000,height:1000}}).image.width).toBe(20000);
  });
});
