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
    <Layout style={{ minHeight: "100vh", background: "#f5f5f0" }}>
      <Layout.Header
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
        <div>
          <Typography.Title level={3} style={{ color: "white", margin: 0 }}>
            {title}
          </Typography.Title>
          <Typography.Text style={{ color: "#c5d9d0", fontSize: 12 }}>{subtitle}</Typography.Text>
        </div>
        <Space wrap>
          {actions}
          <Typography.Text style={{ color: "white" }}>{userName}</Typography.Text>
          {showSignOut ? <SignOutButton {...(signOutLabel ? {label:signOutLabel} : {})} /> : null}
        </Space>
      </Layout.Header>
      <Layout.Content style={{ padding: "8px" }}>{children}</Layout.Content>
    </Layout>
  );
}
