import { Layout, Space, Typography } from "antd";
import type { ReactNode } from "react";
import { SignOutButton } from "./auth.js";

export function AppShell({
  title,
  subtitle,
  userName,
  showSignOut = true,
  signOutLabel,
  actions,
  children,
}: {
  title: string;
  subtitle: string;
  userName: string;
  showSignOut?: boolean;
  signOutLabel?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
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
        <div className="app-shell-account" style={{display:'flex',alignItems:'center',flexWrap:'wrap',gap:8}}>
          {actions?<Space className="app-shell-utilities">{actions}</Space>:null}
          <Typography.Text className="app-shell-user" title={userName} style={{ color: "white" }}>{userName}</Typography.Text>
          {showSignOut ? <div className="app-shell-signout"><SignOutButton {...(signOutLabel ? {label:signOutLabel} : {})} /></div> : null}
        </div>
      </Layout.Header>
      <Layout.Content className="app-shell-content" style={{ padding: "8px" }}>{children}</Layout.Content>
    </Layout>
  );
}
