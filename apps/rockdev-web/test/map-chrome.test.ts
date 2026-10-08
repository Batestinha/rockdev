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
const mapLayers = await readFile(new URL("../src/useMapLayers.ts", import.meta.url), "utf8");
const legend = await readFile(new URL("../src/MapLegend.tsx", import.meta.url), "utf8");

function declarationBlock(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "u").exec(styles);
  if (!match?.[1]) throw new Error(`missing style rule for ${selector}`);
  return match[1];
}

describe("compact map chrome", () => {
  it('keeps native editing in the Cesium view without forcing a 2D handoff',()=>{
    const effect=workspace.slice(workspace.indexOf("useEffect(()=>{if(accessMap)"),workspace.indexOf("[Boolean(accessMap)]",workspace.indexOf("useEffect(()=>{if(accessMap)")));
    expect(effect).toContain("setCanvasTool('BROWSE')");
    expect(effect).not.toContain('setSelectingScanCells');
    expect(effect).not.toContain('setViewMode');
    expect(workspace).toContain('if (cesiumUnavailableReason&&!accessMap)');
    expect(workspace).not.toContain('const mapEditing=');
    expect(workspace).not.toContain('googleUnavailableReason');
  });
  it("keeps archived, busted and characteristics filters in the map legend rather than the toolbar", () => {
    const toolbar=workspace.slice(workspace.indexOf('<Card size="small" className="rockdev-command-bar"'),workspace.indexOf('</Card>',workspace.indexOf('className="rockdev-command-bar"')));
    expect(toolbar).not.toContain('t("Archived")');
    expect(toolbar).not.toContain('t("Show busted")');
    expect(toolbar).not.toContain('CharacteristicFilterControl');
    expect(workspace).toContain('characteristicFilters:<CharacteristicFilterControl inline');
    expect(legend).toContain('controls.archiveFilter');
    expect(legend).toContain('className="legend-characteristic-filters"');
  });

  it("never hides the live rock-type raster behind the offline feature flag", () => {
    expect(mapLayers).not.toContain('VITE_ROCKDEV_OFFLINE_FIELD_ENABLED');
    expect(mapLayers).not.toContain("filter(layer=>fieldToolsEnabled||layer.id!=='lneg-rock-types')");
    expect(mapLayers).toContain('workspaceRasterLayers(catalog?.layers??[],mapCatalog,sourceSha256)');
  });

  it("keeps section launchers in the upper chrome and opens their content in the side panel", () => {
    expect(workspace).toContain('tabBarExtraContent={<nav className="workspace-panel-launcher"');
    const panel = workspace.slice(workspace.indexOf('<aside id="workspace-context"'), workspace.indexOf('</aside>'));
    expect(panel).not.toContain('workspace-panel-launcher');
    expect(panel).not.toContain('workspaceSectionButtons');
    expect(workspace).toContain("setWorkspace(section);openPanelFull();");
    expect(workspace).toContain('aria-controls="workspace-context"');
    expect(workspace).toContain('className="workspace-mobile-account-actions"');
    expect(workspace).toContain("bootstrap?.capabilities.canAdmin?<Button type={workspace==='administration'");
    const sectionButtons=workspace.slice(workspace.indexOf('const workspaceSectionButtons='),workspace.indexOf('return (',workspace.indexOf('const workspaceSectionButtons=')));
    expect(sectionButtons).toContain('t("Offline & Sync")');
    expect(sectionButtons).toContain("type={offlinePanelOpen?'primary':'default'}");
    expect(sectionButtons).not.toContain('size="small"');
    expect(workspace).not.toContain('className="workspace-panel-toggle"');
    expect(panel).toContain('className="workspace-panel-chrome"');
    expect(panel).toContain('aria-label={t("Hide side panel")}');
    expect(styles).toContain(':not(.workspace-panel-chrome)');
  });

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
    expect(workspace).not.toContain('className="workspace-offline-status"');
    expect(styles).toMatch(/\.rockdev-map-legend:not\(\[open\]\)\s*\{\s*min-width:\s*0;/u);
    expect(styles).toMatch(/\.rockdev-map-legend:not\(\[open\]\)\s*>\s*summary\s*\{[^}]*min-height:\s*36px;/u);
  });
});
