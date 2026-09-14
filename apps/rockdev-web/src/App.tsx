import { AppShell, AuthGate } from "@topomare/rockdev-web-ui";
import { DrawpileAuthPage } from "./DrawpileAuthPage.js";
import {
  configuredCatalogReviewUrl,
  configuredDrawpileClientUrl,
  configuredMerginProjectUrl,
} from "./config.js";
import { RockdevWorkspace } from "./RockdevWorkspace.js";
import { RockdevOfflineProvider } from "./RockdevOfflineContext.js";
import { RockdevOfflineUnlock, type OfflineBootstrap } from "./RockdevOfflineUnlock.js";
import type { BrowserSession } from "@topomare/rockdev-web-ui";
import type { RockdevBootstrapV4 } from "@topomare/rockdev-contracts";
import { Tabs, Collapse } from "antd";
import { useState } from "react";
import { DgtAcquisitionPanel } from "./DgtAcquisitionPanel.js";
import { NationalDetectorAdminPanel } from "./NationalDetectorAdminPanel.js";
import { DetectorGenerationPanel } from "./DetectorGenerationPanel.js";
import { AssignmentsPanel } from "./AssignmentsPanel.js";
import { LegacyArchivePanel } from "./LegacyArchivePanel.js";
import { DrawpileIdentitiesPanel } from "./DrawpileIdentitiesPanel.js";

function RockdevHome({
  session,
  offlineBootstrap,
}: {
  session: BrowserSession;
  offlineBootstrap?: OfflineBootstrap;
}) {
  const [bootstrap, setBootstrap] = useState<RockdevBootstrapV4>();
  const [tab, setTab] = useState("work");
  const [adminOpened, setAdminOpened] = useState(false);
  const activeTab = bootstrap?.capabilities.canAdmin ? tab : "work";
  let merginUrl: string | undefined;
  let merginConfigurationError: string | undefined;
  let drawpileClientOrigin: string | undefined;
  let drawpileConfigurationError: string | undefined;
  let catalogReviewUrlTemplate: string | undefined;
  let catalogReviewConfigurationError: string | undefined;
  try {
    merginUrl = configuredMerginProjectUrl(import.meta.env.VITE_ROCKDEV_MERGIN_URL);
  } catch (error) {
    merginConfigurationError = error instanceof Error ? error.message : "Invalid Mergin URL.";
  }
  try {
    drawpileClientOrigin = configuredDrawpileClientUrl(
      import.meta.env.VITE_ROCKDEV_DRAWPILE_CLIENT_URL,
    );
    if (!drawpileClientOrigin) {
      drawpileConfigurationError = "The self-hosted Drawpile client origin is not configured for this build.";
    }
  } catch (error) {
    drawpileConfigurationError = error instanceof Error ? error.message : "Invalid Drawpile client origin.";
  }
  try {
    const configuredTemplate = import.meta.env.VITE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE;
    if (typeof configuredTemplate === "string" && configuredTemplate !== "") {
      configuredCatalogReviewUrl(
        configuredTemplate,
        "00000000-0000-4000-8000-000000000001",
      );
      catalogReviewUrlTemplate = configuredTemplate;
    }
  } catch (error) {
    catalogReviewConfigurationError = error instanceof Error
      ? error.message
      : "Invalid Catalog review URL template.";
  }
  return (
    <RockdevOfflineProvider
      session={session}
      {...(offlineBootstrap ? {
        initialStore: offlineBootstrap.store,
        initialSnapshot: offlineBootstrap.snapshot,
      } : {})}
    >
      <AppShell
        title="RockDev"
        subtitle="Field observations, boulders, photos, and topo drafts"
        userName={session.user.displayName}
        showSignOut={!offlineBootstrap}
      >
        <Tabs activeKey={activeTab} onChange={key => { setTab(key); if (key === "admin") setAdminOpened(true); }} items={[
          { key: "work", label: "Work" },
          ...(bootstrap?.capabilities.canAdmin ? [{ key: "admin", label: "Admin" }] : []),
        ]} />
        <div hidden={activeTab !== "work"}>
        <RockdevWorkspace
        onBootstrap={setBootstrap}
        {...(merginUrl ? { merginUrl } : {})}
        {...(merginConfigurationError ? { merginError: merginConfigurationError } : {})}
        {...(drawpileClientOrigin ? { drawpileClientOrigin } : {})}
        {...(drawpileConfigurationError ? { drawpileConfigurationError } : {})}
        {...(catalogReviewUrlTemplate ? { catalogReviewUrlTemplate } : {})}
        {...(catalogReviewConfigurationError ? { catalogReviewConfigurationError } : {})}
        />
        </div>
        {bootstrap?.capabilities.canAdmin && adminOpened ? <div hidden={activeTab !== "admin"}>
          <AssignmentsPanel />
          <DgtAcquisitionPanel />
          <NationalDetectorAdminPanel />
          <Collapse items={[{key:"retained-detector",label:"Historical regional detector work",children:<DetectorGenerationPanel/>}]} />
          <LegacyArchivePanel />
          <DrawpileIdentitiesPanel />
        </div> : null}
      </AppShell>
    </RockdevOfflineProvider>
  );
}

export function App() {
  const [offlineBootstrap, setOfflineBootstrap] = useState<OfflineBootstrap>();
  const handoff = window.location.pathname === "/drawpile-auth/";
  if (offlineBootstrap) {
    return <RockdevHome session={offlineBootstrap.session} offlineBootstrap={offlineBootstrap} />;
  }
  return (
    <AuthGate offlineFallback={<RockdevOfflineUnlock onUnlocked={setOfflineBootstrap} />}>
      {(session) =>
        handoff ? (
          <DrawpileAuthPage session={session} />
        ) : (
          <RockdevHome session={session} />
        )
      }
    </AuthGate>
  );
}
