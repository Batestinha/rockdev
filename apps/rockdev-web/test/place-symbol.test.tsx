import {hierarchyArt} from '@topomare/rockexplorer/map/pictograms';
import {leadArt} from '@topomare/rockexplorer/map/lead-artwork';
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MapVectorSymbol } from "../src/MapVectorSymbol.js";
import { PlaceSymbol } from "../src/PlaceSymbol.js";
import {MapObjectKey} from '../src/MapObjectKey.js';
import {LanguageProvider} from '../src/language.js';
import {mapVectorKinds} from '../src/map-vector-filter.js';
import {publishPreferences} from '../src/workspace-preferences.js';

describe("search area and opportunity symbols (user, 2026-11-13)", () => {
  it('outlines and badges every opportunity in amber and keeps development boulders plain',()=>{
    for(const kind of ['MACHINE_BOULDER','MACHINE_CLIFF','COMPLEX_CLUSTER','EXPOSED_BEDROCK','ROCKFALL_RECEIVING'] as const){
      const html=renderToStaticMarkup(createElement(MapVectorSymbol,{kind}));
      expect(html).toContain('data-role="OPPORTUNITY"');expect(html).toContain('#e8930c');expect(html).not.toContain('<line');
      expect(html).toContain('data-badge="lead"');expect(html).toContain(leadArt.LEAD.outline);
    }
    const boulder=renderToStaticMarkup(createElement(MapVectorSymbol,{kind:'BOULDER'}));
    expect(boulder).toContain('data-role="PLACE"');expect(boulder).not.toContain('#e8930c');expect(boulder).not.toContain('data-protection-gear');
  });
  it('explains the three legend groups and keeps their entries in the requested order',()=>{
    publishPreferences({language:'en'});
    const html=renderToStaticMarkup(createElement(LanguageProvider,{children:createElement(MapObjectKey,{kinds:mapVectorKinds})}));
    const groups=html.split('class="map-key-object-group"');expect(groups).toHaveLength(4);
    expect(groups[1]).toContain('aria-label="Places in development"');expect(groups[1]).not.toContain('MACHINE_BOULDER');
    expect(groups[1]).toContain('aria-label="Help: Places in development"');
    expect(groups[1]).not.toContain('Boulders being explored and developed');
    expect(groups[2]).toContain('aria-label="Search areas"');expect(groups[2]).toContain('aria-label="Help: Search areas"');
    expect(groups[2]).toContain('Boulder search area');expect(groups[2]).toContain('Cliff search area');expect(groups[2]).not.toContain('data-role="OPPORTUNITY"');
    expect(groups[3]).toContain('aria-label="Opportunities"');expect(groups[3]).toContain('aria-label="Help: Opportunities"');
    expect(groups[3]).not.toContain('data-role="SEARCH"');expect(html).not.toContain('Exposed Bedrock');
    const labels=['Rock cluster','Exposed bedrock','Rockfall receiving area','Imported area'];
    expect(labels.map(label=>groups[3]!.indexOf(label))).toEqual(labels.map(label=>groups[3]!.indexOf(label)).sort((a,b)=>a-b));
    expect(html).not.toContain('An amber outline marks an opportunity');expect(html).not.toContain('Magnifying glasses mark opportunities');
  });
  it("marks every search area with a magnifying glass over what it searches for, without a lifecycle badge", () => {
    const manual=renderToStaticMarkup(createElement(PlaceSymbol,{kind:"SEARCH_AREA",lifecycle:"DEVELOPMENT_STARTED",prospect:{origin:"MANUAL",areaType:null,foundBoulders:0}}));
    const candidate=renderToStaticMarkup(createElement(PlaceSymbol,{kind:"SEARCH_AREA",lifecycle:"DEVELOPMENT_STARTED",prospect:{origin:"CANDIDATE",areaType:"EXPOSED_BEDROCK",foundBoulders:0}}));
    const searched=renderToStaticMarkup(createElement(PlaceSymbol,{kind:"SEARCH_AREA",lifecycle:"BUSTED",prospect:{origin:"MANUAL",areaType:null,foundBoulders:0}}));
    const boulder=renderToStaticMarkup(createElement(PlaceSymbol,{kind:"BOULDER",lifecycle:"DEVELOPMENT_STARTED"}));
    for(const html of [manual,candidate]){expect(html).toContain('data-artwork="BOULDER_SEARCH_AREA"');expect(html).toContain('stroke="#334155"');expect(html).not.toContain('<text');}
    expect(searched).toContain('data-search-state="SEARCHED"');expect(searched).not.toContain('<text');
    expect(boulder).toContain('data-artwork="BOULDER"');expect(boulder).toContain('<text');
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
    const art=hierarchyArt[kind];
    expect(art.badge).toBe(letter);
    for(const html of [early,advanced]){
      expect(html).toContain(`data-container="${kind}"`);
      expect(html).toContain(art.layers[0][1]);
    }
    expect(early).toContain('fill="#5278A7"');expect(early).toContain('>⋯</text>');
    expect(advanced).toContain('fill="#44D62C"');expect(advanced).toContain('>✓</text>');
  });
  it("draws sector, area and region legend symbols as unbadged letter outlines", () => {
    for (const [kind, letter] of [["SECTOR", "S"], ["AREA", "A"], ["REGION", "R"]] as const) {
      const html=renderToStaticMarkup(createElement(MapVectorSymbol,{kind}));
      expect(hierarchyArt[kind].badge).toBe(letter);
      expect(html).toContain(hierarchyArt[kind].layers[0][1]);
      expect(html).not.toContain("<text");
      expect(html).not.toContain("◆");
      expect(html).not.toContain("#5278A7");
    }
  });
});
