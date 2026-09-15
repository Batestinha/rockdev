import "antd/dist/reset.css";
import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App.js";
import { initializeRockdevApplicationUpdates } from "./application-update.js";
import "./styles.css";

if (import.meta.env.PROD) initializeRockdevApplicationUpdates();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
