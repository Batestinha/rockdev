import '@ant-design/v5-patch-for-react-19';
import { useWorkspacePreferences } from "./use-workspace-preferences.js";
import { theme as antTheme } from "antd";
import { initializePreferences } from "./workspace-preferences.js";
import "antd/dist/reset.css";
import React from "react";
import ReactDOM from "react-dom/client";
import { ConfigProvider } from "antd";
import enUS from "antd/locale/en_US.js";
import ptPT from "antd/locale/pt_PT.js";
import { App } from "./App.js";
import { LanguageProvider, useLanguage } from "./language.js";
import { initializeRockdevApplicationUpdates } from "./application-update.js";
import "./styles.css";

initializePreferences();

if (import.meta.env.PROD) initializeRockdevApplicationUpdates();

// Retire active routing caches after this application version starts. Saved
// map bundles and their field records live in separate storage.
if ("caches" in globalThis) void caches.keys().then(names => Promise.all(names
  .filter(name => name.startsWith("topomare-rockdev-public-routing-v1") ||
    name.startsWith("topomare-rockdev-portable-routing-v3"))
  .map(name => caches.delete(name)))).catch(() => undefined);

// Keep shell typography independent of fonts loaded by the map provider.
function LocalizedApplication() {
  const { theme, language } = useWorkspacePreferences();
  return <ConfigProvider locale={language === "pt" ? ptPT.default : enUS.default}
    theme={{algorithm: theme === "dark" ? antTheme.darkAlgorithm : antTheme.defaultAlgorithm, token:{fontFamily:"Inter, ui-sans-serif, system-ui, sans-serif"}}}>
    <App />
  </ConfigProvider>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <LanguageProvider><LocalizedApplication /></LanguageProvider>
  </React.StrictMode>,
);
