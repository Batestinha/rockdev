import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MapVectorSymbol } from "../src/MapVectorSymbol.js";
import { PlaceSymbol } from "../src/PlaceSymbol.js";

describe("search area symbols", () => {
  it("marks search areas drawn by hand with a magnifying glass over the boulder artwork", () => {
    const manual=renderToStaticMarkup(createElement(PlaceSymbol,{kind:"SEARCH_AREA",lifecycle:"POTENTIAL_UNVISITED",prospect:{origin:"MANUAL",areaType:null,foundBoulders:0}}));
    const candidate=renderToStaticMarkup(createElement(PlaceSymbol,{kind:"SEARCH_AREA",lifecycle:"POTENTIAL_UNVISITED",prospect:{origin:"CANDIDATE",areaType:"EXPOSED_BEDROCK",foundBoulders:0}}));
    const boulder=renderToStaticMarkup(createElement(PlaceSymbol,{kind:"BOULDER",lifecycle:"POTENTIAL_UNVISITED"}));
    expect(manual).toContain('data-artwork="MANUAL_SEARCH_AREA"');expect(manual).toContain('stroke="#475569"');expect((manual.match(/<circle/gu)??[]).length).toBeGreaterThan((boulder.match(/<circle/gu)??[]).length);
    expect(candidate).toContain('data-artwork="EXPOSED_BEDROCK"');expect(candidate).toContain('stroke="#2f6f3e"');
    expect(boulder).toContain('data-artwork="BOULDER"');expect(boulder).toContain('stroke="#1766b4"');
  });
});

describe("container place symbols", () => {
  it.each([
    ["SECTOR", "S"],
    ["AREA", "A"],
    ["REGION", "R"],
  ] as const)("uses %s as the main icon and the derived lifecycle as its badge", (kind, letter) => {
    const early=renderToStaticMarkup(createElement(PlaceSymbol,{kind,lifecycle:"DEVELOPMENT_STARTED"}));
    const advanced=renderToStaticMarkup(createElement(PlaceSymbol,{kind,lifecycle:"DEVELOPMENT_ADVANCED"}));
    expect(early).toContain(`>${letter}</text>`);
    expect(early).toContain('fill="#d46b08"');expect(early).toContain('>◆</text>');
    expect(advanced).toContain(`>${letter}</text>`);
    expect(advanced).toContain('fill="#237804"');expect(advanced).toContain('>★</text>');
  });
  it("draws sector, area and region legend symbols as plain letters", () => {
    for (const [kind, letter] of [["SECTOR", "S"], ["AREA", "A"], ["REGION", "R"]] as const) {
      const html=renderToStaticMarkup(createElement(MapVectorSymbol,{kind}));
      expect(html).toContain(`>${letter}</text>`);
      expect(html).not.toContain("◆");
      expect(html).not.toContain("#d46b08");
    }
  });
});
