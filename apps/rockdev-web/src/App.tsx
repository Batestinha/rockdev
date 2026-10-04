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
import { useLanguage } from "./language.js";
import { LanguageSelector } from "./LanguageSelector.js";
import type {RockdevBootstrapV5} from '@topomare/rockdev-contracts';
import {useCallback} from 'react';
import {Button,Result} from 'antd';

function RockdevHome({
  session,
  offlineBootstrap,
  onOfflineLocked,
}: {
  session: BrowserSession;
  offlineBootstrap?: OfflineBootstrap;
  onOfflineLocked?: () => void;
}) {
  const [canAdmin,setCanAdmin]=useState(false);
  const { t } = useLanguage();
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
      drawpileConfigurationError = t("The self-hosted Drawpile client origin is not configured for this build.");
    }
  } catch (error) {
    drawpileConfigurationError = error instanceof Error ? error.message : t("Invalid Drawpile client origin.");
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
      : t("Invalid Catalog review URL template.");
  }
  return (
    <RockdevOfflineProvider session={session}
      {...(offlineBootstrap ? {initialStore: offlineBootstrap.store, initialSnapshot: offlineBootstrap.snapshot} : {})}
      {...(onOfflineLocked ? {onLocked: onOfflineLocked} : {})}>
      <AppShell
        title={t("RockDev")}
        subtitle={t("Discover · Develop · Publish")}
        userName={session.user.displayName}
        showSignOut
        signOutLabel={t("Sign out")}
        accountMenuLabel={t("Account and settings")}
        actions={<>
          <LanguageSelector/>
          <NotificationCenter canAdmin={canAdmin}/>
        </>}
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

function OfflineRockdevHome() {
  const [bootstrap, setBootstrap] = useState<OfflineBootstrap>();
  const lock = useCallback(() => setBootstrap(undefined), []);
  return bootstrap
    ? <RockdevHome session={bootstrap.session} offlineBootstrap={bootstrap} onOfflineLocked={lock}/>
    : <RockdevOfflineUnlock onUnlocked={setBootstrap}/>;
}

export function App() {
  const handoff = window.location.pathname === "/drawpile-auth/";
  const { t } = useLanguage();
  return (
    <AuthGate anonymousExtra={<LanguageSelector/>} labels={{checking:t("Checking access…"),signInTitle:t("Sign in to Topomare"),
      signInDescription:t("Your account determines which applications and records are available."),
      signIn:t("Sign in"),sessionError:t("Could not check your session")}}
      offlineFallback={import.meta.env.VITE_ROCKDEV_OFFLINE_FIELD_ENABLED === "true"
      ? <OfflineRockdevHome/> : <Result status="warning" title={t("Connection required")}
      subTitle={t("Rockdev needs a connection to verify your access. Protected field drafts remain on this device.")}
      extra={<><Button type="primary" onClick={()=>window.location.reload()}>{t("Retry connection")}</Button><div><LanguageSelector/></div></>}/> }>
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
