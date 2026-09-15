// Explicit local browser regression: a synthetic actor, real Workspace/provider,
// and network fixtures supplied by the runner. No authentication or field writes.
import { createRoot } from "react-dom/client";
import { ConfigProvider } from "antd";
import maplibregl from "maplibre-gl";
import { RockdevWorkspace } from "../src/RockdevWorkspace.js";
import { RockdevOfflineProvider } from "../src/RockdevOfflineContext.js";
import "maplibre-gl/dist/maplibre-gl.css";
import "../src/styles.css";

const fixture = { map: undefined as maplibregl.Map | undefined, mapErrors: [] as string[] };
(window as unknown as { workspaceDiscoveryFixture: typeof fixture }).workspaceDiscoveryFixture = fixture;
const addControl = maplibregl.Map.prototype.addControl;
maplibregl.Map.prototype.addControl = function (...args) {
  if (fixture.map !== this) {
    fixture.map = this;
    this.on("error", event => { if (fixture.mapErrors.length < 20) fixture.mapErrors.push(String(event.error)); });
    this.jumpTo({ center: [-9.09066, 38.44043], zoom: 17, pitch: 0, bearing: 0 });
  }
  return addControl.apply(this, args);
};

const session = { authenticated: true as const,
  user: { id: "10000000-0000-4000-8000-000000000099", displayName: "Local browser regression actor" } };
createRoot(document.getElementById("root")!).render(<ConfigProvider>
  <main style={{ padding: 16 }}>
    <p>Local regression · synthetic actor and API responses · no field writes</p>
    <RockdevOfflineProvider session={session}><RockdevWorkspace /></RockdevOfflineProvider>
  </main>
</ConfigProvider>);
