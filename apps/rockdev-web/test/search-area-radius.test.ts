import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LanguageProvider, translate } from "../src/language.js";
import { SearchAreaRadiusField } from "../src/SearchAreaRadiusField.js";
import { searchAreaCircleRadiusMetres, searchAreaRadiusRing } from "../src/search-area-radius.js";
import { getPreferences, publishPreferences } from "../src/workspace-preferences.js";

const center: [number, number] = [-9.101, 38.44];
let priorLanguage = getPreferences().language;
beforeEach(() => { priorLanguage = getPreferences().language; publishPreferences({ language: "en" }); });
afterEach(() => publishPreferences({ language: priorLanguage }));

function place(footprint: { type: "Polygon"; coordinates: [number, number][][] }) {
  return {
    kind: "SEARCH_AREA",
    placeId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01",
    labelPoint: { type: "Point", coordinates: center },
    footprint,
    aggregateRevision: 1,
    geometryRevision: 1,
  };
}

describe("search area radius", () => {
  it("reads the radius of a point circle and leaves a mapped outline alone", () => {
    expect(searchAreaCircleRadiusMetres(center, { coordinates: [searchAreaRadiusRing(center, 25)] })).toBe(25);
    expect(searchAreaCircleRadiusMetres(center, { coordinates: [searchAreaRadiusRing(center, 5)] })).toBe(5);
    expect(searchAreaCircleRadiusMetres(center, { coordinates: [searchAreaRadiusRing(center, 500)] })).toBe(500);
    const square: [number, number][] = [[-9.102, 38.439], [-9.1, 38.439], [-9.1, 38.441], [-9.102, 38.441], [-9.102, 38.439]];
    expect(searchAreaCircleRadiusMetres(center, { coordinates: [square] })).toBeUndefined();
    const holed = { coordinates: [searchAreaRadiusRing(center, 25), searchAreaRadiusRing(center, 10)] };
    expect(searchAreaCircleRadiusMetres(center, holed)).toBeUndefined();
  });

  it("shows an editable radius for a circle and the mapped outline for a polygon", () => {
    const circle = renderToStaticMarkup(createElement(LanguageProvider, null, createElement(SearchAreaRadiusField, {
      place: place({ type: "Polygon", coordinates: [searchAreaRadiusRing(center, 25)] }),
      online: true, canEdit: true, onSaved: () => undefined,
    })));
    expect(circle).toContain("Radius (m)");
    expect(circle).toContain("Save radius");
    expect(circle).toContain("Circle around the marked point. From 5 to 500 m.");
    const outline = renderToStaticMarkup(createElement(LanguageProvider, null, createElement(SearchAreaRadiusField, {
      place: place({ type: "Polygon", coordinates: [[[-9.102, 38.439], [-9.1, 38.439], [-9.1, 38.441], [-9.102, 38.441], [-9.102, 38.439]]] }),
      online: true, canEdit: true, onSaved: () => undefined,
    })));
    expect(outline).toContain("This search area keeps its mapped outline.");
    expect(outline).not.toContain("Save radius");
    expect(translate("pt", "Radius (m)")).toBe("Raio (m)");
    expect(translate("pt", "Save radius")).toBe("Guardar raio");
  });
});
