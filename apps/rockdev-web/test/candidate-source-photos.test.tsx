import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { candidateSources, SourceCavePhotos } from "../src/CandidateOriginSummary.js";
import { LanguageProvider, translate } from "../src/language.js";
import { getPreferences, publishPreferences } from "../src/workspace-preferences.js";

let priorLanguage = getPreferences().language;
beforeEach(() => { priorLanguage = getPreferences().language; publishPreferences({ language: "en" }); });
afterEach(() => publishPreferences({ language: priorLanguage }));

const photos = [{ role: "entrance" as const, id: "1", caption: "Foto de entrada" },
  { role: "gallery" as const, id: "296", caption: "Aspeto do interior.", author: "Afonso Rodrigues" }];

describe("espeleoPT cave photographs", () => {
  it("shows them as source-record images and not as boulder photos", () => {
    const html = renderToStaticMarkup(createElement(LanguageProvider, null, createElement(SourceCavePhotos, { candidateId: "6f0c9a2e-1c3b-4d5e-8f70-123456789abc", photos })));
    expect(html).toContain("These cave photographs come from the source record. They do not count as Rockdev boulder photos.");
    expect(html).toContain("/api/v6/rockdev/detector/candidates/6f0c9a2e-1c3b-4d5e-8f70-123456789abc?detail=source-photo&amp;role=entrance&amp;photoId=1");
    expect(html).toContain("role=gallery");
    expect(html).toContain("photoId=296");
    expect(html).toContain("Aspeto do interior.");
    expect(html).toContain("Afonso Rodrigues");
    expect(html).not.toContain("/v1/rockdev/photos");
    expect(html).not.toContain("espeleopt.com");
    expect(translate("pt", "These cave photographs come from the source record. They do not count as Rockdev boulder photos."))
      .toBe("Estas fotografias da gruta vêm do registo de origem. Não contam como fotografias de bloco do Rockdev.");
  });
  it("keeps the espeleoPT record when OpenStreetMap won the marker", () => {
    const espeleo = { pipeline: "ESPELEO_PT" as const, label: "Lapa do Lobo", recordUrl: "https://espeleopt.com/cave.php?id=11", attribution: "espeleoPT", details: { name: "Lapa do Lobo" } };
    const osm = { pipeline: "OSM_FEATURES" as const, label: "Lapa do Lobo", recordUrl: null, attribution: "© OpenStreetMap contributors (ODbL)", details: { natural: "cave_entrance" } };
    const sources = candidateSources({ candidateId: "00000000-0000-4000-8000-000000000002", origin: osm, sources: [
      { candidateId: "00000000-0000-4000-8000-000000000001", origin: espeleo },
      { candidateId: "00000000-0000-4000-8000-000000000002", origin: osm },
    ] });
    expect(sources.map(source => source.origin.pipeline)).toEqual(["ESPELEO_PT", "OSM_FEATURES"]);
    expect(sources[0]?.candidateId).toBe("00000000-0000-4000-8000-000000000001");
  });
  it("renders nothing when the cave record has no photographs", () => {
    const html = renderToStaticMarkup(createElement(LanguageProvider, null, createElement(SourceCavePhotos, { candidateId: "6f0c9a2e-1c3b-4d5e-8f70-123456789abc", photos: [] })));
    expect(html).toBe("");
  });
});
