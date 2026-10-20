import '@ant-design/v5-patch-for-react-19';
import { useWorkspacePreferences } from "./use-workspace-preferences.js";
import {applicationTheme} from './application-theme.js';
import { initializePreferences } from "./workspace-preferences.js";
import "antd/dist/reset.css";
import React from "react";
import ReactDOM from "react-dom/client";
import { App as AntdApp, ConfigProvider } from "antd";
import { ThemedFeedbackBridge } from "./antd-feedback.js";
import enUS from "antd/locale/en_US.js";
import ptPT from "antd/locale/pt_PT.js";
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
  const { theme, language } = useWorkspacePreferences();
  return <ConfigProvider locale={language === "pt" ? ptPT.default : enUS.default}
    getPopupContainer={() => document.body}
    theme={applicationTheme(theme)}>
    <AntdApp component={false}><ThemedFeedbackBridge /><App /></AntdApp>
  </ConfigProvider>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <LanguageProvider><LocalizedApplication /></LanguageProvider>
  </React.StrictMode>,
);
