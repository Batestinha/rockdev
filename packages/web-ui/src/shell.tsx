import { Button, Layout, Space, Typography } from "antd";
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
  actions,
  children,
}: {
  title: string;
  subtitle: string;
  userName: string;
  showSignOut?: boolean;
  signOutLabel?: string;
  accountMenuLabel?: string;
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
    document.addEventListener("click",closeOutside);return()=>document.removeEventListener("click",closeOutside);
  },[mobileAccountOpen]);
  return (
    <Layout style={{ minHeight: "100vh", background: "var(--workspace-f5f5f0, #f5f5f0)" }}>
      <Layout.Header className="app-shell-header"
        style={{
          minHeight: 48,
          lineHeight: 1.3,
          height: "auto",
          padding: "6px 16px",
          background: "#17382d",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 20,
        }}
      >
        <div className="app-shell-brand">
          <Typography.Title level={3} style={{ color: "white", margin: 0 }}>
            {title}
          </Typography.Title>
          <Typography.Text style={{ color: "#c5d9d0", fontSize: 12 }}>{subtitle}</Typography.Text>
        </div>
        <div id="app-shell-mobile-navigation" className="app-shell-mobile-navigation" />
        <div className="app-shell-account" style={{display:'flex',alignItems:'center',flexWrap:'wrap',gap:8}}>
          <Button className="app-shell-account-trigger" type="text" aria-label={accountMenuLabel}
            aria-controls="app-shell-account-content" aria-expanded={mobileAccountOpen}
            onClick={() => setMobileAccountOpen(open => !open)}>•••</Button>
          <div id="app-shell-account-content" className="app-shell-account-content" data-open={mobileAccountOpen}
            onClick={event=>{if((event.target as Element).closest('button'))setMobileAccountOpen(false);}}>
            <div id="app-shell-mobile-workspace-actions" className="app-shell-mobile-workspace-actions" />
            {actions?<Space className="app-shell-utilities">{actions}</Space>:null}
            <Typography.Text className="app-shell-user" title={userName} style={{ color: "white" }}>{userName}</Typography.Text>
            {showSignOut ? <div className="app-shell-signout"><SignOutButton {...(signOutLabel ? {label:signOutLabel} : {})} /></div> : null}
          </div>
        </div>
      </Layout.Header>
      <Layout.Content className="app-shell-content" style={{ padding: "8px" }}>{children}</Layout.Content>
    </Layout>
  );
}
