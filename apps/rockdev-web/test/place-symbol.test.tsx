import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PlaceSymbol } from "../src/PlaceSymbol.js";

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
});
