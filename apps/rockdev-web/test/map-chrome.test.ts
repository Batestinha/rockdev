import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const styles = await readFile(new URL("../src/styles.css", import.meta.url), "utf8");
const workspace = await readFile(
  new URL("../src/RockdevWorkspace.tsx", import.meta.url),
  "utf8",
);
const mapCatalogApi = await readFile(
  new URL("../src/map-catalog-api.ts", import.meta.url),
  "utf8",
);

function declarationBlock(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "u").exec(styles);
  if (!match?.[1]) throw new Error(`missing style rule for ${selector}`);
  return match[1];
}

describe("compact map chrome", () => {
  it("keeps the compact scan key visible and bounds expanded legend content", () => {
    const legend = declarationBlock(".rockdev-map-legend");
    expect(legend).toContain("width: 205px;");
    expect(legend).toContain("height: auto;");
    expect(legend).toContain("max-height: min(420px, calc(100% - 20px));");
    expect(legend).toContain("overflow-y: auto;");
    expect(legend).toContain("overflow-x: hidden;");
  });

  it("renders attribution as a substantially smaller edge strip", () => {
    const attribution = declarationBlock(".map-attribution");
    expect(attribution).toContain("padding: 1px 3px;");
    expect(attribution).toContain("font-size: 9px;");
    expect(attribution).toContain("line-height: 1.1;");
  });

  it("does not render or calculate an imagery-availability toast", () => {
    expect(workspace).not.toContain("map-edge-availability");
    expect(workspace).not.toContain("imageryAvailabilityNotice");
    expect(mapCatalogApi).not.toContain("Ortofotos are unavailable at this position");
  });

  it("keeps legacy desktop controls out from underneath the floating mobile chrome", () => {
    expect(workspace).toContain('className="workspace-offline-status"');
    expect(styles).toMatch(/\.workspace-offline-status\s*\{\s*display:\s*none;/u);
    expect(styles).toMatch(/\.rockdev-map-legend:not\(\[open\]\)\s*\{\s*min-width:\s*0;/u);
    expect(styles).toMatch(/\.rockdev-map-legend:not\(\[open\]\)\s*>\s*summary\s*\{[^}]*min-height:\s*36px;/u);
  });
});
