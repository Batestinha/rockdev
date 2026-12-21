import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {MapLayers,ExplorerToolbar,ExplorerPanelHost} from "@topomare/rockexplorer";

const styles = (await Promise.all(["workspace-layout.css","modernization.css"].map(name=>readFile(new URL(`../src/${name}`, import.meta.url), "utf8")))).join("\n");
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
const cesiumStyles = await readFile(new URL("../src/cesium-map.css", import.meta.url), "utf8");

function declarationBlock(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "u").exec(styles);
  if (!match?.[1]) throw new Error(`missing style rule for ${selector}`);
  return match[1];
}

describe("compact map chrome", () => {
  it('removes Map tools and its Place marker button without removing Add or active editors',()=>{
    expect(legend).not.toContain("section('tools'");
    expect(legend).not.toContain('controls.tools');
    expect(workspace).not.toContain('mapLegendTools');
    expect(workspace).not.toContain('t("Place marker")');
    expect(workspace).toContain('<AddPlaceMenu');
    expect(workspace).toContain('onCoordinatePick={(longitude, latitude) => {');
    expect(declarationBlock('.workspace-map-notices .draft-marker-sheet')).toContain('background: var(--workspace-ffffff);');
  });
  it('closes the entire mobile search surface and keeps retained-work notices below map controls',()=>{
    expect(workspace).toContain('const mobileSearchVisible=mobileSearchOpen||filtersOpen;');
    expect(workspace).toContain('const closeMobileSearch=()=>{setMobileSearchOpen(false);setFiltersOpen(false);};');
    expect(workspace).toContain('className="workspace-global-notices"');
    expect(styles).not.toContain('.app-shell-content > .rockdev-alert');
    expect(declarationBlock('.workspace-global-notices')).toContain('z-index: 4;');
    expect(declarationBlock('.workspace-global-notices [data-ui=button]')).toContain('white-space: normal;');
  });
  it('places OSM roads directly above the independent OSM trails control',()=>{
    const noop=()=>{};
    const markup=renderToStaticMarkup(createElement(MapLayers,{controls:{open:true,onOpenChange:noop,view:null,namesEnabled:true,onNamesEnabled:noop,roadsAvailable:true,roadsEnabled:true,onRoadsEnabled:noop,trailsAvailable:true,trailsEnabled:true,onTrailsEnabled:noop,poisEnabled:true,poisAvailable:true,onPoisEnabled:noop,rasters:null}}));
    expect(markup.indexOf('aria-label="Show OSM roads"')).toBeGreaterThan(0);
    expect(markup.indexOf('aria-label="Show OSM roads"')).toBeLessThan(markup.indexOf('aria-label="Show OSM trails"'));
    expect(workspace).toContain('roadsEnabled={osm.layers.roads}');
    expect(workspace).toContain('roadsAvailable:osmPoisAvailable');
  });
  it('keeps native editing in the Cesium view without forcing a 2D handoff',()=>{
    const effect=workspace.slice(workspace.indexOf("useEffect(()=>{if(accessMap)"),workspace.indexOf("[Boolean(accessMap)]",workspace.indexOf("useEffect(()=>{if(accessMap)")));
    expect(effect).toContain("setCanvasTool('BROWSE')");
    expect(effect).not.toContain('setSelectingScanCells');
    expect(effect).not.toContain('setViewMode');
    expect(workspace).toContain("viewMode==='GOOGLE_3D'&&googleFeatureFallback");
    expect(workspace).toContain("const effectiveViewMode = !offline.online||navigation.state.phase!=='IDLE' ? 'DGT_2D' : viewMode");
    expect(workspace).not.toContain('const mapEditing=');
    expect(workspace).not.toContain('googleUnavailableReason');
  });
  it("keeps every results filter in one Filters home and leaves layers in the legend", () => {
    const toolbar=workspace.slice(workspace.indexOf('<Card size="small" className="rockdev-command-bar"'),workspace.indexOf('</Card>',workspace.indexOf('className="rockdev-command-bar"')));
    expect(toolbar).not.toContain('t("Archived")');
    expect(toolbar).not.toContain('t("Show busted")');
    expect(toolbar).not.toContain('CharacteristicFilterControl');
    expect(workspace).toContain('<ResultsFilters value={filterState} actions={filterActions} containerColors={containerAppearance.colors}/>');
    expect(workspace).toContain('chips={<AppliedFilterChips value={filterState} actions={filterActions}/>}');
    expect(legend).not.toContain('controls.archiveFilter');
    expect(legend).not.toContain("section('characteristics'");
    expect(legend).not.toContain("section('objects'");
  });

  it("never hides the live rock-type raster behind the offline feature flag", () => {
    expect(mapLayers).not.toContain('VITE_ROCKDEV_OFFLINE_FIELD_ENABLED');
    expect(mapLayers).not.toContain("filter(layer=>fieldToolsEnabled||layer.id!=='lneg-rock-types')");
    expect(mapLayers).toContain('workspaceRasterLayers(catalog?.layers??[],imageryCatalog,sourceSha256)');
  });

  it("keeps task navigation separate from contextual content", () => {
    expect(workspace).toContain('<WorkspaceNavigation');
    // Account actions stay in the app header. The common toolbar owns both view controls.
    const header=workspace.slice(workspace.indexOf('{accountTarget?createPortal('),workspace.indexOf('<ExplorerWorkspace'));
    expect(header).toContain('workspace-account-actions');
    const noop=()=>{};
    const toolbar=renderToStaticMarkup(createElement(ExplorerToolbar,{view:'map',onView:noop,query:'',onQuery:noop,onRefresh:noop,filtersOpen:false,onFilters:noop}));
    expect(toolbar).toContain('aria-label="Views"');
    expect(toolbar).toMatch(/>Map<.*>List</u);
    const panel = workspace.slice(workspace.indexOf('<ExplorerPanelHost'), workspace.indexOf('</ExplorerPanelHost>'));
    expect(renderToStaticMarkup(createElement(ExplorerPanelHost,{open:true}))).toContain('id="workspace-context"');
    expect(panel).not.toContain('WorkspaceNavigation');
    expect(workspace).toContain("setWorkspace(section);openPanelFull();");
    expect(workspace).toContain('canAdmin={bootstrap?.capabilities.canAdmin===true}');
    expect(panel).toContain('className="workspace-panel-chrome"');
    // No Hide panel: Discovery and Administration close from the panel chrome and return to place browsing.
    expect(panel).not.toContain('Hide side panel');
    expect(panel).toContain('className="workspace-mode-close"');
    expect(panel).toContain("'Close Discovery'");
  });

  it("keeps the compact scan key visible and bounds expanded legend content", () => {
    const legend = declarationBlock(".rockdev-map-legend");
    expect(legend).toContain("width: 300px;");
    expect(declarationBlock('.rockdev-map-legend[open]')).toContain('width: 300px;');
    expect(legend).toContain("height: auto;");
    expect(legend).toContain("max-height: min(420px, calc(100% - 20px));");
    expect(legend).toContain("overflow-y: auto;");
    expect(legend).toContain("overflow-x: hidden;");
  });

  it("keeps the unified attribution compact without inheriting the SDK's smaller font", () => {
    const attribution = declarationBlock(".map-unified-attribution .map-attribution");
    expect(attribution).toContain("padding: 2px 0;");
    expect(attribution).toContain("font-size: 11px;");
    expect(attribution).toContain("line-height: 1.4;");
    expect(cesiumStyles).toMatch(/\.cesium-map-credits \.cesium-widget-credits\s*\{[^}]*font-size: inherit;/u);
    const boundedLegend=declarationBlock('.rockdev-map-frame .map-panel-switches > details');
    expect(boundedLegend).toContain('margin: 0;');
    expect(boundedLegend).toContain('position: static;');
    expect(cesiumStyles).toContain('display: flow-root;');
    expect(cesiumStyles).not.toContain('flex: 1 1 200px');
    // The propose action lives in the destination drawer (add={mobilePropose}); the floating
    // location button and the control column share one bottom offset so open panels end above it.
    expect(styles).toMatch(/--map-location-bottom:\s*min\(max\(64px, calc\(var\(--map-bottom-inset\) \+ var\(--map-native-credit-height\)/u);
    expect(styles).toMatch(/\.workspace-location-control\{[^}]*bottom:var\(--map-location-bottom\)/u);
    expect(declarationBlock('.workspace-map-controls')).toContain('bottom: calc(var(--map-location-bottom) + var(--map-location-size) + 12px);');
    expect(workspace).toContain("add={mobilePropose}");
    // Phones have no bottom bar: the sheet and map reach the edge, clearing only the safe area.
    expect(styles).not.toContain("--rd-navigation-inset");
    expect(styles).toContain("--rd-safe-bottom:env(safe-area-inset-bottom)");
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
