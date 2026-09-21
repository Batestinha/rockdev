import { AppShell, AuthGate } from "@topomare/rockdev-web-ui";
import { DrawpileAuthPage } from "./DrawpileAuthPage.js";
import {
  configuredCatalogReviewUrl,
  configuredDrawpileClientUrl,
} from "./config.js";
import { RockdevWorkspace } from "./RockdevWorkspace.js";
import { RockdevOfflineProvider } from "./RockdevOfflineContext.js";
import { RockdevOfflineUnlock, type OfflineBootstrap } from "./RockdevOfflineUnlock.js";
import type { BrowserSession } from "@topomare/rockdev-web-ui";
import { useState } from "react";
import {NotificationCenter} from './NotificationCenter.js';
import type {RockdevBootstrapV5} from '@topomare/rockdev-contracts';
import {useCallback} from 'react';

function RockdevHome({
  session,
  offlineBootstrap,
}: {
  session: BrowserSession;
  offlineBootstrap?: OfflineBootstrap;
}) {
  const [canAdmin,setCanAdmin]=useState(false);
  const onBootstrap=useCallback((value:RockdevBootstrapV5|undefined)=>setCanAdmin(value?.capabilities.canAdmin===true),[]);
  let drawpileClientOrigin: string | undefined;
  let drawpileConfigurationError: string | undefined;
  let catalogReviewUrlTemplate: string | undefined;
  let catalogReviewConfigurationError: string | undefined;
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
        subtitle="Discover · Develop · Sync · Publish"
        userName={session.user.displayName}
        showSignOut={!offlineBootstrap}
        actions={<NotificationCenter canAdmin={canAdmin}/>}
      >
        <RockdevWorkspace
        onBootstrap={onBootstrap}
        {...(drawpileClientOrigin ? { drawpileClientOrigin } : {})}
        {...(drawpileConfigurationError ? { drawpileConfigurationError } : {})}
        {...(catalogReviewUrlTemplate ? { catalogReviewUrlTemplate } : {})}
        {...(catalogReviewConfigurationError ? { catalogReviewConfigurationError } : {})}
        />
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
