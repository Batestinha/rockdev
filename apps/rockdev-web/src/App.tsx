import { AppShell, AuthGate } from "@topomare/rockdev-web-ui";
import { DrawpileAuthPage } from "./DrawpileAuthPage.js";
import {configuredCatalogReviewUrl} from "./config.js";
import { RockdevWorkspace } from "./RockdevWorkspace.js";
import { RockdevOfflineProvider } from "./RockdevOfflineContext.js";
import { RockdevOfflineUnlock, setRockdevOfflineSignedOut, type OfflineBootstrap } from "./RockdevOfflineUnlock.js";
import type { BrowserSession } from "@topomare/rockdev-web-ui";
import { useState } from "react";
import {ActivityCenter} from './ActivityCenter.js';
import { useLanguage } from "./language.js";
import { BackgroundWorkChip, ExplorerProvider } from "@topomare/rockexplorer";
import { LanguageSelector } from "./LanguageSelector.js";
import type {RockdevBootstrapV5} from '@topomare/rockdev-contracts';
import {useCallback,useEffect} from 'react';
import {Button,Result} from 'antd';
import { ApplicationUpdateAction } from "./ApplicationUpdateAction.js";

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
  const { t, dateLocale } = useLanguage();
  const onBootstrap=useCallback((value:RockdevBootstrapV5|undefined)=>setCanAdmin(value?.capabilities.canAdmin===true),[]);
  let catalogReviewUrlTemplate: string | undefined;
  let catalogReviewConfigurationError: string | undefined;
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
      : t("Invalid RockDB review URL template.");
  }
  // A fresh sign-in reopens offline access; signing out closes it until the next one.
  useEffect(()=>{if(!offlineBootstrap)setRockdevOfflineSignedOut(false);
    const signingOut=(event:MouseEvent)=>{if((event.target as Element|null)?.closest?.('.app-shell-signout'))setRockdevOfflineSignedOut(true);};
    document.addEventListener('click',signingOut,true);return()=>document.removeEventListener('click',signingOut,true);},[offlineBootstrap]);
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
        skipToContentLabel={t("Skip to workspace")}
        actions={<>
          <ApplicationUpdateAction/>
          <ExplorerProvider t={t} locale={dateLocale}><BackgroundWorkChip source="rockdev"/></ExplorerProvider>
          <ActivityCenter canAdmin={canAdmin}/>
        </>}
      >
        {/* Shared hooks the workspace calls at its top level (route tool, map renderer) read this provider. */}
        <ExplorerProvider t={t} locale={dateLocale}><RockdevWorkspace
        onBootstrap={onBootstrap}
        {...(catalogReviewUrlTemplate ? { catalogReviewUrlTemplate } : {})}
        {...(catalogReviewConfigurationError ? { catalogReviewConfigurationError } : {})}
        /></ExplorerProvider>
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
      offlineFallback={<OfflineRockdevHome/>}>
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
