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

if (import.meta.env.PROD) initializeRockdevApplicationUpdates();

// Keep shell typography independent of fonts loaded by the map provider.
function LocalizedApplication() {
  const { language } = useLanguage();
  return <ConfigProvider locale={language === "pt" ? ptPT.default : enUS.default}
    theme={{token:{fontFamily:"Inter, ui-sans-serif, system-ui, sans-serif"}}}>
    <App />
  </ConfigProvider>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <LanguageProvider><LocalizedApplication /></LanguageProvider>
  </React.StrictMode>,
);
