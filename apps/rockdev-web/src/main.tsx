import "antd/dist/reset.css";
import React from "react";
import ReactDOM from "react-dom/client";
import { ConfigProvider } from "antd";
import { App } from "./App.js";
import { initializeRockdevApplicationUpdates } from "./application-update.js";
import "./styles.css";

if (import.meta.env.PROD) initializeRockdevApplicationUpdates();

// Keep shell typography independent of fonts loaded by the map provider.
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ConfigProvider theme={{token:{fontFamily:"Inter, ui-sans-serif, system-ui, sans-serif"}}}>
      <App />
    </ConfigProvider>
  </React.StrictMode>,
);
