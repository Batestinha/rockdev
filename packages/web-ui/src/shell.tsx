import { BodyText, Button, Heading, Layout, LayoutContent, LayoutHeader, Space } from "@topomare/ui";

import { MoreVertical } from "lucide-react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { SignOutButton } from "./auth.js";

export function AppShell({
  title,
  subtitle,
  userName,
  showSignOut = true,
  signOutLabel,
  accountMenuLabel = "Account and settings",
  skipToContentLabel = "Skip to workspace",
  actions,
  children,
}: {
  title: string;
  subtitle: string;
  userName: string;
  showSignOut?: boolean;
  signOutLabel?: string;
  accountMenuLabel?: string;
  skipToContentLabel?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const [mobileAccountOpen, setMobileAccountOpen] = useState(false);
  useEffect(()=>{
    const close=()=>setMobileAccountOpen(false);
    window.addEventListener("topomare:close-account-menu",close);
    return()=>window.removeEventListener("topomare:close-account-menu",close);
  },[]);
  useEffect(()=>{
    if(!mobileAccountOpen)return;
    const closeOutside=(event:MouseEvent)=>{
      const target=event.target as Node;
      if(!document.getElementById("app-shell-account-content")?.contains(target)&&
        !(document.querySelector(".app-shell-account-trigger") as HTMLElement|null)?.contains(target))setMobileAccountOpen(false);
    };
    const closeWithEscape=(event:KeyboardEvent)=>{
      if(event.key!=="Escape")return;
      // A nested dialog/dropdown owns its Escape key until it closes.
      if(event.defaultPrevented||[...document.querySelectorAll('[role=dialog],[role=alertdialog],[role=menu],[role=listbox]')].some(element=>element.getClientRects().length>0))return;
      event.preventDefault();setMobileAccountOpen(false);
      document.querySelector<HTMLButtonElement>(".app-shell-account-trigger")?.focus();
    };
    document.addEventListener("click",closeOutside);
    document.addEventListener("keydown",closeWithEscape);
    return()=>{document.removeEventListener("click",closeOutside);document.removeEventListener("keydown",closeWithEscape);};
  },[mobileAccountOpen]);
  return (
    <Layout style={{ minHeight: "100vh", background: "var(--workspace-f5f5f0, #f5f5f0)" }}>
      <a className="app-shell-skip-link" href="#rockdev-workspace-main">{skipToContentLabel}</a>
      <LayoutHeader className="app-shell-header" style={{
          minHeight: 48,
          lineHeight: 1.3,
          height: "auto",
          padding: "6px 16px",
          background: "#17382d",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 20,
        }}>
        <div id="app-shell-leading" className="app-shell-leading" />
        <div className="app-shell-brand">
          <Heading level={3} style={{ color: "white", margin: 0 }}>
            {title}
          </Heading>
          <BodyText style={{ color: "#c5d9d0", fontSize: 12 }}>{subtitle}</BodyText>
        </div>
        <div id="app-shell-mobile-navigation" className="app-shell-mobile-navigation" />
        <div className="app-shell-account" style={{display:'flex',alignItems:'center',flexWrap:'wrap',gap:8}}>
          <Button className="app-shell-account-trigger" variant="text" aria-label={accountMenuLabel} aria-controls="app-shell-account-content" aria-expanded={mobileAccountOpen} icon={<MoreVertical size={20} aria-hidden="true" />} onClick={() => setMobileAccountOpen(open => !open)} />
          <div id="app-shell-account-content" className="app-shell-account-content" data-open={mobileAccountOpen}
            onClick={event=>{if((event.target as Element).closest('button'))setMobileAccountOpen(false);}}>
            <div id="app-shell-mobile-workspace-actions" className="app-shell-mobile-workspace-actions" />
            {actions?<Space className="app-shell-utilities">{actions}</Space>:null}
            <BodyText className="app-shell-user" title={userName} style={{ color: "white" }}>{userName}</BodyText>
            {showSignOut ? <div className="app-shell-signout"><SignOutButton {...(signOutLabel ? {label:signOutLabel} : {})} /></div> : null}
          </div>
        </div>
      </LayoutHeader>
      <LayoutContent id="rockdev-workspace-main" tabIndex={-1} className="app-shell-content" style={{ padding: "8px" }}>{children}</LayoutContent>
    </Layout>
  );
}
