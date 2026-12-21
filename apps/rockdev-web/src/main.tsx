import { AppearanceProvider, Application } from "@topomare/ui";
import { useWorkspacePreferences } from "./use-workspace-preferences.js";
import { initializePreferences } from "./workspace-preferences.js";
import "./ui.css";
import React from "react";
import ReactDOM from "react-dom/client";

import { App } from "./App.js";
import { LanguageProvider, useLanguage } from "./language.js";
import { initializeRockdevApplicationUpdates } from "./application-update.js";
import "./styles.css";
import { loadPlaceArtwork } from "./place-artwork.js";

initializePreferences();
// Decode marker artwork early; maps redraw their plates when it arrives.
void loadPlaceArtwork().catch(() => undefined);

if (import.meta.env.PROD) initializeRockdevApplicationUpdates();

// Retire active routing caches after this application version starts. Saved
// map bundles and their field records live in separate storage.
if ("caches" in globalThis) void caches.keys().then(names => Promise.all(names
  .filter(name => name.startsWith("topomare-rockdev-public-routing-v1") ||
    name.startsWith("topomare-rockdev-portable-routing-v3"))
  .map(name => caches.delete(name)))).catch(() => undefined);

// Keep shell typography independent of fonts loaded by the map provider.
function LocalizedApplication() {
  const { theme } = useWorkspacePreferences();
  return <AppearanceProvider app="topomare-rockdev" theme={theme}>
    <Application component={false}><App /></Application>
  </AppearanceProvider>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <LanguageProvider><LocalizedApplication /></LanguageProvider>
  </React.StrictMode>,
);
