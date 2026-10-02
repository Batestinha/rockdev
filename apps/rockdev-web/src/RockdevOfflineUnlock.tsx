import type { BrowserSession } from "@topomare/rockdev-web-ui";
import { Alert, Button, Card, Form, Input, Space, Typography } from "antd";
import { LockKeyhole } from "lucide-react";
import { useEffect, useState } from "react";
import { useLanguage } from "./language.js";
import { LanguageSelector } from "./LanguageSelector.js";
import { verifyRockdevOfflinePermit } from "./offline-permit.js";
import {
  RockdevEncryptedOfflineStore,
  probeRockdevOfflineStorage,
  type RockdevOfflineSnapshot,
} from "./offline-storage.js";

export interface OfflineBootstrap {
  store: RockdevEncryptedOfflineStore;
  snapshot: RockdevOfflineSnapshot;
  session: BrowserSession;
}

export function RockdevOfflineUnlock({
  onUnlocked,
}: {
  onUnlocked: (bootstrap: OfflineBootstrap) => void;
}) {
  const {t,tm}=useLanguage();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [supported, setSupported] = useState<boolean>();
  useEffect(() => {
    let active = true;
    void probeRockdevOfflineStorage().then((available) => {
      if (active) setSupported(available);
    });
    return () => { active = false; };
  }, []);
  if (supported === undefined) {
    return <Alert type="info" showIcon message={t("Checking protected offline storage…")} />;
  }
  if (!supported) {
    return <Alert type="error" showIcon message={t("RockDev offline storage is unavailable on this device.")} />;
  }
  const unlock = async ({ pin }: { pin: string }) => {
    setBusy(true);
    setError(undefined);
    try {
      const store = await RockdevEncryptedOfflineStore.unlock(pin);
      let snapshot;
      try {
        snapshot = await store.loadSnapshot();
        if (!snapshot) throw new Error(t("No saved RockDev field workspace was found"));
        if (snapshot.deviceRevokedAt) throw new Error(t("This offline device has been revoked. Reconnect to recover your saved drafts."));
        if (!snapshot.permit) throw new Error(t("Reconnect to enroll this saved workspace for offline access. Your drafts remain saved."));
        if ((snapshot.workspace.schemaVersion===12||snapshot.workspace.schemaVersion===13) && snapshot.workspace.snapshot.accountId !== snapshot.identity.id)
          throw new Error(t("The saved workspace belongs to another account"));
        await verifyRockdevOfflinePermit(snapshot.permit, snapshot.identity.id, await store.currentDeviceId(), "rockdev.view");
      } catch (error) { store.close(); throw error; }
      onUnlocked({
        store,
        snapshot,
        session: { authenticated: true, user: snapshot.identity },
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("Could not unlock RockDev"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="offline-unlock-page">
      <Card className="offline-unlock-card">
        <Space direction="vertical" size="middle" className="site-detail-stack">
          <LockKeyhole size={32} />
          <LanguageSelector/>
          <Typography.Title level={2}>{t("RockDev offline")}</Typography.Title>
          <Typography.Paragraph type="secondary">
            {t("Platform is unreachable. Unlock the encrypted field workspace saved on this device.")}
          </Typography.Paragraph>
          {error ? <Alert type="error" showIcon message={tm(error)} /> : null}
          <Form onFinish={(values) => void unlock(values as { pin: string })} layout="vertical">
            <Form.Item name="pin" label={t("Offline PIN")} rules={[{
              required: true,
              pattern: /^[0-9]{6,12}$/u,
              message: t("Enter the 6–12 digit offline PIN"),
            }]}>
              <Input.Password inputMode="numeric" autoComplete="current-password" autoFocus />
            </Form.Item>
            <Button type="primary" htmlType="submit" loading={busy} block>{t("Unlock RockDev")}</Button>
          </Form>
        </Space>
      </Card>
    </main>
  );
}
